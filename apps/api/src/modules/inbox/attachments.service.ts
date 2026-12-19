import { Injectable } from '@nestjs/common';
import {
  AppError,
  MEDIA_CONTENT_TYPES,
  type AttachmentUrlResponse,
  type MediaContentType,
} from '@setubandh/shared';
import { StorageService } from '../files';
import type { WorkspaceContext } from '../tenancy';
import { AttachmentsRepository } from './attachments.repository';
import { canSeeConversation } from './visibility';

const isKind = (kind: string): kind is MediaContentType =>
  (MEDIA_CONTENT_TYPES as readonly string[]).includes(kind);

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly repo: AttachmentsRepository,
    private readonly storage: StorageService,
  ) {}

  /**
   * A 5-minute signed URL for a stored attachment. A conversation the member may not see answers
   * 404, like one in another workspace, so ids cannot be probed.
   */
  async url(
    ws: WorkspaceContext,
    userId: string,
    attachmentId: string,
  ): Promise<AttachmentUrlResponse> {
    const row = await this.repo.findWithConversation(ws.tenantId, userId, attachmentId);
    if (!row || !canSeeConversation(ws, row) || !isKind(row.kind)) throw new AppError('NOT_FOUND');
    if (row.status !== 'ready' || !row.storageKey || !row.mime) {
      throw new AppError(
        'MEDIA_NOT_READY',
        row.status === 'failed'
          ? { message: 'This file could not be downloaded from the channel.' }
          : {},
      );
    }
    const filename = row.filename ?? `${row.kind}-${attachmentId}`;
    return {
      url: await this.storage.mediaUrl(ws.tenantId, row.storageKey, row.mime, filename),
      mime: row.mime,
      kind: row.kind,
      filename: row.filename,
      sizeBytes: row.sizeBytes ?? 0,
    };
  }
}
