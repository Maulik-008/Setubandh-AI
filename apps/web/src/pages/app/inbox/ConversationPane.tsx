import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Drawer } from '@astryxdesign/core/Drawer';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { Link } from '@astryxdesign/core/Link';
import { Text } from '@astryxdesign/core/Text';
import { avatarName, LineIcon, WindowRing } from '@setubandh/ui';
import { ArrowLeft, MessagesSquare, PanelRight, SearchX } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../api/client';
import { useConversation } from '../../../api/inbox';
import { ContactPanel } from './contact/ContactPanel';
import { ChannelChip, windowRing } from '../../../channels/ChannelChip';
import { CHANNEL_HUE } from '../../../channels/channelIcons';
import { Can, useWorkspace } from '../../../workspace/WorkspaceProvider';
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
  const isSuspended = useWorkspace().current?.status === 'suspended';
  const conversation = query.data;
  const [isContactOpen, setContactOpen] = useState(false);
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
      <span className="flex flex-col gap-3 border-b border-border px-5 py-3">
        {back}
        {conversation ? (
          <span className="flex flex-wrap items-center gap-3">
            {/* The signature ring: the 24-hour window drains around the customer. */}
            <WindowRing
              {...windowRing(conversation.channel.type, conversation.windowExpiresAt, new Date())}
              hue={CHANNEL_HUE[conversation.channel.type]}
              size={46}
            >
              <Avatar
                name={avatarName(conversation.contact.name)}
                alt={conversation.contact.name}
                size="md"
                tooltip={false}
              />
            </WindowRing>
            <span className="flex min-w-0 flex-col gap-1">
              <Heading level={2}>{conversation.contact.name}</Heading>
              <span className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[13px] text-secondary">
                  <ChannelChip type={conversation.channel.type} size="sm" />
                  {t(`inbox.channels.${conversation.channel.type}`)}
                </span>
                {messagingWindow ? <WindowChip state={messagingWindow} /> : null}
                {conversation.contact.phone ? (
                  <span className="font-mono text-xs text-secondary tabular-nums">
                    {conversation.contact.phone}
                  </span>
                ) : null}
              </span>
            </span>
            {/* The contact button stays beside the ownership controls instead of on its own line. */}
            <span className="ms-auto flex items-start gap-2">
              <OwnershipBar conversation={conversation} />
              {/* M1-27: below 2xl the contact panel opens in a drawer; from 2xl it is a column. */}
              <span className="2xl:hidden">
                <Button
                  icon={<LineIcon icon={PanelRight} />}
                  label={t('inbox.contact.show')}
                  isIconOnly
                  onClick={() => setContactOpen(true)}
                />
              </span>
            </span>
          </span>
        ) : (
          <Heading level={2}>{t('inbox.pane.conversation')}</Heading>
        )}
      </span>
      {conversation ? (
        <Drawer
          isOpen={isContactOpen}
          onOpenChange={setContactOpen}
          label={t('inbox.contact.panel')}
          width={360}
        >
          <span className="flex flex-col gap-4">
            <span className="flex items-center justify-between gap-2">
              <Heading level={2}>{t('inbox.contact.panel')}</Heading>
              <Button
                size="sm"
                label={t('inbox.contact.close')}
                onClick={() => setContactOpen(false)}
              />
            </span>
            <ContactPanel contactId={conversation.contact.id} conversationId={selectedId} />
          </span>
        </Drawer>
      ) : null}
      <PresenceLine conversationId={selectedId} />
      <Thread
        key={selectedId}
        conversationId={selectedId}
        contactName={conversation?.contact.name ?? t('inbox.pane.customer')}
        channelType={conversation?.channel.type ?? null}
      />
      <Can
        permission="inbox.reply"
        fallback={
          <span className="block border-t border-border px-6 py-3 text-sm text-secondary">
            {t('inbox.composer.readOnly')}
          </span>
        }
      >
        {isSuspended ? (
          // M1-30: a suspended workspace reads and receives, but sends nothing.
          <span role="status" className="block border-t border-border px-6 py-3">
            <Text color="secondary" size="sm">
              {t('inbox.composer.workspaceSuspended')}
            </Text>
          </span>
        ) : conversation?.channel.status === 'disconnected' ? (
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
