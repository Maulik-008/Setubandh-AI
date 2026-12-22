import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Everything the fake Meta remembers. Kept in one JSON file (plus media bytes next to it), so a
// restarted sandbox still knows the numbers the app connected and the conversation so far.

export interface SandboxPhone {
  phoneNumberId: string;
  wabaId: string;
  displayNumber: string;
  verifiedName: string;
  quality: 'GREEN' | 'YELLOW' | 'RED';
  tier: string;
  registered: boolean;
  subscribed: boolean;
}

/** A Facebook Page the sandbox person manages (M1-24), with its Instagram account if linked. */
export interface SandboxPage {
  pageId: string;
  name: string;
  /** The linked Instagram professional account; null stands for a personal or unlinked one. */
  instagram: { accountId: string; username: string } | null;
  /** The webhook fields the app subscribed the Page to; empty until it does. */
  subscribedFields: string[];
}

/** What a sandbox access token stands for; `revoked` after "Revoke token" (M1-26). */
export type SandboxToken = (
  | { kind: 'business'; wabaId: string }
  | { kind: 'user'; longLived: boolean }
  | { kind: 'page'; pageId: string }
) & { revoked?: boolean };

export interface SandboxTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  status: 'APPROVED' | 'PENDING' | 'REJECTED' | 'PAUSED';
  /** Meta's reason for a rejection, as its template list returns it (M1-22). */
  rejectedReason?: string | null;
  components: Record<string, unknown>[];
}

export type SandboxDirection = 'in' | 'out';
export type SandboxStatus = 'sent' | 'delivered' | 'read' | 'failed';

export type SandboxChannel = 'whatsapp' | 'messenger' | 'instagram';

export interface SandboxMessage {
  /** Meta's message id (`wamid.…`, or a Messenger/Instagram mid). */
  id: string;
  /** Absent on messages saved before M1-25, which are all WhatsApp. */
  channel?: SandboxChannel;
  /**
   * The business account the message belongs to: the phone number id on WhatsApp, the Page id on
   * Messenger, the Instagram account id on Instagram (M1-25).
   */
  phoneNumberId: string;
  /** The sandbox customer (their WhatsApp-style digits; Messenger and Instagram scope it per account). */
  customer: string;
  direction: SandboxDirection;
  type: string;
  text: string | null;
  mediaId: string | null;
  /** For outbound messages: the delivery state the sandbox reported back. */
  status: SandboxStatus | null;
  /** The JSON the app sent (outbound) or the message object we delivered (inbound). */
  raw: Record<string, unknown>;
  at: number;
}

export interface SandboxMedia {
  id: string;
  mime: string;
  sha256: string;
  size: number;
  filename: string | null;
}

export interface SandboxCustomer {
  waId: string;
  name: string;
}

export interface SandboxDelivery {
  at: number;
  field: string;
  /** HTTP status from the app's webhook endpoint, or `null` when it could not be reached. */
  status: number | null;
  summary: string;
}

export interface SandboxData {
  phones: SandboxPhone[];
  pages: SandboxPage[];
  /**
   * Authorization codes: Embedded Signup codes name the assets picked in the popup; Facebook
   * Login codes (M1-24) stand for the person, who manages every sandbox Page.
   */
  codes: Record<string, { wabaId: string; phoneNumberId: string } | { facebook: true }>;
  /** Access tokens → what they stand for (older state files hold `{ wabaId }`). */
  tokens: Record<string, SandboxToken | { wabaId: string }>;
  templates: SandboxTemplate[];
  customers: SandboxCustomer[];
  messages: SandboxMessage[];
  media: SandboxMedia[];
  deliveries: SandboxDelivery[];
  /** The next outbound send is refused with this Meta error code (simulate failures). */
  failNextSendCode: number | null;
}

const MAX_DELIVERIES = 50;

export function defaultTemplates(): SandboxTemplate[] {
  return [
    {
      id: metaId(),
      name: 'hello_world',
      language: 'en_US',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Hello! Thanks for reaching out. How can we help?' }],
    },
    {
      id: metaId(),
      name: 'order_update',
      language: 'en',
      category: 'UTILITY',
      status: 'APPROVED',
      components: [
        { type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' },
        { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Track order' }] },
      ],
    },
    {
      id: metaId(),
      name: 'festive_offer',
      language: 'en',
      category: 'MARKETING',
      status: 'PENDING',
      components: [{ type: 'BODY', text: 'Our festive sale starts tomorrow!' }],
    },
  ];
}

/** Two Pages: one with a linked Instagram professional account, one without (M1-24). */
export function defaultPages(): SandboxPage[] {
  return [
    {
      pageId: metaId(),
      name: 'Sandbox Boutique',
      instagram: { accountId: metaId(), username: 'sandbox.boutique' },
      subscribedFields: [],
    },
    { pageId: metaId(), name: 'Sandbox Café', instagram: null, subscribedFields: [] },
  ];
}

export function emptyData(): SandboxData {
  return {
    phones: [],
    pages: defaultPages(),
    codes: {},
    tokens: {},
    templates: defaultTemplates(),
    customers: [
      { waId: '919876543210', name: 'Riya Sharma' },
      { waId: '919812345678', name: 'Arjun Mehta' },
    ],
    messages: [],
    media: [],
    deliveries: [],
    failNextSendCode: null,
  };
}

/** A numeric Meta id (WABA, phone number, template): Meta ids are digits only. */
export function metaId(): string {
  return `${randomInt(1, 10)}${Array.from({ length: 14 }, () => randomInt(0, 10)).join('')}`;
}

export function messageId(): string {
  return `wamid.sandbox${randomBytes(12).toString('hex')}`;
}

export function opaqueToken(prefix: string): string {
  return `${prefix}${randomBytes(24).toString('base64url')}`;
}

export class SandboxState {
  data: SandboxData;

  /**
   * @param dir folder for `state.json` and `media/`; `null` keeps everything in memory (tests).
   */
  constructor(private readonly dir: string | null) {
    this.data = this.load();
  }

  private get file(): string | null {
    return this.dir ? join(this.dir, 'state.json') : null;
  }

  private load(): SandboxData {
    const file = this.file;
    if (!file || !existsSync(file)) return emptyData();
    return { ...emptyData(), ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<SandboxData>) };
  }

  save(): void {
    const file = this.file;
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(this.data, null, 2));
  }

  reset(): void {
    this.data = emptyData();
    this.memoryMedia.clear();
    this.save();
  }

  page(pageId: string): SandboxPage | undefined {
    return this.data.pages.find((p) => p.pageId === pageId);
  }

  /** The Page a Messenger Page id or an Instagram account id belongs to (M1-25). */
  pageOfAsset(channel: 'messenger' | 'instagram', assetId: string): SandboxPage | undefined {
    return this.data.pages.find((p) =>
      channel === 'messenger' ? p.pageId === assetId : p.instagram?.accountId === assetId,
    );
  }

  phone(phoneNumberId: string): SandboxPhone | undefined {
    return this.data.phones.find((p) => p.phoneNumberId === phoneNumberId);
  }

  addPhone(input: { displayNumber: string; verifiedName: string }): SandboxPhone {
    const phone: SandboxPhone = {
      phoneNumberId: metaId(),
      wabaId: metaId(),
      displayNumber: input.displayNumber,
      verifiedName: input.verifiedName,
      quality: 'GREEN',
      tier: 'TIER_1K',
      registered: false,
      subscribed: false,
    };
    this.data.phones.push(phone);
    this.save();
    return phone;
  }

  customer(waId: string, name?: string): SandboxCustomer {
    let customer = this.data.customers.find((c) => c.waId === waId);
    if (!customer) {
      customer = { waId, name: name ?? `Customer ${waId.slice(-4)}` };
      this.data.customers.push(customer);
    } else if (name) {
      customer.name = name;
    }
    return customer;
  }

  addMessage(message: SandboxMessage): SandboxMessage {
    this.data.messages.push(message);
    this.save();
    return message;
  }

  message(id: string): SandboxMessage | undefined {
    return this.data.messages.find((m) => m.id === id);
  }

  recordDelivery(delivery: SandboxDelivery): void {
    this.data.deliveries.unshift(delivery);
    this.data.deliveries.length = Math.min(this.data.deliveries.length, MAX_DELIVERIES);
    this.save();
  }

  // Media bytes live in files (or in memory for tests); state.json keeps their description.
  private readonly memoryMedia = new Map<string, Buffer>();

  addMedia(bytes: Buffer, mime: string, filename: string | null): SandboxMedia {
    const media: SandboxMedia = {
      id: metaId(),
      mime,
      sha256: createHash('sha256').update(bytes).digest('base64'),
      size: bytes.length,
      filename,
    };
    if (this.dir) {
      mkdirSync(join(this.dir, 'media'), { recursive: true });
      writeFileSync(join(this.dir, 'media', media.id), bytes);
    } else {
      this.memoryMedia.set(media.id, bytes);
    }
    this.data.media.push(media);
    this.save();
    return media;
  }

  media(id: string): SandboxMedia | undefined {
    return this.data.media.find((m) => m.id === id);
  }

  mediaBytes(id: string): Buffer | undefined {
    if (!this.media(id)) return undefined;
    if (!this.dir) return this.memoryMedia.get(id);
    const file = join(this.dir, 'media', id);
    return existsSync(file) ? readFileSync(file) : undefined;
  }
}
