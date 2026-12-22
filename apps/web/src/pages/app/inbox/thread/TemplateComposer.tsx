import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  renderTemplate,
  templateVariableSchema,
  type InboxTemplate,
  type TemplatePlaceholder,
} from '@setubandh/shared';
import { LineIcon } from '@setubandh/ui';
import { FileText, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../../../api/client';
import { useSendMessage, useTemplates } from '../../../../api/inbox';

const reasonOf = (error: unknown) =>
  error instanceof ApiError
    ? (Object.values(error.fields)[0] ?? error.message)
    : (error as Error).message;

/** "Header value 1", "Value 2", "first_name": a readable label for each variable. */
function useVariableLabel() {
  const { t } = useTranslation();
  return (p: TemplatePlaceholder) => {
    const name = /^\d+$/.test(p.key) ? p.key : p.key.replace(/_/g, ' ');
    return p.part === 'header'
      ? t('inbox.templates.headerVariable', { name })
      : t('inbox.templates.variable', { name });
  };
}

/**
 * The composer when WhatsApp's 24-hour window is closed (M1-22; FR-INBOX-14, FR-TPL-04): the only
 * way to restart the chat is an approved template. The agent picks one, fills its variables and
 * sees exactly what the customer will read before sending.
 */
export function TemplateComposer({
  conversationId,
  closedFor,
}: {
  conversationId: string;
  /** "3 h", or null when the customer has never written. */
  closedFor: string | null;
}) {
  const { t } = useTranslation();
  const templates = useTemplates(conversationId, true);
  const send = useSendMessage(conversationId);
  const labelOf = useVariableLabel();
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [values, setValues] = useState<string[]>([]);
  const [errors, setErrors] = useState<(string | undefined)[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  const list = templates.data ?? [];
  const chosen: InboxTemplate | undefined = list.find((x) => x.id === templateId);
  const preview = chosen ? renderTemplate(chosen, values) : '';

  const choose = (id: string) => {
    setTemplateId(id);
    const next = list.find((x) => x.id === id);
    setValues(next ? next.placeholders.map(() => '') : []);
    setErrors([]);
    setFailure(null);
    key.current = null;
  };

  const submit = () => {
    if (send.isPending) return;
    if (!chosen) {
      setFailure(t('inbox.templates.chooseFirst'));
      return;
    }
    if (chosen.unsendableReason) return;
    const checked = values.map((v) => templateVariableSchema.safeParse(v));
    const problems = checked.map((r) => (r.success ? undefined : r.error.issues[0]?.message));
    setErrors(problems);
    if (problems.some(Boolean)) return;
    key.current ??= crypto.randomUUID();
    setFailure(null);
    send.mutate(
      {
        idempotencyKey: key.current,
        template: { id: chosen.id, variables: checked.map((r) => (r.success ? r.data : '')) },
      },
      {
        onSuccess: () => {
          key.current = null;
          setTemplateId(undefined);
          setValues([]);
        },
        onError: (cause) => setFailure(t('inbox.templates.failed', { reason: reasonOf(cause) })),
      },
    );
  };

  const intro = closedFor
    ? t('inbox.templates.closedFor', { amount: closedFor })
    : t('inbox.templates.neverOpened');

  return (
    <span className="flex flex-col gap-3" data-testid="template-composer">
      <Text type="supporting">{intro}</Text>
      {templates.isPending ? (
        <span className="flex flex-col gap-2" aria-busy="true">
          <Skeleton width="100%" height={36} />
          <Skeleton width="60%" height={16} />
        </span>
      ) : templates.isLoadingError ? (
        <Banner
          status="error"
          title={t('inbox.templates.loadFailed')}
          endContent={
            <Button size="sm" label={t('common.retry')} onClick={() => void templates.refetch()} />
          }
        />
      ) : list.length === 0 ? (
        <EmptyState
          headingLevel={3}
          icon={<LineIcon icon={FileText} />}
          title={t('inbox.templates.emptyTitle')}
          description={t('inbox.templates.emptyDescription')}
        />
      ) : (
        <>
          <Selector
            label={t('inbox.templates.choose')}
            placeholder={t('inbox.templates.placeholder')}
            options={list.map((x) => ({
              value: x.id,
              label: `${x.name} · ${x.language}`,
              description: x.unsendableReason ?? x.text.replace(/\s+/g, ' ').slice(0, 90),
              disabled: !!x.unsendableReason,
            }))}
            value={templateId}
            onChange={(id) => choose(id)}
          />
          {chosen ? (
            <>
              {chosen.placeholders.length > 0 ? (
                <span className="grid gap-3 sm:grid-cols-2">
                  {chosen.placeholders.map((p, i) => (
                    <TextInput
                      key={`${p.part}-${p.key}`}
                      label={labelOf(p)}
                      value={values[i] ?? ''}
                      onChange={(value) => {
                        setValues((old) => old.map((v, j) => (j === i ? value : v)));
                        setErrors((old) => old.map((e, j) => (j === i ? undefined : e)));
                        key.current = null;
                      }}
                      isRequired
                      width="100%"
                      status={errors[i] ? { type: 'error', message: errors[i] } : undefined}
                    />
                  ))}
                </span>
              ) : null}
              <span className="flex flex-col gap-1">
                <Text type="label">{t('inbox.templates.preview')}</Text>
                <span
                  className="block whitespace-pre-wrap rounded-[12px] border border-border bg-surface-1 px-3 py-2 text-sm text-primary"
                  aria-live="polite"
                  data-testid="template-preview"
                >
                  {preview}
                </span>
              </span>
            </>
          ) : null}
          {failure ? <Banner status="error" title={failure} /> : null}
          <span className="flex justify-end">
            <Button
              variant="primary"
              label={t('inbox.templates.send')}
              icon={<LineIcon icon={Send} />}
              isLoading={send.isPending}
              onClick={submit}
            />
          </span>
        </>
      )}
    </span>
  );
}
