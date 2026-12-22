import { MESSAGE_TEXT_MAX } from './inbox';
import { z } from './zod';

/**
 * Saved replies (M1-21, FR-INBOX-47): shared with the workspace or personal, typed in the
 * composer as `/shortcut`, with two variables filled in when inserted.
 */

export const SAVED_REPLY_SHORTCUT_MAX = 32;
export const SAVED_REPLY_SCOPES = ['shared', 'personal'] as const;
export type SavedReplyScope = (typeof SAVED_REPLY_SCOPES)[number];

/** The variables a saved reply may use, as typed in the body. */
export const SAVED_REPLY_VARIABLES = ['contact.first_name', 'agent.name'] as const;
export type SavedReplyVariable = (typeof SAVED_REPLY_VARIABLES)[number];

/** `{{ name }}`, spaces inside the braces allowed. */
const VARIABLE = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Lower case, no leading "/", letters, digits, "-" and "_" (so it can follow "/" in the composer). */
export const savedReplyShortcutSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(/^\/+/, '').toLowerCase())
  .pipe(
    z
      .string()
      .min(1, 'Enter a shortcut.')
      .max(SAVED_REPLY_SHORTCUT_MAX, `Keep the shortcut to ${SAVED_REPLY_SHORTCUT_MAX} characters.`)
      .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Use letters, numbers, "-" or "_", with no spaces.'),
  );

export const savedReplyBodySchema = z
  .string()
  .trim()
  .min(1, 'Enter the reply text.')
  .max(MESSAGE_TEXT_MAX, `Keep the reply to ${MESSAGE_TEXT_MAX} characters.`)
  .superRefine((body, ctx) => {
    for (const [, name] of body.matchAll(VARIABLE)) {
      if (!(SAVED_REPLY_VARIABLES as readonly string[]).includes(name ?? '')) {
        ctx.addIssue({
          code: 'custom',
          message: `"{{${name}}}" is not a variable. Use {{contact.first_name}} or {{agent.name}}.`,
        });
        return;
      }
    }
  });

export const createSavedReplyRequestSchema = z
  .object({
    shortcut: savedReplyShortcutSchema,
    body: savedReplyBodySchema,
    scope: z.enum(SAVED_REPLY_SCOPES),
  })
  .strict()
  .openapi('CreateSavedReplyRequest');
export type CreateSavedReplyRequest = z.infer<typeof createSavedReplyRequestSchema>;

/** The scope stays as created: a personal reply is shared by creating a shared one. */
export const updateSavedReplyRequestSchema = z
  .object({ shortcut: savedReplyShortcutSchema.optional(), body: savedReplyBodySchema.optional() })
  .strict()
  .refine((v) => v.shortcut !== undefined || v.body !== undefined, 'Change the shortcut or text.')
  .openapi('UpdateSavedReplyRequest');
export type UpdateSavedReplyRequest = z.infer<typeof updateSavedReplyRequestSchema>;

export const savedReplyParamsSchema = z.object({ id: z.uuid() });

export const savedReplySchema = z
  .object({
    id: z.uuid(),
    shortcut: z.string(),
    body: z.string(),
    scope: z.enum(SAVED_REPLY_SCOPES),
    /** Whether the viewer may change or delete it. */
    canEdit: z.boolean(),
    updatedAt: z.iso.datetime(),
  })
  .openapi('SavedReply');
export type SavedReply = z.infer<typeof savedReplySchema>;

export const savedReplyListResponseSchema = z
  .object({ data: z.array(savedReplySchema) })
  .openapi('SavedReplyList');
export type SavedReplyListResponse = z.infer<typeof savedReplyListResponseSchema>;

/**
 * The reply with its variables filled in. A value that is not known (a contact with no name, or only
 * a phone number for a name) leaves the variable as typed, so the agent sees it and fills it in.
 */
export function fillSavedReply(
  body: string,
  values: { contactName?: string | null; agentName?: string | null },
): string {
  const firstName = values.contactName?.trim().split(/\s+/)[0];
  const known: Record<SavedReplyVariable, string | undefined> = {
    // A contact with no profile name is stored under its phone number: that is not a name.
    'contact.first_name': firstName && /\p{L}/u.test(firstName) ? firstName : undefined,
    'agent.name': values.agentName?.trim() || undefined,
  };
  return body.replace(
    VARIABLE,
    (match, name: string) => known[name as SavedReplyVariable] ?? match,
  );
}
