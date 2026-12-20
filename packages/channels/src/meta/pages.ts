import {
  graphManagedPagesSchema,
  graphSuccessSchema,
  graphTokenResponseSchema,
} from '@setubandh/shared';
import type { GraphClient } from './graph';

// Facebook Login for Business, server side (M1-24; requirements §10.3). Each step is one Graph
// call. The short-lived code is exchanged first (see `exchangeCode`), then extended here.

/** The steps of a Facebook connect, in order; named in errors so the user knows what failed. */
export const FACEBOOK_CONNECT_STEPS = ['exchange', 'extend', 'pages', 'subscribe'] as const;
export type FacebookConnectStep = (typeof FACEBOOK_CONNECT_STEPS)[number];

/** Page webhook fields for MVP 1 (plan §5). Comments (`feed`) wait for M5. */
export const PAGE_SUBSCRIBED_FIELDS = [
  'messages',
  'messaging_postbacks',
  'message_reads',
  'message_deliveries',
  'message_echoes',
  'message_reactions',
] as const;

/** A short-lived user token → a long-lived one (about 60 days); Page tokens from it do not expire. */
export async function exchangeLongLivedUserToken(
  graph: GraphClient,
  input: { appId: string; appSecret: string; token: string },
): Promise<{ accessToken: string }> {
  const res = await graph.get('oauth/access_token', graphTokenResponseSchema, {
    query: {
      grant_type: 'fb_exchange_token',
      client_id: input.appId,
      client_secret: input.appSecret,
      fb_exchange_token: input.token,
    },
  });
  return { accessToken: res.access_token };
}

export interface ManagedPage {
  pageId: string;
  name: string;
  /** The Page token; absent when the person lacks a task on the Page that grants one. */
  accessToken: string | null;
  instagram: { accountId: string; username: string | null } | null;
}

/** Every Page the person manages, with its token and linked Instagram professional account. */
export async function listManagedPages(
  graph: GraphClient,
  userToken: string,
  options: { pageSize?: number; maxPages?: number } = {},
): Promise<ManagedPage[]> {
  const pages: ManagedPage[] = [];
  let after: string | undefined;
  for (let page = 0; page < (options.maxPages ?? 20); page++) {
    const res = await graph.get('me/accounts', graphManagedPagesSchema, {
      token: userToken,
      query: {
        fields: 'id,name,access_token,instagram_business_account{id,username}',
        limit: options.pageSize ?? 100,
        after,
      },
    });
    for (const p of res.data) {
      const ig = p.instagram_business_account;
      pages.push({
        pageId: p.id,
        name: p.name ?? p.id,
        accessToken: p.access_token ?? null,
        instagram: ig ? { accountId: ig.id, username: ig.username ?? null } : null,
      });
    }
    after = res.paging?.cursors?.after;
    if (!res.paging?.next || !after) return pages;
  }
  return pages;
}

/** Subscribe our app to the Page's messaging webhooks (Messenger, and Instagram through it). */
export async function subscribePage(
  graph: GraphClient,
  pageToken: string,
  pageId: string,
): Promise<void> {
  await graph.post(`${pageId}/subscribed_apps`, graphSuccessSchema, {
    token: pageToken,
    query: { subscribed_fields: PAGE_SUBSCRIBED_FIELDS.join(',') },
  });
}
