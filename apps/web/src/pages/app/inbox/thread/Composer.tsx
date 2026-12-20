import { Button } from '@astryxdesign/core/Button';
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatSendButton,
  type ChatComposerInputHandle,
} from '@astryxdesign/core/Chat';
import { Popover } from '@astryxdesign/core/Popover';
import { Token } from '@astryxdesign/core/Token';
import { FILE_LIMITS, MESSAGE_CAPTION_MAX, MESSAGE_TEXT_MAX } from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { FileText, Paperclip, Smile } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { uploadAttachment, useSendMessage } from '../../../../api/inbox';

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

const reasonOf = (error: unknown) =>
  error instanceof ApiError
    ? (Object.values(error.fields)[0] ?? error.message)
    : (error as Error).message;

/**
 * The reply box (FR-INBOX-13): text with emoji, one attached file, Enter to send and Shift+Enter
 * for a new line. A send that fails keeps the draft, and trying again reuses the same
 * Idempotency-Key, so a reply the server already stored is never sent twice.
 */
export function Composer({
  conversationId,
  contactName,
}: {
  conversationId: string;
  contactName: string;
}) {
  const { t } = useTranslation();
  const send = useSendMessage(conversationId);
  const input = useRef<ChatComposerInputHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const key = useRef<string | null>(null);
  const upload = useRef<AbortController | null>(null);
  const [text, setText] = useState('');
  const [attached, setAttached] = useState<Attached | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);

  useEffect(() => () => upload.current?.abort(), []);

  const max = attached ? MESSAGE_CAPTION_MAX : MESSAGE_TEXT_MAX;
  const trimmed = text.trim();
  const tooLong = trimmed.length > max;
  const canSend =
    !send.isPending &&
    !attached?.uploading &&
    !tooLong &&
    (trimmed.length > 0 || !!attached?.fileId);

  // A changed draft is a different message: it gets a new key.
  const edit = (value: string) => {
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

  const submit = () => {
    if (!canSend) return;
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

  return (
    <span className="block border-t border-border px-4 py-3 sm:px-6">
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
        isDisabled={send.isPending}
        status={status}
        drawer={
          attached ? (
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
            <Button
              size="sm"
              variant="ghost"
              isIconOnly
              label={t('inbox.composer.attach')}
              tooltip={t('inbox.composer.attach')}
              icon={<LineIcon icon={Paperclip} />}
              isDisabled={!!attached || send.isPending}
              onClick={() => picker.current?.click()}
            />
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
            onFiles={attach}
            hasHistory={false}
            pasteAsToken={false}
            maxRows={6}
            label={t('inbox.composer.label', { name: contactName })}
            placeholder={t('inbox.composer.placeholder')}
            isDisabled={send.isPending}
          />
        }
        sendButton={<ChatSendButton isDisabled={!canSend} onSend={submit} />}
      />
    </span>
  );
}
