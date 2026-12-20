import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { CATEGORY_BADGE_VARIANT, LineIcon } from '@setubandh/ui';
import { ArrowLeft, MessagesSquare, SearchX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../api/client';
import { useConversation } from '../../../api/inbox';
import { channelHue } from './ConversationRow';
import { Can } from '../../../workspace/WorkspaceProvider';
import { Composer } from './thread/Composer';
import { OwnershipBar } from './thread/OwnershipBar';
import { PresenceLine } from './thread/PresenceLine';
import { Thread } from './thread/Thread';
import { useWindow } from './thread/useWindow';
import { WindowChip } from './thread/WindowChip';

/**
 * The right-hand pane. Until a conversation is picked it says how to start; with one picked it
 * shows who it is with and the thread (M1-21).
 */
export function ConversationPane({
  selectedId,
  backHref,
}: {
  selectedId: string | undefined;
  backHref: string;
}) {
  const { t } = useTranslation();
  const query = useConversation(selectedId);
  const conversation = query.data;
  const messagingWindow = useWindow(
    conversation
      ? { channelType: conversation.channel.type, windowExpiresAt: conversation.windowExpiresAt }
      : null,
  );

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

  const back = (
    <span className="lg:hidden">
      <Button
        size="sm"
        href={backHref}
        icon={<LineIcon icon={ArrowLeft} />}
        label={t('inbox.pane.back')}
      />
    </span>
  );

  if (query.isError && query.error instanceof ApiError && query.error.status === 404) {
    return (
      <span className="flex flex-1 flex-col gap-4 p-6">
        {back}
        <EmptyState
          headingLevel={2}
          icon={<LineIcon icon={SearchX} />}
          title={t('inbox.pane.missingTitle')}
          description={t('inbox.pane.missingDescription')}
        />
      </span>
    );
  }

  return (
    <span className="flex min-h-0 w-full flex-1 flex-col">
      <span className="flex flex-col gap-3 border-b border-border px-6 py-4">
        {back}
        {conversation ? (
          <span className="flex flex-wrap items-center gap-3">
            <Avatar name={conversation.contact.name} size="md" tooltip={false} />
            <span className="flex min-w-0 flex-col gap-1">
              <Heading level={2}>{conversation.contact.name}</Heading>
              <span className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={CATEGORY_BADGE_VARIANT[channelHue(conversation.channel.type)]}
                  label={t(`inbox.channels.${conversation.channel.type}`)}
                />
                {messagingWindow ? <WindowChip state={messagingWindow} /> : null}
                {conversation.contact.phone ? (
                  <span className="font-mono text-xs text-secondary tabular-nums">
                    {conversation.contact.phone}
                  </span>
                ) : null}
              </span>
            </span>
            <span className="ms-auto">
              <OwnershipBar conversation={conversation} />
            </span>
          </span>
        ) : (
          <Heading level={2}>{t('inbox.pane.conversation')}</Heading>
        )}
      </span>
      <PresenceLine conversationId={selectedId} />
      <Thread
        key={selectedId}
        conversationId={selectedId}
        contactName={conversation?.contact.name ?? t('inbox.pane.customer')}
      />
      <Can
        permission="inbox.reply"
        fallback={
          <span className="block border-t border-border px-6 py-3 text-sm text-secondary">
            {t('inbox.composer.readOnly')}
          </span>
        }
      >
        {conversation?.channel.status === 'disconnected' ? (
          // M1-26: history stays readable, but nothing can be sent until the channel is back.
          <span
            role="status"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-6 py-3"
          >
            <Text color="secondary" size="sm">
              {t('inbox.composer.channelDisconnected')}
            </Text>
            <Link href="/settings/channels">{t('inbox.composer.channelDisconnectedLink')}</Link>
          </span>
        ) : (
          <Composer
            key={selectedId}
            conversationId={selectedId}
            contactName={conversation?.contact.name ?? t('inbox.pane.customer')}
            customerName={conversation?.contact.name ?? null}
            channelType={conversation?.channel.type ?? null}
            messagingWindow={messagingWindow}
          />
        )}
      </Can>
    </span>
  );
}
