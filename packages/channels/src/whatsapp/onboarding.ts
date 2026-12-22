import {
  graphPhoneNumberSchema,
  graphSuccessSchema,
  graphTemplatePageSchema,
  graphTokenResponseSchema,
  WA_QUALITY_RATINGS,
  WA_TEMPLATE_STATUSES,
  type WaQualityRating,
  type WaTemplateStatus,
} from '@setubandh/shared';
import type { GraphClient } from '../meta/graph';

// WhatsApp Embedded Signup, server side (M1-16; requirements §10.2). Each step is one Graph call.
// Registration and subscription are safe to repeat, so a retried connect simply runs them again.

/** The steps of a connect, in order; named in errors so the user knows what failed. */
export const CONNECT_STEPS = ['exchange', 'register', 'subscribe', 'details', 'templates'] as const;
export type ConnectStep = (typeof CONNECT_STEPS)[number];

/** Exchange the popup's authorization code for the business integration system user token. */
export async function exchangeCode(
  graph: GraphClient,
  input: { appId: string; appSecret: string; code: string },
): Promise<{ accessToken: string }> {
  const res = await graph.get('oauth/access_token', graphTokenResponseSchema, {
    query: { client_id: input.appId, client_secret: input.appSecret, code: input.code },
  });
  return { accessToken: res.access_token };
}

/** Register the number for Cloud API with a two-step verification PIN we generate and keep. */
export async function registerPhoneNumber(
  graph: GraphClient,
  token: string,
  phoneNumberId: string,
  pin: string,
): Promise<void> {
  await graph.post(`${phoneNumberId}/register`, graphSuccessSchema, {
    token,
    json: { messaging_product: 'whatsapp', pin },
  });
}

/** Subscribe our app to the WABA's webhooks. */
export async function subscribeApp(
  graph: GraphClient,
  token: string,
  wabaId: string,
): Promise<void> {
  await graph.post(`${wabaId}/subscribed_apps`, graphSuccessSchema, { token });
}

export interface PhoneNumberDetails {
  displayNumber: string | null;
  verifiedName: string | null;
  quality: WaQualityRating;
  /** Meta's messaging limit tier, e.g. TIER_1K. */
  tier: string | null;
}

export async function getPhoneNumberDetails(
  graph: GraphClient,
  token: string,
  phoneNumberId: string,
): Promise<PhoneNumberDetails> {
  const res = await graph.get(phoneNumberId, graphPhoneNumberSchema, {
    token,
    query: { fields: 'display_phone_number,verified_name,quality_rating,messaging_limit_tier' },
  });
  return {
    displayNumber: res.display_phone_number ?? null,
    verifiedName: res.verified_name ?? null,
    quality: oneOf(res.quality_rating, WA_QUALITY_RATINGS, 'UNKNOWN'),
    tier: res.messaging_limit_tier ?? null,
  };
}

export interface MessageTemplate {
  externalId: string | null;
  name: string;
  language: string;
  category: string | null;
  status: WaTemplateStatus;
  components: Record<string, unknown>[];
  quality: string | null;
  rejectedReason: string | null;
}

/** Every page of the WABA's message templates (a guard stops a runaway pagination loop). */
export async function listMessageTemplates(
  graph: GraphClient,
  token: string,
  wabaId: string,
  options: { pageSize?: number; maxPages?: number } = {},
): Promise<MessageTemplate[]> {
  const templates: MessageTemplate[] = [];
  let after: string | undefined;
  for (let page = 0; page < (options.maxPages ?? 50); page++) {
    const res = await graph.get(`${wabaId}/message_templates`, graphTemplatePageSchema, {
      token,
      query: {
        fields: 'id,name,language,category,status,components,quality_score,rejected_reason',
        limit: options.pageSize ?? 100,
        after,
      },
    });
    for (const t of res.data) {
      templates.push({
        externalId: t.id ?? null,
        name: t.name,
        language: t.language,
        category: t.category ?? null,
        status: oneOf(t.status, WA_TEMPLATE_STATUSES, 'UNKNOWN'),
        components: t.components ?? [],
        quality: t.quality_score?.score ?? null,
        rejectedReason:
          t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
      });
    }
    after = res.paging?.cursors?.after;
    if (!res.paging?.next || !after) return templates;
  }
  return templates;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T): T {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}
