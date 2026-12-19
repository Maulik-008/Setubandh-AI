import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import type { ConversationListItem, ConversationListResponse } from '@setubandh/shared';
import { CATEGORY_BADGE_VARIANT, LineIcon } from '@setubandh/ui';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { ArrowLeft, MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { inboxKeys } from '../../../realtime/bind';
import { useWorkspace } from '../../../workspace/WorkspaceProvider';
import { channelHue } from './ConversationRow';

/** The selected conversation as the list last loaded it, if any list holds it. */
function useListedConversation(id: string | undefined): ConversationListItem | undefined {
  const queryClient = useQueryClient();
  const { active } = useWorkspace();
  if (!id) return undefined;
  const lists = queryClient.getQueriesData<InfiniteData<ConversationListResponse>>({
    queryKey: [...inboxKeys.conversations(active?.id ?? ''), 'list'],
  });
  for (const [, data] of lists) {
    const found = data?.pages.flatMap((p) => p.data).find((c) => c.id === id);
    if (found) return found;
  }
  return undefined;
}

/**
 * The right-hand pane. Until a conversation is picked it says how to start; with one picked it
 * shows who it is with. Messages and the reply box are the next ticket (M1-21).
 */
export function ConversationPane({
  selectedId,
  backHref,
}: {
  selectedId: string | undefined;
  backHref: string;
}) {
  const { t } = useTranslation();
  const conversation = useListedConversation(selectedId);

  if (!selectedId) {
    return (
      <EmptyState
        headingLevel={2}
        icon={<LineIcon icon={MessagesSquare} />}
        title={t('inbox.pane.pickTitle')}
        description={t('inbox.pane.pickDescription')}
      />
    );
  }

  return (
    <span className="flex w-full flex-col gap-5">
      <span className="lg:hidden">
        <Button
          size="sm"
          href={backHref}
          icon={<LineIcon icon={ArrowLeft} />}
          label={t('inbox.pane.back')}
        />
      </span>
      {conversation ? (
        <span className="flex items-center gap-3">
          <Avatar name={conversation.contact.name} size="lg" tooltip={false} />
          <span className="flex min-w-0 flex-col gap-1">
            <Heading level={2}>{conversation.contact.name}</Heading>
            <span className="flex flex-wrap items-center gap-2">
              <Badge
                variant={CATEGORY_BADGE_VARIANT[channelHue(conversation.channel.type)]}
                label={t(`inbox.channels.${conversation.channel.type}`)}
              />
              {conversation.contact.phone ? (
                <span className="font-mono text-xs text-secondary tabular-nums">
                  {conversation.contact.phone}
                </span>
              ) : null}
            </span>
          </span>
        </span>
      ) : (
        <Heading level={2}>{t('inbox.pane.conversation')}</Heading>
      )}
      <Text color="secondary">{t('inbox.pane.threadSoon')}</Text>
    </span>
  );
}
