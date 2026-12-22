import { CHANNEL_TYPES } from './channels';
import { z } from './zod';

/** Home (M1-28, plan §4.3). */
export const HOME_WAITING_MAX = 10;
/** Wait pills: amber from 15 minutes, coral from 60. */
export const HOME_WAIT_WARN_MINUTES = 15;
export const HOME_WAIT_LATE_MINUTES = 60;

export const homeMetricsSchema = z.object({
  openCount: z.number().int().nonnegative(),
  unassignedCount: z.number().int().nonnegative(),
  newToday: z.number().int().nonnegative(),
  medianFirstReplySeconds: z.number().int().nonnegative().nullable(),
  firstReplySample: z.number().int().nonnegative(),
  computedAt: z.iso.datetime(),
});
export type HomeMetrics = z.infer<typeof homeMetricsSchema>;

export const homeWaitingItemSchema = z.object({
  conversationId: z.uuid(),
  contactName: z.string(),
  channelType: z.enum(CHANNEL_TYPES),
  preview: z.string().nullable(),
  waitingSince: z.iso.datetime(),
  /** When the reply window ends (redesign phase 7): the ring on the row. Null: not started. */
  windowExpiresAt: z.iso.datetime().nullable(),
});
export type HomeWaitingItem = z.infer<typeof homeWaitingItemSchema>;

export const homeChecklistSchema = z.object({
  emailVerified: z.boolean(),
  whatsappConnected: z.boolean(),
  metaConnected: z.boolean(),
  teammateInvited: z.boolean(),
  firstReplySent: z.boolean(),
});
export type HomeChecklist = z.infer<typeof homeChecklistSchema>;
export const HOME_CHECKLIST_ITEMS = [
  'emailVerified',
  'whatsappConnected',
  'metaConnected',
  'teammateInvited',
  'firstReplySent',
] as const satisfies readonly (keyof HomeChecklist)[];

export const homeSummarySchema = z.object({
  /** Null until the worker's first rollup for the workspace. */
  metrics: homeMetricsSchema.nullable(),
  waiting: z.object({
    total: z.number().int().nonnegative(),
    items: z.array(homeWaitingItemSchema).max(HOME_WAITING_MAX),
  }),
  /** Null for members who cannot do the setup (no `channels.manage`). */
  checklist: homeChecklistSchema.nullable(),
});
export type HomeSummary = z.infer<typeof homeSummarySchema>;
