import {
  metaWebhookEnvelopeSchema,
  type ChannelRouteType,
  type MetaAssetIds,
} from '@setubandh/shared';

/** What the ingress learns from a delivery before routing it (M1-15). */
export interface MetaDeliverySummary {
  /** `whatsapp_business_account`, `page`, `instagram`, or `unknown` when the shape is not Meta's. */
  object: string;
  assetIds: MetaAssetIds;
}

/** Meta `object` → the route type its `entry[].id` belongs to. */
const ENTRY_ID_TYPE: Record<string, ChannelRouteType> = {
  whatsapp_business_account: 'wa_business_account',
  page: 'fb_page',
  instagram: 'ig_account',
};

/**
 * Collect the asset ids that route a delivery to a workspace: the WABA id and every
 * `phone_number_id` for WhatsApp, the Page or Instagram account id for Messenger and Instagram.
 * Never throws: a payload that is not shaped like Meta's yields no ids (it is stored unrouted).
 */
export function summariseMetaDelivery(payload: unknown): MetaDeliverySummary {
  const parsed = metaWebhookEnvelopeSchema.safeParse(payload);
  if (!parsed.success) return { object: 'unknown', assetIds: {} };
  const { object, entry } = parsed.data;
  const found = new Map<ChannelRouteType, Set<string>>();
  const add = (type: ChannelRouteType, id: string | undefined) => {
    if (!id) return;
    const ids = found.get(type) ?? new Set<string>();
    ids.add(id);
    found.set(type, ids);
  };
  const entryType = ENTRY_ID_TYPE[object];
  for (const item of entry) {
    if (entryType) add(entryType, item.id);
    if (object === 'whatsapp_business_account') {
      for (const change of item.changes ?? []) {
        add('wa_phone_number', change.value?.metadata?.phone_number_id);
      }
    }
  }
  const assetIds: MetaAssetIds = {};
  for (const [type, ids] of found) assetIds[type] = [...ids].sort();
  return { object, assetIds };
}
