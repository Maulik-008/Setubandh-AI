import { createHash, randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { parseSignedRequest } from '@setubandh/channels';
import {
  AppError,
  DATA_DELETION_CODE_LENGTH,
  DATA_DELETION_PATH,
  dataDeletionCodeSchema,
  INVITE_CODE_ALPHABET,
  type DataDeletionStatusResponse,
} from '@setubandh/shared';
import { ENV, type AppEnv } from '../../core/env';
import { DataDeletionRepository } from './data-deletion.repository';
import { DATA_DELETION_QUEUE, type DataDeletionQueue } from './platform-job.queue';

export const hashScopedId = (scopedId: string) =>
  createHash('sha256').update(scopedId).digest('hex');

function confirmationCode(): string {
  let code = '';
  for (let i = 0; i < DATA_DELETION_CODE_LENGTH; i++) {
    code += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Meta's data deletion callback (M1-32; requirements §5.5, rule 6): verify the signed request,
 * store it, queue the deletion and answer with a status link. The worker does the deleting.
 * Logs carry the request id only, never the person's ID or the signed request (rule 7).
 */
@Injectable()
export class DataDeletionService {
  private readonly logger = new Logger(DataDeletionService.name);

  constructor(
    private readonly repo: DataDeletionRepository,
    @Inject(DATA_DELETION_QUEUE) private readonly queue: DataDeletionQueue,
    @Inject(ENV) private readonly env: AppEnv,
  ) {}

  async receive(body: unknown): Promise<{ url: string; confirmation_code: string }> {
    const signed =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).signed_request
        : undefined;
    const parsed = parseSignedRequest(signed, this.env.META_APP_SECRET);
    if (!parsed) {
      throw new AppError('VALIDATION_FAILED', { message: 'The signed request is not valid.' });
    }
    const scopedIdHash = hashScopedId(parsed.userId);
    let request = await this.repo.findPending(scopedIdHash);
    if (!request) {
      request = await this.repo.insert({
        confirmationCode: confirmationCode(),
        scopedId: parsed.userId,
        scopedIdHash,
      });
    }
    // Queued again on a repeat: the job id is the request id, so a waiting job is not doubled.
    await this.queue.enqueue(request.id);
    this.logger.log({ requestId: request.id }, 'Data deletion request stored');
    const url = new URL(DATA_DELETION_PATH, this.env.APP_URL);
    url.searchParams.set('code', request.confirmationCode);
    return { url: url.toString(), confirmation_code: request.confirmationCode };
  }

  async status(code: string): Promise<DataDeletionStatusResponse> {
    const parsed = dataDeletionCodeSchema.safeParse(code);
    const row = parsed.success ? await this.repo.findByCode(parsed.data) : undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', { message: 'No request has this confirmation code.' });
    }
    return {
      confirmationCode: row.confirmationCode,
      status: row.status,
      requestedAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    };
  }
}
