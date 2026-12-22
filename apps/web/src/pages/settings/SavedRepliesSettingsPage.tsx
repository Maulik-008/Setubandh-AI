import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Table } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import type { SavedReply } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { MessageSquareText } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { useDeleteSavedReply, useSavedReplies } from '../../api/savedReplies';
import { ScrollableTable } from '../../components/ScrollableTable';
import { usePageTitle } from '../../components/usePageTitle';
import { Can } from '../../workspace/WorkspaceProvider';
import { SavedReplyDialog } from './SavedReplyDialog';
import { SettingsSection } from './SettingsSection';

const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/**
 * Saved replies (FR-INBOX-47): the shared ones and your own. Agents keep their own; admins and
 * owners also manage the shared ones. The API enforces both.
 */
export function SavedRepliesSettingsPage() {
  const { t } = useTranslation();
  usePageTitle(t('settings.tabs.saved-replies'));
  const replies = useSavedReplies();
  const [dialog, setDialog] = useState<{ editing: SavedReply | null } | null>(null);
  const [deleting, setDeleting] = useState<SavedReply | null>(null);
  const create = () => setDialog({ editing: null });

  return (
    <SettingsSection
      title={t('settings.savedReplies.title')}
      description={t('settings.savedReplies.lead')}
      actions={
        <Can permission="saved_replies.manage_own">
          <Button variant="primary" label={t('settings.savedReplies.new')} onClick={create} />
        </Can>
      }
    >
      {replies.isPending ? (
        <Skeleton height={120} />
      ) : replies.isLoadingError ? (
        <Banner
          status="error"
          title={message(replies.error, t('settings.loadFailed'))}
          endContent={
            <Button label={t('routeError.retry')} onClick={() => void replies.refetch()} />
          }
        />
      ) : replies.data.length === 0 ? (
        <EmptyState
          headingLevel={3}
          icon={<LineIcon icon={MessageSquareText} />}
          title={t('settings.savedReplies.emptyTitle')}
          description={t('settings.savedReplies.emptyLead')}
        />
      ) : (
        <ScrollableTable label={t('settings.savedReplies.title')}>
          <Table<SavedReply>
            data={replies.data}
            idKey="id"
            columns={[
              {
                key: 'shortcut',
                header: t('settings.savedReplies.shortcut'),
                renderCell: (r) => (
                  <span className="flex min-w-0 flex-col">
                    <span className="font-mono text-sm font-medium text-primary">{`/${r.shortcut}`}</span>
                    <Text color="secondary" size="sm">
                      {t(`inbox.savedReplies.${r.scope}`)}
                    </Text>
                  </span>
                ),
              },
              {
                key: 'body',
                header: t('settings.savedReplies.body'),
                renderCell: (r) => (
                  <span className="line-clamp-2 block max-w-prose whitespace-pre-wrap text-sm">
                    {r.body}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: t('settings.savedReplies.actions'),
                align: 'end',
                renderCell: (r) =>
                  r.canEdit ? (
                    <span className="inline-flex gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        label={t('settings.savedReplies.edit')}
                        tooltip={t('settings.savedReplies.editTooltip', { shortcut: r.shortcut })}
                        onClick={() => setDialog({ editing: r })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        label={t('settings.savedReplies.delete')}
                        tooltip={t('settings.savedReplies.deleteTooltip', {
                          shortcut: r.shortcut,
                        })}
                        onClick={() => setDeleting(r)}
                      />
                    </span>
                  ) : null,
              },
            ]}
          />
        </ScrollableTable>
      )}
      <SavedReplyDialog
        key={dialog ? (dialog.editing?.id ?? 'new') : 'closed'}
        isOpen={dialog !== null}
        editing={dialog?.editing ?? null}
        onClose={() => setDialog(null)}
      />
      <DeleteSavedReplyDialog reply={deleting} onClose={() => setDeleting(null)} />
    </SettingsSection>
  );
}

function DeleteSavedReplyDialog({
  reply,
  onClose,
}: {
  reply: SavedReply | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const remove = useDeleteSavedReply();
  const showToast = useToast();
  return (
    <AlertDialog
      isOpen={reply !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={t('settings.savedReplies.deleteTitle', { shortcut: reply?.shortcut ?? '' })}
      description={t(
        reply?.scope === 'shared'
          ? 'settings.savedReplies.deleteSharedLead'
          : 'settings.savedReplies.deletePersonalLead',
      )}
      actionLabel={t('settings.savedReplies.deleteConfirm')}
      cancelLabel={t('common.cancel')}
      isActionLoading={remove.isPending}
      onAction={async () => {
        if (!reply) return;
        try {
          await remove.mutateAsync(reply.id);
          showToast({ body: t('settings.savedReplies.deleted', { shortcut: reply.shortcut }) });
        } catch (e) {
          showToast({ body: message(e, t('common.unexpectedError')), type: 'error' });
        }
        onClose();
      }}
    />
  );
}
