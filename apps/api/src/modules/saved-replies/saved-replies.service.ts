import { Injectable } from '@nestjs/common';
import {
  AppError,
  type CreateSavedReplyRequest,
  type Permission,
  type SavedReply,
  type UpdateSavedReplyRequest,
} from '@setubandh/shared';
import {
  DuplicateShortcutError,
  SavedRepliesRepository,
  type SavedReplyRow,
  type SavedReplyViewer,
} from './saved-replies.repository';

export interface SavedReplyActor extends SavedReplyViewer {
  permissions: readonly Permission[];
}

/**
 * Saved replies (M1-21, FR-INBOX-47). Everyone sees the shared replies and their own. Shared ones
 * are changed with `saved_replies.manage_shared`; your own with `saved_replies.manage_own`.
 * Another member's personal reply does not exist for you (404).
 */
@Injectable()
export class SavedRepliesService {
  constructor(private readonly replies: SavedRepliesRepository) {}

  async list(actor: SavedReplyActor): Promise<SavedReply[]> {
    return (await this.replies.list(actor)).map((row) => toDto(actor, row));
  }

  async create(actor: SavedReplyActor, input: CreateSavedReplyRequest): Promise<SavedReply> {
    const shared = input.scope === 'shared';
    this.assertMay(actor, shared);
    const row = await this.guardDuplicate(input.shortcut, () =>
      this.replies.create(actor, {
        ownerMembershipId: shared ? null : actor.membershipId,
        shortcut: input.shortcut,
        body: input.body,
      }),
    );
    return toDto(actor, row);
  }

  async update(
    actor: SavedReplyActor,
    id: string,
    changes: UpdateSavedReplyRequest,
  ): Promise<SavedReply> {
    const existing = await this.replies.find(actor, id);
    if (!existing) throw new AppError('NOT_FOUND');
    this.assertMay(actor, existing.ownerMembershipId === null);
    const row = await this.guardDuplicate(changes.shortcut ?? existing.shortcut, () =>
      this.replies.update(actor, id, changes),
    );
    if (!row) throw new AppError('NOT_FOUND');
    return toDto(actor, row);
  }

  async remove(actor: SavedReplyActor, id: string): Promise<void> {
    const existing = await this.replies.find(actor, id);
    if (!existing) throw new AppError('NOT_FOUND');
    this.assertMay(actor, existing.ownerMembershipId === null);
    if (!(await this.replies.remove(actor, id))) throw new AppError('NOT_FOUND');
  }

  private assertMay(actor: SavedReplyActor, shared: boolean) {
    if (!actor.permissions.includes(permissionFor(shared))) throw new AppError('FORBIDDEN');
  }

  private async guardDuplicate<T>(shortcut: string, write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof DuplicateShortcutError)) throw error;
      const message = `There is already a saved reply with the shortcut /${shortcut}. Choose another shortcut.`;
      throw new AppError('CONFLICT', { message, details: { fields: { shortcut: message } } });
    }
  }
}

const permissionFor = (shared: boolean): Permission =>
  shared ? 'saved_replies.manage_shared' : 'saved_replies.manage_own';

function toDto(actor: SavedReplyActor, row: SavedReplyRow): SavedReply {
  const shared = row.ownerMembershipId === null;
  return {
    id: row.id,
    shortcut: row.shortcut,
    body: row.body,
    scope: shared ? 'shared' : 'personal',
    canEdit: actor.permissions.includes(permissionFor(shared)),
    updatedAt: row.updatedAt.toISOString(),
  };
}
