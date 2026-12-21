import { Link } from '@astryxdesign/core/Link';
import { Button } from '@astryxdesign/core/Button';
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatSendButton,
  type ChatComposerInputHandle,
  type ChatComposerTrigger,
} from '@astryxdesign/core/Chat';
import { Popover } from '@astryxdesign/core/Popover';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { createStaticSource, TypeaheadItem } from '@astryxdesign/core/Typeahead';
import {
  FILE_LIMITS,
  MESSAGE_CAPTION_MAX,
  MESSAGE_TEXT_MAX,
  NOTE_BODY_MAX,
  channelHasTemplates,
  fillSavedReply,
  type ChannelType,
  type SavedReply,
  type WindowState,
} from '@setubandh/shared';
import { CATEGORY_BADGE_VARIANT, LineIcon } from '@setubandh/ui';
import { FileText, NotebookPen, Paperclip, Reply, Smile } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { uploadAttachment, useCreateNote, useSendMessage } from '../../../../api/inbox';
import { useTypingSignal } from '../../../../realtime/presenceContext';
import { useSavedReplies } from '../../../../api/savedReplies';
import { useMembers } from '../../../../api/settings';
import { useSession } from '../../../../auth/SessionProvider';
import { TemplateComposer } from './TemplateComposer';
import { windowSpan } from './useWindow';
import { helpPath } from '../../../help/slugs';

type Mode = 'reply' | 'note';

/** Notes sit on amber, like the note cards in the thread, so the mode is never in doubt. */
const FRAME: Record<Mode, string> = {
  // A size container: the saved-reply chips show only when the box is wide enough (see below).
  reply: '@container block border-t border-border px-4 py-3 sm:px-6',
  note: '@container block border-t border-border bg-tint-amber px-4 py-3 sm:px-6',
};
/** The reply frame when the window is closed: a column for the switch and the template picker. */
const CLOSED_FRAME = 'flex flex-col gap-3 border-t border-border px-4 py-3 sm:px-6';

/** A short, common set: the full picker is the phone's own emoji keyboard. */
const EMOJI = [
  '🙂',
  '😊',
  '😂',
  '🙏',
  '👍',
  '👌',
  '🎉',
  '❤️',
  '😍',
  '😅',
  '🤔',
  '😢',
  '✅',
  '📦',
  '🚚',
  '⏰',
];

const ACCEPT = Object.keys(FILE_LIMITS.attachment).join(',');

interface Attached {
  file: File;
  fileId: string | null;
  uploading: boolean;
}

/** How many saved replies show as chips under an empty reply box. */
const CHIPS = 3;

/** A one-line preview of a saved reply, for the picker and chip tooltips. */
const excerpt = (text: string, max = 90) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const reasonOf = (error: unknown) =>
  error instanceof ApiError
    ? (Object.values(error.fields)[0] ?? error.message)
    : (error as Error).message;

/**
 * The reply box (FR-INBOX-13): text with emoji, one attached file, Enter to send and Shift+Enter
 * for a new line. A send that fails keeps the draft, and trying again reuses the same
 * Idempotency-Key, so a reply the server already stored is never sent twice.
 *
 * In Note mode (FR-INBOX-16) the same box writes a private note instead: no attachments, and "@"
 * picks a teammate to notify. A note goes to its own endpoint, never to the channel.
 *
 * Saved replies (FR-INBOX-47): "/" opens a picker, and a few show as chips while the box is empty.
 * Either way the reply goes into the box with its variables filled in, for the agent to check
 * before sending; a value we do not know stays as `{{variable}}` so it is noticed.
 */
export function Composer({
  conversationId,
  contactName,
  customerName,
  channelType,
  messagingWindow,
}: {
  conversationId: string;
  /** For the input's label: the customer's name, or a generic word when there is none. */
  contactName: string;
  /** The customer's real name, if known, for `{{contact.first_name}}`. */
  customerName: string | null;
  /** Null until the conversation has loaded. */
  channelType: ChannelType | null;
  /** The 24-hour window (M1-22); null until the conversation has loaded. */
  messagingWindow: WindowState | null;
}) {
  const { t } = useTranslation();
  const send = useSendMessage(conversationId);
  const signalTyping = useTypingSignal(conversationId);
  const createNote = useCreateNote(conversationId);
  const members = useMembers();
  const savedReplies = useSavedReplies();
  const { state: session } = useSession();
  const [mode, setMode] = useState<Mode>('reply');
  /** Teammates picked from the "@" menu: membership id by the "@Name" put into the text. */
  const picked = useRef(new Map<string, string>());
  const input = useRef<ChatComposerInputHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const key = useRef<string | null>(null);
  const upload = useRef<AbortController | null>(null);
  const [text, setText] = useState('');
  const [attached, setAttached] = useState<Attached | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  useEffect(() => () => upload.current?.abort(), []);

  const isNote = mode === 'note';
  const pending = send.isPending || createNote.isPending;
  const max = isNote ? NOTE_BODY_MAX : attached ? MESSAGE_CAPTION_MAX : MESSAGE_TEXT_MAX;
  const trimmed = text.trim();
  const tooLong = trimmed.length > max;
  const canSend = isNote
    ? !pending && !tooLong && trimmed.length > 0
    : !pending && !attached?.uploading && !tooLong && (trimmed.length > 0 || !!attached?.fileId);

  const mentionTrigger = useMemo<ChatComposerTrigger>(() => {
    const items = (members.data?.members ?? []).map((m) => ({
      id: m.id,
      label: m.name,
      auxiliaryData: { role: m.role },
    }));
    return {
      character: '@',
      searchSource: createStaticSource(items),
      renderItem: (item) => (
        <TypeaheadItem
          item={item}
          description={t(`roles.${(item.auxiliaryData as { role: string }).role}`)}
        />
      ),
      onSelect: (item) => {
        const tag = `@${item.label}`;
        picked.current.set(tag, item.id);
        return { value: tag, label: tag, variant: CATEGORY_BADGE_VARIANT.amber };
      },
      emptySearchText: t('inbox.notes.noMatch'),
      menuLabel: t('inbox.notes.menu'),
      // Names have spaces: "@Asha A" still narrows to Asha Agent.
      hasMultiWordQuery: true,
    };
  }, [members.data, t]);

  const fill = (reply: SavedReply) =>
    fillSavedReply(reply.body, { contactName: customerName, agentName: session.user?.name });

  const savedTrigger: ChatComposerTrigger = {
    character: '/',
    searchSource: createStaticSource(
      (savedReplies.data ?? []).map((reply) => ({
        id: reply.id,
        label: `/${reply.shortcut}`,
        auxiliaryData: reply,
      })),
      { keywords: (item) => [item.auxiliaryData.body] },
    ),
    renderItem: (item) => {
      const reply = item.auxiliaryData as SavedReply;
      return (
        <TypeaheadItem
          item={item}
          description={`${t(`inbox.savedReplies.${reply.scope}`)} · ${excerpt(reply.body)}`}
        />
      );
    },
    onSelect: (item) => fill(item.auxiliaryData as SavedReply),
    emptySearchText: t('inbox.savedReplies.noMatch'),
    menuLabel: t('inbox.savedReplies.menu'),
  };
  const chips = isNote || text.length > 0 ? [] : (savedReplies.data ?? []).slice(0, CHIPS);

  // A changed draft is a different message: it gets a new key.
  const edit = (value: string) => {
    if (value.length > 0) signalTyping(); // presence (M1-23): reply or note
    setText(value);
    key.current = null;
    setError(null);
  };

  const attach = (files: File[]) => {
    if (files.length === 0) return;
    if (files.length > 1 || attached) {
      setError(t('inbox.composer.oneFile'));
      return;
    }
    const file = files[0]!;
    key.current = null;
    setError(null);
    setAttached({ file, fileId: null, uploading: true });
    const controller = new AbortController();
    upload.current = controller;
    uploadAttachment(file, controller.signal)
      .then((fileId) => setAttached({ file, fileId, uploading: false }))
      .catch((cause: unknown) => {
        if ((cause as Error).name === 'AbortError') return;
        setAttached(null);
        setError(t('inbox.composer.uploadFailed', { name: file.name, reason: reasonOf(cause) }));
      });
  };

  const removeFile = () => {
    upload.current?.abort();
    setAttached(null);
    key.current = null;
    input.current?.focus();
  };

  const submitNote = () => {
    // Only teammates whose "@Name" is still in the text are notified.
    const mentions = [...picked.current]
      .filter(([tag]) => trimmed.includes(tag))
      .map(([, id]) => id);
    createNote.mutate(
      { body: trimmed, mentions },
      {
        onSuccess: () => {
          picked.current.clear();
          setText('');
          input.current?.focus();
        },
        onError: (cause) => setError(t('inbox.notes.failed', { reason: reasonOf(cause) })),
      },
    );
  };

  const submit = () => {
    if (!canSend) return;
    setError(null);
    if (isNote) {
      submitNote();
      return;
    }
    key.current ??= crypto.randomUUID();
    setError(null);
    send.mutate(
      {
        idempotencyKey: key.current,
        ...(trimmed ? { text: trimmed } : {}),
        ...(attached?.fileId ? { fileId: attached.fileId } : {}),
      },
      {
        onSuccess: () => {
          key.current = null;
          setText('');
          setAttached(null);
          input.current?.focus();
        },
        onError: (cause) => setError(t('inbox.composer.sendFailed', { reason: reasonOf(cause) })),
      },
    );
  };

  const status = error
    ? { type: 'error' as const, message: error }
    : tooLong
      ? { type: 'warning' as const, message: t('inbox.composer.tooLong', { max }) }
      : undefined;

  const modeSwitch = (
    <SegmentedControl
      size="sm"
      label={t('inbox.composer.mode')}
      value={mode}
      onChange={(value) => {
        setMode(value as Mode);
        setError(null);
        input.current?.focus();
      }}
    >
      <SegmentedControlItem
        value="reply"
        label={t('inbox.composer.reply')}
        icon={<LineIcon icon={Reply} />}
      />
      <SegmentedControlItem
        value="note"
        label={t('inbox.composer.note')}
        icon={<LineIcon icon={NotebookPen} />}
      />
    </SegmentedControl>
  );

  // M1-22: outside the 24-hour window a reply can only be a WhatsApp template; notes still work.
  if (!isNote && messagingWindow && !messagingWindow.open && channelType) {
    const span = messagingWindow.msLeft === null ? null : windowSpan(messagingWindow.msLeft);
    return (
      <span className={CLOSED_FRAME}>
        <span className="flex flex-wrap items-center justify-between gap-2">
          {modeSwitch}
          <Link href={helpPath('24-hour-window')}>{t('help.window')}</Link>
        </span>
        {channelHasTemplates(channelType) ? (
          <TemplateComposer
            conversationId={conversationId}
            closedFor={span ? t(`inbox.window.${span.unit}`, { count: span.count }) : null}
          />
        ) : (
          <span data-testid="window-closed-notice">
            <Text type="supporting">{t('inbox.window.customerFirst')}</Text>
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={FRAME[mode]}>
      <input
        ref={picker}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          attach([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = '';
        }}
      />
      <ChatComposer
        value={text}
        onChange={edit}
        onSubmit={submit}
        density="compact"
        elevation="none"
        isDisabled={pending}
        status={status}
        headerContext={
          isNote ? (
            <span className="font-mono text-[11px] text-foreground/70">
              {t('inbox.notes.private')}
            </span>
          ) : undefined
        }
        drawer={
          attached && !isNote ? (
            <ChatComposerDrawer count={1} label={t('inbox.composer.attached')}>
              <Token
                label={
                  attached.uploading
                    ? t('inbox.composer.uploading', { name: attached.file.name })
                    : attached.file.name
                }
                icon={<LineIcon icon={FileText} />}
                onRemove={removeFile}
                description={t('inbox.composer.removeFile', { name: attached.file.name })}
              />
            </ChatComposerDrawer>
          ) : undefined
        }
        headerActions={
          <>
            {modeSwitch}
            {isNote ? null : (
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                label={t('inbox.composer.attach')}
                tooltip={t('inbox.composer.attach')}
                icon={<LineIcon icon={Paperclip} />}
                isDisabled={!!attached || pending}
                onClick={() => picker.current?.click()}
              />
            )}
            <Popover
              label={t('inbox.composer.emojiPicker')}
              isOpen={emojiOpen}
              onOpenChange={setEmojiOpen}
              placement="above"
              padding={2}
              content={
                <span className="grid grid-cols-8 gap-1">
                  {EMOJI.map((emoji) => (
                    <Button
                      key={emoji}
                      size="sm"
                      variant="ghost"
                      isIconOnly
                      label={emoji}
                      icon={<span aria-hidden="true">{emoji}</span>}
                      onClick={() => {
                        input.current?.insertText(emoji);
                        setEmojiOpen(false);
                        input.current?.focus();
                      }}
                    />
                  ))}
                </span>
              }
            >
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                label={t('inbox.composer.emoji')}
                tooltip={t('inbox.composer.emoji')}
                icon={<LineIcon icon={Smile} />}
              />
            </Popover>
          </>
        }
        input={
          <ChatComposerInput
            handleRef={input}
            value={text}
            onChange={edit}
            // Enter sends here, not in the input: the input would empty itself even when the send
            // fails, and it ignores Enter for a file sent without text.
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
            onFiles={isNote ? undefined : attach}
            triggers={isNote ? [mentionTrigger] : [savedTrigger]}
            hasHistory={false}
            pasteAsToken={false}
            maxRows={6}
            label={
              isNote
                ? t('inbox.notes.inputLabel')
                : t('inbox.composer.label', { name: contactName })
            }
            placeholder={isNote ? t('inbox.notes.placeholder') : t('inbox.composer.placeholder')}
            isDisabled={pending}
          />
        }
        footerActions={
          chips.length > 0 ? (
            <span
              role="group"
              aria-label={t('inbox.savedReplies.chips')}
              // Only in a box 36rem or wider: in a narrower one (a phone, a laptop, beside the contact rail) the row
              // would cover the wrapped placeholder. "/" works everywhere.
              className="hidden min-w-0 flex-wrap items-center gap-1 @xl:flex"
            >
              {chips.map((reply) => (
                <Button
                  key={reply.id}
                  size="sm"
                  label={`/${reply.shortcut}`}
                  tooltip={excerpt(reply.body)}
                  isDisabled={pending}
                  onClick={() => {
                    input.current?.insertText(fill(reply));
                    input.current?.focus();
                  }}
                />
              ))}
            </span>
          ) : undefined
        }
        sendButton={<ChatSendButton isDisabled={!canSend} onSend={submit} />}
      />
    </span>
  );
}
