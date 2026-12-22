import { Link } from '@astryxdesign/core/Link';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { unsupportedMessageText, type ThreadMessage } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import {
  AtSign,
  CircleAlert,
  Contact,
  FileText,
  ImageOff,
  LayoutTemplate,
  ListChecks,
  MapPin,
  MousePointerClick,
  Reply,
  Share2,
} from 'lucide-react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useAttachmentUrl } from '../../../../api/inbox';

const MEDIA_FRAME = 'block max-w-full overflow-hidden rounded-[14px] border border-border';
const MEDIA_BOX = [MEDIA_FRAME, 'max-h-80'].join(' ');
const NOTICE = 'flex items-center gap-2 text-sm text-secondary';
const CARD = 'flex items-center gap-3 rounded-[12px] bg-surface-1 px-3 py-2';

/** Media from object storage through a short-lived signed URL (the bytes never pass the API). */
function Media({ message }: { message: ThreadMessage }) {
  const { t } = useTranslation();
  const attachment = message.attachment;
  const ready = attachment?.status === 'ready';
  const url = useAttachmentUrl(ready ? attachment.id : null);
  const content = message.content;

  if (!attachment || attachment.status === 'failed' || url.isError) {
    return (
      <span className={NOTICE}>
        <LineIcon icon={ImageOff} />
        {t('inbox.thread.mediaFailed')}
      </span>
    );
  }
  if (!ready || !url.data) {
    return (
      <span role="status" aria-label={t('inbox.thread.mediaLoading')} className="block">
        <Skeleton height={content.type === 'audio' ? 40 : 160} width={240} />
      </span>
    );
  }

  const src = url.data.url;
  switch (content.type) {
    case 'image':
    case 'sticker':
      return (
        <img
          src={src}
          alt={
            content.type === 'image' && content.caption
              ? content.caption
              : t(`inbox.thread.alt.${content.type}`)
          }
          className={content.type === 'sticker' ? 'block size-32' : MEDIA_BOX}
          loading="lazy"
        />
      );
    case 'video':
      return (
        <video src={src} controls preload="metadata" className={MEDIA_BOX}>
          <track kind="captions" />
        </video>
      );
    case 'audio':
      return (
        <span className="flex flex-col gap-1">
          <span className="font-mono text-xs text-secondary">
            {t(content.voice ? 'inbox.thread.voiceNote' : 'inbox.thread.audio')}
          </span>
          <audio src={src} controls preload="metadata" className="max-w-full" />
        </span>
      );
    case 'document':
      return (
        <span className={CARD}>
          <LineIcon icon={FileText} />
          <Link href={src} target="_blank">
            {content.filename ?? attachment.filename ?? t('inbox.thread.document')}
          </Link>
        </span>
      );
    default:
      return null;
  }
}

/** The body of one message, for every type the channels deliver (FR-INBOX-11). */
export function MessageContent({ message }: { message: ThreadMessage }) {
  const { t } = useTranslation();
  const content = message.content;

  switch (content.type) {
    case 'text':
      return <span className="whitespace-pre-wrap break-words">{content.text}</span>;
    case 'image':
    case 'video':
    case 'document':
      return (
        <span className="flex flex-col gap-2">
          <Media message={message} />
          {content.caption ? (
            <span className="whitespace-pre-wrap break-words">{content.caption}</span>
          ) : null}
        </span>
      );
    case 'audio':
    case 'sticker':
      return <Media message={message} />;
    case 'location': {
      const { latitude: lat, longitude: lon } = content;
      const map = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
      return (
        <span className={CARD}>
          <LineIcon icon={MapPin} />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{content.name ?? t('inbox.thread.location')}</span>
            {content.address ? (
              <span className="text-sm text-secondary">{content.address}</span>
            ) : null}
            <Link href={map} target="_blank" type="supporting">
              {t('inbox.thread.openMap')}
            </Link>
          </span>
        </span>
      );
    }
    case 'contacts':
      return (
        <span className="flex flex-col gap-2">
          {content.contacts.map((contact, index) => (
            <span key={index} className={CARD}>
              <LineIcon icon={Contact} />
              <span className="flex min-w-0 flex-col">
                <span className="font-medium">{contact.name}</span>
                {contact.phones.map((phone) => (
                  <span key={phone} className="font-mono text-xs text-secondary tabular-nums">
                    {phone}
                  </span>
                ))}
              </span>
            </span>
          ))}
        </span>
      );
    case 'reaction':
      return (
        <span className="text-sm text-secondary">
          {content.emoji
            ? t('inbox.thread.reacted', { emoji: content.emoji })
            : t('inbox.thread.reactionRemoved')}
        </span>
      );
    case 'interactive_reply':
      return (
        <span className="flex items-start gap-2">
          <LineIcon icon={ListChecks} />
          <span className="flex flex-col">
            <span className="font-mono text-xs text-secondary">
              {t(`inbox.thread.picked.${content.kind}`)}
            </span>
            <span className="font-medium">{content.title}</span>
            {content.description ? (
              <span className="text-sm text-secondary">{content.description}</span>
            ) : null}
          </span>
        </span>
      );
    case 'button':
      return (
        <span className="flex items-start gap-2">
          <LineIcon icon={MousePointerClick} />
          <span className="flex flex-col">
            <span className="font-mono text-xs text-secondary">{t('inbox.thread.tapped')}</span>
            <span className="font-medium">{content.text}</span>
          </span>
        </span>
      );
    case 'template':
      // M1-22: what the customer read, labelled so the team knows it was a template.
      return (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 font-mono text-xs text-secondary">
            <LineIcon icon={LayoutTemplate} />
            {t('inbox.thread.template', { name: content.name })}
          </span>
          <span className="whitespace-pre-wrap break-words">{content.text}</span>
        </span>
      );
    case 'system':
      // M1-23: assignment and status changes, one quiet line in the middle of the thread.
      return <>{systemText(content, t)}</>;
    case 'story_reply':
      // M1-25: the story the customer answered, while Meta's link still works.
      return (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 font-mono text-xs text-secondary">
            <LineIcon icon={Reply} />
            {t('inbox.thread.storyReply')}
          </span>
          {content.storyUrl ? (
            <Link href={content.storyUrl} target="_blank" type="supporting">
              {t('inbox.thread.viewStory')}
            </Link>
          ) : null}
          {content.text ? (
            <span className="whitespace-pre-wrap break-words">{content.text}</span>
          ) : null}
        </span>
      );
    case 'story_mention':
      return (
        <span className={CARD}>
          <LineIcon icon={AtSign} />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{t('inbox.thread.storyMention')}</span>
            {content.storyUrl ? (
              <Link href={content.storyUrl} target="_blank" type="supporting">
                {t('inbox.thread.viewStory')}
              </Link>
            ) : null}
          </span>
        </span>
      );
    case 'shared_post':
      return (
        <span className={CARD}>
          <LineIcon icon={Share2} />
          <span className="flex min-w-0 flex-col">
            <span className="font-medium">{content.title ?? t('inbox.thread.sharedPost')}</span>
            {content.url ? (
              <Link href={content.url} target="_blank" type="supporting">
                {t('inbox.thread.openPost')}
              </Link>
            ) : null}
          </span>
        </span>
      );
    case 'unsupported':
      return (
        <span className={NOTICE}>
          <LineIcon icon={CircleAlert} />
          {unsupportedMessageText(content.channel)}
        </span>
      );
  }
}

type SystemContent = Extract<ThreadMessage['content'], { type: 'system' }>;

/** "Asha assigned this to Ravi", "Asha took the conversation", "Reopened by a new message"... */
export function systemText(c: SystemContent, t: TFunction): string {
  const actor = c.actorName ?? '';
  const assignee = c.assigneeName ?? '';
  switch (c.event) {
    case 'assigned':
      return actor === assignee
        ? t('inbox.system.took', { actor })
        : t('inbox.system.assigned', { actor, assignee });
    case 'unassigned':
      return actor === assignee
        ? t('inbox.system.released', { actor })
        : t('inbox.system.unassigned', { actor, assignee });
    case 'resolved':
      return t('inbox.system.resolved', { actor });
    case 'reopened':
      return c.actorName
        ? t('inbox.system.reopened', { actor })
        : t('inbox.system.reopenedByCustomer');
  }
}
