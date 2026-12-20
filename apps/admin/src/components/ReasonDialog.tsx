import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Stack } from '@astryxdesign/core/Stack';
import { TextArea } from '@astryxdesign/core/TextArea';
import { adminReasonSchema } from '@setubandh/shared';
import { useState, type ReactNode } from 'react';
import { FormError } from './FormError';

/**
 * Every admin change asks why (M1-30): the reason goes to the platform audit log. The reason is
 * checked on submit, never by disabling the button; the API's message shows on failure.
 */
export function ReasonDialog({
  isOpen,
  title,
  lead,
  submitLabel,
  isDestructive = false,
  onClose,
  onSubmit,
  validate,
  children,
}: {
  isOpen: boolean;
  title: string;
  lead: string;
  submitLabel: string;
  isDestructive?: boolean;
  onClose: () => void;
  /** Resolves when done; throws an ApiError to show its message. */
  onSubmit: (reason: string) => Promise<void>;
  /** Checks the extra fields on submit; false keeps the dialog open (they show their errors). */
  validate?: () => boolean;
  /** Extra fields above the reason (the note editor). */
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isSaving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = adminReasonSchema.safeParse(reason);
    const isExtraValid = validate ? validate() : true;
    setFieldError(parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Say why.'));
    if (!parsed.success || !isExtraValid) return;
    setError(null);
    setSaving(true);
    try {
      await onSubmit(parsed.data);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => (open ? undefined : onClose())}
      purpose="form"
      width={520}
    >
      <DialogHeader
        title={title}
        subtitle={lead}
        onOpenChange={(open) => (open ? undefined : onClose())}
      />
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-5">
        <Stack gap={4}>
          <FormError error={error} />
          {children}
          <TextArea
            label="Reason"
            description="Kept in the audit log with your name."
            value={reason}
            onChange={(value) => setReason(value)}
            isRequired
            rows={3}
            status={fieldError ? { type: 'error', message: fieldError } : undefined}
          />
          <span className="flex flex-wrap justify-end gap-2">
            <Button label="Cancel" onClick={onClose} />
            <Button
              type="submit"
              variant={isDestructive ? 'destructive' : 'primary'}
              label={submitLabel}
              isLoading={isSaving}
            />
          </span>
        </Stack>
      </form>
    </Dialog>
  );
}
