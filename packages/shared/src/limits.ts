import { z } from './zod';

// Beta limits and signup mode (M1-31; plan §4.1, §4.2; requirements §5.4, §8.4).

/** Workspace limits. MVP 2 adds `aiRepliesPerMonth` to the same object (plan §6.5). */
export const LIMIT_KEYS = [
  'members',
  'whatsapp',
  'messenger',
  'instagram',
  'historyMonths',
] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** The largest value an admin may set for any limit. */
export const LIMIT_MAX = 10_000;

export const limitsSchema = z
  .object({
    members: z.number().int().min(0),
    whatsapp: z.number().int().min(0),
    messenger: z.number().int().min(0),
    instagram: z.number().int().min(0),
    historyMonths: z.number().int().min(0),
  })
  .openapi('WorkspaceLimits');
export type Limits = z.infer<typeof limitsSchema>;

/** English names for admin screens and refusal messages. */
export const LIMIT_LABELS: Readonly<Record<LimitKey, string>> = {
  members: 'Members',
  whatsapp: 'WhatsApp numbers',
  messenger: 'Facebook Pages',
  instagram: 'Instagram accounts',
  historyMonths: 'Message history (months)',
};

/** What counts towards each limit right now (history is a duration, not a count). */
export const limitUsageSchema = z.object({
  /** Active members plus open invitations. */
  members: z.number().int(),
  whatsapp: z.number().int(),
  messenger: z.number().int(),
  instagram: z.number().int(),
});
export type LimitUsage = z.infer<typeof limitUsageSchema>;

export const workspaceLimitsResponseSchema = z
  .object({ limits: limitsSchema, usage: limitUsageSchema })
  .openapi('WorkspaceLimitsResponse');
export type WorkspaceLimitsResponse = z.infer<typeof workspaceLimitsResponseSchema>;

export const membersLimitMessage = (limit: number) =>
  `Your plan allows ${limit} member${limit === 1 ? '' : 's'} per workspace during the beta, counting pending invitations. Remove a member or revoke an invitation first, or contact us to raise the limit.`;
export const WORKSPACE_FULL_MESSAGE =
  'This workspace is full. Ask its owner to make room, then open the link again.';

// --- Signup mode --------------------------------------------------------------------------------

/** `invite_code` during the private pilot, `open` at public beta (plan §4.1). */
export const SIGNUP_MODES = ['open', 'invite_code'] as const;
export type SignupMode = (typeof SIGNUP_MODES)[number];

export const signupConfigResponseSchema = z
  .object({ mode: z.enum(SIGNUP_MODES) })
  .openapi('SignupConfig');
export type SignupConfigResponse = z.infer<typeof signupConfigResponseSchema>;

/** 12 characters from an alphabet without 0, O, 1 or I, shown as XXXX-XXXX-XXXX. */
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 12;

/** Case and dashes do not matter: "abcd-efgh-jkmn" and "ABCDEFGHJKMN" are the same code. */
export const normaliseInviteCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

export const inviteCodeInputSchema = z
  .string()
  .trim()
  .max(40)
  .transform(normaliseInviteCode)
  .optional();
