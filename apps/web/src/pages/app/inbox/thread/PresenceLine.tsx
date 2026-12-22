import { useTranslation } from 'react-i18next';
import type { PresencePerson } from '../../../../realtime/presence';
import { useConversationPresence } from '../../../../realtime/presenceContext';
import { useWorkspace } from '../../../../workspace/WorkspaceProvider';

const names = (people: PresencePerson[]) => people.map((p) => p.name);

/**
 * "Riya is viewing" / "Riya is typing…" (M1-23; FR-INBOX-19). A polite live region that stays
 * mounted (empty when nobody else is here), so screen readers hear changes.
 */
export function PresenceLine({ conversationId }: { conversationId: string }) {
  const { t, i18n } = useTranslation();
  const me = useWorkspace().current?.membershipId ?? null;
  const { viewing, typing } = useConversationPresence(conversationId, me);
  const list = (people: PresencePerson[]) =>
    new Intl.ListFormat(i18n.resolvedLanguage ?? 'en', { type: 'conjunction' }).format(
      names(people),
    );
  const parts: string[] = [];
  if (typing.length > 0) {
    parts.push(t('inbox.presence.typing', { names: list(typing), count: typing.length }));
  }
  if (viewing.length > 0) {
    parts.push(t('inbox.presence.viewing', { names: list(viewing), count: viewing.length }));
  }
  return (
    <span
      aria-live="polite"
      data-testid="presence-line"
      className="block min-h-5 px-6 font-mono text-xs text-secondary"
    >
      {parts.join(' · ')}
    </span>
  );
}
