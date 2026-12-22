import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { TextArea } from '@astryxdesign/core/TextArea';
import { useToast } from '@astryxdesign/core/Toast';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  createSavedReplyRequestSchema,
  type CreateSavedReplyRequest,
  type SavedReply,
} from '@setubandh/shared';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../api/client';
import { useCreateSavedReply, useUpdateSavedReply } from '../../api/savedReplies';
import { FormError } from '../../components/FormError';
import { TextField } from '../../components/TextField';
import { useCan } from '../../workspace/WorkspaceProvider';

/**
 * Create or edit a saved reply (FR-INBOX-47). The scope is chosen once, at creation; members
 * without `saved_replies.manage_shared` only make their own.
 */
export function SavedReplyDialog({
  isOpen,
  editing,
  onClose,
}: {
  isOpen: boolean;
  /** The reply being edited, or null to create one. */
  editing: SavedReply | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const showToast = useToast();
  const canShare = useCan('saved_replies.manage_shared');
  const create = useCreateSavedReply();
  const update = useUpdateSavedReply();
  const [error, setError] = useState<unknown>(null);
  // The page remounts this dialog per reply (key), so the form starts from that reply.
  const form = useForm<CreateSavedReplyRequest>({
    resolver: zodResolver(createSavedReplyRequestSchema),
    defaultValues: {
      shortcut: editing?.shortcut ?? '',
      body: editing?.body ?? '',
      scope: editing?.scope ?? (canShare ? 'shared' : 'personal'),
    },
  });

  const onSubmit = form.handleSubmit(async ({ shortcut, body, scope }) => {
    setError(null);
    try {
      if (editing) await update.mutateAsync({ id: editing.id, shortcut, body });
      else await create.mutateAsync({ shortcut, body, scope });
      showToast({ body: t('settings.savedReplies.saved', { shortcut }) });
      onClose();
    } catch (e) {
      // A taken shortcut belongs under its field; anything else above the form.
      const field = e instanceof ApiError ? e.fields.shortcut : undefined;
      if (field) form.setError('shortcut', { message: field });
      else setError(e);
    }
  });

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => (open ? undefined : onClose())}
      purpose="form"
      width={520}
    >
      <DialogHeader
        title={
          editing
            ? t('settings.savedReplies.editTitle', { shortcut: editing.shortcut })
            : t('settings.savedReplies.newTitle')
        }
        subtitle={t('settings.savedReplies.dialogLead')}
        onOpenChange={(open) => (open ? undefined : onClose())}
      />
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="mt-5">
        <Stack gap={4}>
          <FormError error={error} />
          <TextField
            control={form.control}
            name="shortcut"
            label={t('settings.savedReplies.shortcut')}
            description={t('settings.savedReplies.shortcutHelp')}
            autoComplete="off"
            hasAutoFocus
          />
          <Controller
            control={form.control}
            name="body"
            render={({ field, fieldState }) => (
              <TextArea
                label={t('settings.savedReplies.body')}
                description={t('settings.savedReplies.bodyHelp')}
                value={field.value}
                onChange={(value) => field.onChange(value)}
                isRequired
                rows={5}
                status={
                  fieldState.error
                    ? { type: 'error', message: fieldState.error.message }
                    : undefined
                }
              />
            )}
          />
          {editing || !canShare ? null : (
            <Controller
              control={form.control}
              name="scope"
              render={({ field }) => (
                <Selector
                  label={t('settings.savedReplies.scope')}
                  options={[
                    {
                      value: 'shared',
                      label: t('settings.savedReplies.sharedOption'),
                      description: t('settings.savedReplies.sharedHelp'),
                    },
                    {
                      value: 'personal',
                      label: t('settings.savedReplies.personalOption'),
                      description: t('settings.savedReplies.personalHelp'),
                    },
                  ]}
                  value={field.value}
                  onChange={(value) => field.onChange(value ?? 'shared')}
                />
              )}
            />
          )}
          <Button
            type="submit"
            variant="primary"
            width="100%"
            label={t('settings.savedReplies.save')}
            isLoading={form.formState.isSubmitting}
          />
        </Stack>
      </form>
    </Dialog>
  );
}
