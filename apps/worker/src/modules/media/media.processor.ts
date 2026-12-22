import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import {
  downloadMetaCdnMedia,
  downloadWhatsAppMedia,
  GraphClient,
  MediaTooLargeError,
  MetaApiError,
  openWhatsappCredentials,
  type SecretBox,
} from '@setubandh/channels';
import { and, attachments, channels, eq, sql, type Database } from '@setubandh/db';
import {
  MEDIA_DOWNLOAD_JOB,
  MEDIA_MAX_BYTES,
  MEDIA_QUEUE,
  mediaDownloadJobSchema,
} from '@setubandh/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { DATABASE } from '../../core/database';
import { ObjectStorage, tenantPrefix } from '../../core/storage';
import { GRAPH_CLIENT, SECRET_BOX } from './tokens';

export type MediaDownloadOutcome =
  | { status: 'ready'; sizeBytes: number }
  | { status: 'already_done' }
  | { status: 'failed'; error: string }
  | { status: 'missing' };

export const attachmentKey = (tenantId: string, attachmentId: string) =>
  `${tenantPrefix(tenantId)}attachments/${attachmentId}`;

/**
 * `media.download` (M1-18): copies an attachment's media from Meta into object storage, then
 * marks it ready. Retried with backoff; after the last attempt, or at once when retrying cannot
 * help (too large, Meta says the media is gone), it is marked failed. Idempotent: a ready
 * attachment is skipped, and the object key is fixed. Logs carry ids only (rule 7).
 */
// A few at once, so one large file does not hold up the rest; each is held in memory.
@Processor(MEDIA_QUEUE, { concurrency: 4 })
export class MediaDownloadProcessor extends WorkerHost {
  private readonly logger = new Logger(MediaDownloadProcessor.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(GRAPH_CLIENT) private readonly graph: GraphClient,
    @Inject(SECRET_BOX) private readonly box: SecretBox,
    private readonly storage: ObjectStorage,
  ) {
    super();
  }

  async process(job: Job): Promise<MediaDownloadOutcome> {
    if (job.name !== MEDIA_DOWNLOAD_JOB) throw new UnrecoverableError(`Unknown job: ${job.name}`);
    const parsed = mediaDownloadJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError('Invalid media.download job');
    const { tenantId, attachmentId } = parsed.data;

    const row = await this.db.withTenant(tenantId, null, async (tx) => {
      const [found] = await tx
        .select({
          status: attachments.status,
          mediaId: attachments.externalMediaId,
          credentials: channels.credentialsEnc,
          channelType: channels.type,
        })
        .from(attachments)
        .innerJoin(channels, eq(channels.id, attachments.channelId))
        .where(eq(attachments.id, attachmentId))
        .limit(1);
      return found;
    });
    if (!row) return { status: 'missing' };
    if (row.status !== 'pending') return { status: 'already_done' };
    if (!row.mediaId) return this.fail(tenantId, attachmentId, 'no_media_id');

    try {
      // WhatsApp: a Graph lookup with the token. Messenger and Instagram (M1-25): the webhook's
      // CDN URL, which needs no token.
      const media =
        row.channelType === 'whatsapp'
          ? await downloadWhatsAppMedia(this.graph, {
              mediaId: row.mediaId,
              token: openWhatsappCredentials(this.box, row.credentials).accessToken,
              maxBytes: MEDIA_MAX_BYTES,
            })
          : await downloadMetaCdnMedia({ url: row.mediaId, maxBytes: MEDIA_MAX_BYTES });
      const key = attachmentKey(tenantId, attachmentId);
      await this.storage.put(tenantId, key, media.bytes, media.mime);
      await this.db.withTenant(tenantId, null, (tx) =>
        tx
          .update(attachments)
          .set({
            status: 'ready',
            storageKey: key,
            mime: media.mime,
            sizeBytes: media.bytes.byteLength,
            sha256: media.sha256,
            error: null,
            updatedAt: sql`now()`,
          })
          .where(and(eq(attachments.id, attachmentId), eq(attachments.status, 'pending'))),
      );
      this.logger.log(
        { jobId: job.id, tenantId, attachmentId, sizeBytes: media.bytes.byteLength },
        'Media stored',
      );
      return { status: 'ready', sizeBytes: media.bytes.byteLength };
    } catch (error) {
      const reason = failureReason(error);
      const lastAttempt = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      if (reason.final || lastAttempt) return this.fail(tenantId, attachmentId, reason.code);
      this.logger.warn(
        { jobId: job.id, tenantId, attachmentId, reason: reason.code },
        'Media download failed; retrying',
      );
      throw error;
    }
  }

  private async fail(
    tenantId: string,
    attachmentId: string,
    code: string,
  ): Promise<MediaDownloadOutcome> {
    await this.db.withTenant(tenantId, null, (tx) =>
      tx
        .update(attachments)
        .set({ status: 'failed', error: code, updatedAt: sql`now()` })
        .where(and(eq(attachments.id, attachmentId), eq(attachments.status, 'pending'))),
    );
    this.logger.warn({ tenantId, attachmentId, reason: code }, 'Media download failed');
    return { status: 'failed', error: code };
  }
}

/** A short code for the attachment row (never a URL or token), and whether to stop retrying. */
function failureReason(error: unknown): { code: string; final: boolean } {
  if (error instanceof MediaTooLargeError) return { code: 'too_large', final: true };
  if (error instanceof MetaApiError) {
    // 4xx other than rate limits: the media is gone or the token is not allowed to read it.
    const final = error.httpStatus >= 400 && error.httpStatus < 500 && error.httpStatus !== 429;
    return { code: `meta_${error.code || error.httpStatus}`, final };
  }
  return { code: (error as Error).name || 'download_failed', final: false };
}
