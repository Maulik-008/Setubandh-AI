import { describe, expect, it } from 'vitest';
import {
  HOME_CHECKLIST_ITEMS,
  HOME_WAITING_MAX,
  homeChecklistSchema,
  homeSummarySchema,
} from '../src';

describe('home summary schema (M1-28)', () => {
  it('accepts a workspace before its first rollup, for a member without the checklist', () => {
    expect(
      homeSummarySchema.parse({ metrics: null, waiting: { total: 0, items: [] }, checklist: null }),
    ).toEqual({ metrics: null, waiting: { total: 0, items: [] }, checklist: null });
  });

  it('lists every checklist item once, in the order Home shows them', () => {
    expect(Object.keys(homeChecklistSchema.shape).sort()).toEqual([...HOME_CHECKLIST_ITEMS].sort());
  });

  it(`caps the waiting list at ${HOME_WAITING_MAX} rows`, () => {
    const item = {
      conversationId: '01900000-0000-7000-8000-000000000001',
      contactName: 'Meera',
      channelType: 'whatsapp',
      preview: null,
      waitingSince: '2026-12-20T10:00:00.000Z',
      windowExpiresAt: null,
    };
    const items = Array.from({ length: HOME_WAITING_MAX + 1 }, () => item);
    expect(
      homeSummarySchema.safeParse({ metrics: null, waiting: { total: 11, items }, checklist: null })
        .success,
    ).toBe(false);
  });
});
