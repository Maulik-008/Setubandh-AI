import {
  graphDebugTokenSchema,
  graphSuccessSchema,
  type ChannelStatusReason,
  type ChannelType,
} from '@setubandh/shared';
import type { GraphClient } from './graph';

// Channel health (M1-26; requirements §10.9, FR-CH-04, FR-CH-05): what Meta says about a token,
// why a channel needs attention, and unsubscribing webhooks on Disconnect.

/** The permission each channel cannot send without (requirements §10.8). */
export const REQUIRED_SCOPE: Readonly<Record<ChannelType, string>> = {
  whatsapp: 'whatsapp_business_messaging',
  messenger: 'pages_messaging',
  instagram: 'instagram_manage_messages',
};

export interface TokenHealth {
  isValid: boolean;
  /** Null when the token does not expire. */
  expiresAt: Date | null;
  scopes: string[];
}

/**
 * `GET /debug_token` with the app token (`{app-id}|{app-secret}`): Meta's own view of a channel's
 * token. The app token goes in the query as Meta documents; it is never logged (rule 7).
 */
export async function debugToken(
  graph: GraphClient,
  input: { appId: string; appSecret: string; token: string },
): Promise<TokenHealth> {
  const res = await graph.get('debug_token', graphDebugTokenSchema, {
    query: { input_token: input.token, access_token: `${input.appId}|${input.appSecret}` },
  });
  const expires = res.data.expires_at ?? 0;
  return {
    isValid: res.data.is_valid,
    expiresAt: expires > 0 ? new Date(expires * 1000) : null,
    scopes: res.data.scopes ?? [],
  };
}

/** Why a token check found a problem, or null when the token is fine for this channel. */
export function tokenProblem(type: ChannelType, health: TokenHealth): ChannelStatusReason | null {
  if (!health.isValid) return 'token_invalid';
  // A token without scopes listed (some business tokens) is judged by its sends instead.
  if (health.scopes.length > 0 && !health.scopes.includes(REQUIRED_SCOPE[type])) {
    return 'permission_missing';
  }
  return null;
}

/** Why a send that needs attention failed: token, permission or a restricted account. */
export function sendFailureReason(code: number): ChannelStatusReason {
  if (code === 10 || code === 200 || code === 230) return 'permission_missing';
  if (code === 131031 || code === 368) return 'account_restricted';
  return 'token_invalid';
}

/** Disconnect (FR-CH-05): stop WhatsApp webhooks for a WABA. */
export async function unsubscribeApp(
  graph: GraphClient,
  token: string,
  wabaId: string,
): Promise<void> {
  await graph.delete(`${wabaId}/subscribed_apps`, graphSuccessSchema, { token });
}

/** Disconnect (FR-CH-05): stop Messenger and Instagram webhooks for a Page. */
export async function unsubscribePage(
  graph: GraphClient,
  pageToken: string,
  pageId: string,
): Promise<void> {
  await graph.delete(`${pageId}/subscribed_apps`, graphSuccessSchema, { token: pageToken });
}
