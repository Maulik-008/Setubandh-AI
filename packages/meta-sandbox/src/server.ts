import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { metaSignature } from '@setubandh/channels';
import { samplePdf, samplePng, sampleWav } from './media';
import {
  inboundMessagePayload,
  statusPayload,
  templateStatusPayload,
  type WebhookEnvelope,
} from './payloads';
import {
  messageId,
  metaId,
  opaqueToken,
  SandboxState,
  type SandboxMessage,
  type SandboxPhone,
  type SandboxStatus,
  type SandboxTemplate,
  type SandboxToken,
} from './state';
import { embeddedSignupPage, facebookLoginPage, sdkScript, simulatorPage } from './ui';

export interface SandboxOptions {
  /** Port to listen on; 0 picks a free one (tests). */
  port: number;
  /** Must equal the app's META_APP_SECRET: webhooks are signed with it. */
  appSecret: string;
  /** Must equal the app's META_APP_ID; checked on the code exchange. */
  appId: string;
  /** Where the app receives webhooks (its HOOKS_URL); `/webhooks/meta` is appended. */
  hooksUrl: string;
  /** Folder for state.json and media; `null` keeps everything in memory. */
  stateDir: string | null;
  /** Delays before the sandbox reports `sent` and `delivered` for an outbound message. */
  statusDelaysMs?: { sent: number; delivered: number };
  /** Host to bind; defaults to 127.0.0.1. */
  host?: string;
  /** Base URL browsers and the app use to reach the sandbox; defaults to http://127.0.0.1:<port>. */
  publicUrl?: string;
  /** The app's META_FBL_CONFIG_ID: `FB.login` with it opens the Facebook Login dialog (M1-24). */
  facebookConfigId?: string;
}

export type InboundKind =
  'text' | 'image' | 'voice' | 'document' | 'location' | 'reaction' | 'unsupported';

export interface InboundInput {
  phoneNumberId: string;
  customer: { waId: string; name?: string };
  kind: InboundKind;
  text?: string;
  /** Reaction emoji; empty string removes a reaction. */
  emoji?: string;
  /** The message a reaction or reply points at. */
  targetId?: string;
  /** Use this id instead of a new one (to simulate Meta delivering a message twice). */
  id?: string;
}

export interface MetaSandbox {
  url: string;
  state: SandboxState;
  /** Send a customer message to the app as Meta would. */
  sendInbound(input: InboundInput): Promise<{ message: SandboxMessage; status: number | null }>;
  /** Report `read` for every business message the customer has not read yet. */
  markReadByCustomer(phoneNumberId: string, customer: string): Promise<number>;
  /** Post any webhook body, signed (tests). */
  deliver(body: WebhookEnvelope, summary: string): Promise<number | null>;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}`);
  }
}

function graphError(status: number, code: number, message: string): HttpError {
  return new HttpError(status, {
    error: { message, type: 'OAuthException', code, fbtrace_id: `Sandbox${metaId()}` },
  });
}

/** Messages for the failures the simulator can inject (a subset of Meta's error codes). */
const FAILURE_TITLES: Record<number, string> = {
  131047: 'Re-engagement message: more than 24 hours have passed since the customer last replied.',
  131026: 'Message undeliverable.',
  131048: 'Spam rate limit hit.',
  131056: 'Pair rate limit hit.',
  190: 'Error validating access token: the session has been invalidated.',
};

/** A request field as text: strings and numbers only, anything else is the fallback. */
function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = JSON_HEADERS,
): void {
  if (res.headersSent) return;
  res.writeHead(status, headers);
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export async function startMetaSandbox(options: SandboxOptions): Promise<MetaSandbox> {
  const state = new SandboxState(options.stateDir);
  const delays = options.statusDelaysMs ?? { sent: 400, delivered: 1200 };
  const timers = new Set<NodeJS.Timeout>();
  let publicUrl = '';

  const later = (ms: number, fn: () => Promise<unknown>) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      void fn().catch(() => undefined);
    }, ms);
    timers.add(timer);
  };

  async function deliver(body: WebhookEnvelope, summary: string): Promise<number | null> {
    const raw = JSON.stringify(body);
    let status: number | null;
    try {
      const res = await fetch(`${options.hooksUrl.replace(/\/+$/, '')}/webhooks/meta`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': metaSignature(raw, options.appSecret),
        },
        body: raw,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
    } catch {
      status = null;
    }
    state.recordDelivery({
      at: Date.now(),
      field: body.entry[0]?.changes[0]?.field ?? 'unknown',
      status,
      summary,
    });
    return status;
  }

  async function reportStatus(message: SandboxMessage, status: SandboxStatus): Promise<void> {
    const phone = state.phone(message.phoneNumberId);
    if (!phone) return;
    message.status = status;
    state.save();
    await deliver(
      statusPayload({
        phone,
        messageId: message.id,
        recipient: message.customer,
        status,
        at: Date.now(),
      }),
      `${status}: ${message.id}`,
    );
  }

  function inboundMessage(input: InboundInput): {
    type: string;
    text: string | null;
    mediaId: string | null;
    body: Record<string, unknown>;
  } {
    const text = input.text?.trim() || null;
    switch (input.kind) {
      case 'text':
        return {
          type: 'text',
          text: text ?? 'Hello!',
          mediaId: null,
          body: { type: 'text', text: { body: text ?? 'Hello!' } },
        };
      case 'image': {
        const media = state.addMedia(samplePng(state.data.media.length), 'image/png', null);
        return {
          type: 'image',
          text,
          mediaId: media.id,
          body: {
            type: 'image',
            image: {
              id: media.id,
              mime_type: media.mime,
              sha256: media.sha256,
              ...(text ? { caption: text } : {}),
            },
          },
        };
      }
      case 'voice': {
        const media = state.addMedia(sampleWav(), 'audio/wav', null);
        return {
          type: 'audio',
          text: null,
          mediaId: media.id,
          body: {
            type: 'audio',
            audio: { id: media.id, mime_type: media.mime, sha256: media.sha256, voice: true },
          },
        };
      }
      case 'document': {
        const filename = 'invoice.pdf';
        const media = state.addMedia(
          samplePdf(text ?? 'Sandbox invoice'),
          'application/pdf',
          filename,
        );
        return {
          type: 'document',
          text,
          mediaId: media.id,
          body: {
            type: 'document',
            document: {
              id: media.id,
              mime_type: media.mime,
              sha256: media.sha256,
              filename,
              ...(text ? { caption: text } : {}),
            },
          },
        };
      }
      case 'location':
        return {
          type: 'location',
          text: text ?? 'Bandra West, Mumbai',
          mediaId: null,
          body: {
            type: 'location',
            location: {
              latitude: 19.0596,
              longitude: 72.8295,
              name: text ?? 'Bandra West',
              address: 'Mumbai, Maharashtra',
            },
          },
        };
      case 'reaction': {
        if (!input.targetId) throw new HttpError(422, { error: 'A reaction needs targetId.' });
        const emoji = input.emoji ?? '👍';
        return {
          type: 'reaction',
          text: emoji || null,
          mediaId: null,
          body: { type: 'reaction', reaction: { message_id: input.targetId, emoji } },
        };
      }
      case 'unsupported':
        return {
          type: 'unsupported',
          text: null,
          mediaId: null,
          body: {
            type: 'unsupported',
            errors: [
              { code: 131051, title: 'Message type unknown', message: 'Message type unknown' },
            ],
          },
        };
    }
  }

  async function sendInbound(
    input: InboundInput,
  ): Promise<{ message: SandboxMessage; status: number | null }> {
    const phone = state.phone(input.phoneNumberId);
    if (!phone) throw new HttpError(404, { error: 'Unknown phone number id.' });
    if (!/^\d{6,15}$/.test(input.customer.waId)) {
      throw new HttpError(422, { error: 'The customer number must be 6 to 15 digits.' });
    }
    const customer = state.customer(input.customer.waId, input.customer.name);
    const built = inboundMessage(input);
    const id = input.id ?? messageId();
    const at = Date.now();
    const existing = state.message(id);
    const message =
      existing ??
      state.addMessage({
        id,
        phoneNumberId: phone.phoneNumberId,
        customer: customer.waId,
        direction: 'in',
        type: built.type,
        text: built.text,
        mediaId: built.mediaId,
        status: null,
        raw: built.body,
        at,
      });
    const replyToId = input.kind !== 'reaction' ? (input.targetId ?? null) : null;
    const status = await deliver(
      inboundMessagePayload({ phone, customer, id, at, message: built.body, replyToId }),
      `${built.type} from ${customer.name}`,
    );
    return { message, status };
  }

  async function markReadByCustomer(phoneNumberId: string, customer: string): Promise<number> {
    const unread = state.data.messages.filter(
      (m) =>
        m.direction === 'out' &&
        m.phoneNumberId === phoneNumberId &&
        m.customer === customer &&
        (m.status === 'sent' || m.status === 'delivered'),
    );
    for (const message of unread) await reportStatus(message, 'read');
    return unread.length;
  }

  // --- Graph API --------------------------------------------------------------------------

  function tokenOf(req: IncomingMessage, query: URLSearchParams): SandboxToken {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ')
      ? header.slice(7)
      : (query.get('access_token') ?? '');
    const known = state.data.tokens[token];
    if (!known)
      throw graphError(401, 190, 'Invalid OAuth access token - Cannot parse access token');
    // State files from before M1-24 hold `{ wabaId }` for business tokens.
    return 'kind' in known ? known : { kind: 'business', wabaId: known.wabaId };
  }

  /** WhatsApp endpoints need the business token of a WABA. */
  function businessToken(req: IncomingMessage, query: URLSearchParams): { wabaId: string } {
    const token = tokenOf(req, query);
    if (token.kind !== 'business') {
      throw graphError(403, 200, 'This token cannot access WhatsApp Business Accounts.');
    }
    return token;
  }

  function ownedPhone(wabaId: string, phoneNumberId: string): SandboxPhone {
    const phone = state.phone(phoneNumberId);
    if (!phone || phone.wabaId !== wabaId) {
      throw graphError(
        400,
        100,
        `Unsupported request - object with ID '${phoneNumberId}' does not exist`,
      );
    }
    return phone;
  }

  async function graph(
    req: IncomingMessage,
    path: string,
    query: URLSearchParams,
    raw: Buffer,
  ): Promise<unknown> {
    const method = req.method ?? 'GET';
    const parts = path.split('/').filter(Boolean);
    const json = (): Record<string, unknown> => {
      try {
        return raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {};
      } catch {
        throw graphError(400, 100, 'Invalid JSON body');
      }
    };

    if (method === 'GET' && path === 'oauth/access_token') {
      if (
        query.get('client_id') !== options.appId ||
        query.get('client_secret') !== options.appSecret
      ) {
        throw graphError(400, 1, 'Error validating client secret.');
      }
      if (query.get('grant_type') === 'fb_exchange_token') {
        const short = state.data.tokens[query.get('fb_exchange_token') ?? ''];
        if (!short || !('kind' in short) || short.kind !== 'user') {
          throw graphError(400, 190, 'Invalid OAuth access token - Cannot parse access token');
        }
        const token = opaqueToken('SANDBOXUSERLONG');
        state.data.tokens[token] = { kind: 'user', longLived: true };
        state.save();
        return { access_token: token, token_type: 'bearer', expires_in: 5_184_000 };
      }
      const code = query.get('code') ?? '';
      const assets = state.data.codes[code];
      if (!assets) throw graphError(400, 100, 'Invalid verification code format.');
      delete state.data.codes[code];
      const token = opaqueToken('facebook' in assets ? 'SANDBOXUSER' : 'SANDBOXTOKEN');
      state.data.tokens[token] =
        'facebook' in assets
          ? { kind: 'user', longLived: false }
          : { kind: 'business', wabaId: assets.wabaId };
      state.save();
      return { access_token: token, token_type: 'bearer' };
    }

    const [id, edge] = parts;
    const caller = tokenOf(req, query);

    // Facebook Pages (M1-24): the person's Pages with Page tokens, and Page subscriptions.
    if (method === 'GET' && path === 'me/accounts') {
      if (caller.kind !== 'user') throw graphError(400, 100, 'A user access token is required.');
      const data = state.data.pages.map((page) => {
        const token = opaqueToken('SANDBOXPAGE');
        state.data.tokens[token] = { kind: 'page', pageId: page.pageId };
        return {
          id: page.pageId,
          name: page.name,
          access_token: token,
          ...(page.instagram
            ? {
                instagram_business_account: {
                  id: page.instagram.accountId,
                  username: page.instagram.username,
                },
              }
            : {}),
        };
      });
      state.save();
      return { data, paging: { cursors: { before: 'start', after: 'end' } } };
    }
    if (caller.kind === 'page' && method === 'POST' && edge === 'subscribed_apps') {
      const page = id === caller.pageId ? state.page(id) : undefined;
      if (!page) throw graphError(403, 200, 'This Page token cannot manage that Page.');
      page.subscribedFields = (query.get('subscribed_fields') ?? '').split(',').filter(Boolean);
      state.save();
      return { success: true };
    }

    const { wabaId } = businessToken(req, query);

    if (method === 'POST' && edge === 'register' && id) {
      const phone = ownedPhone(wabaId, id);
      const pin = json().pin;
      if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) {
        throw graphError(400, 100, 'The parameter pin is required and must be 6 digits.');
      }
      phone.registered = true;
      state.save();
      return { success: true };
    }

    if (method === 'POST' && edge === 'subscribed_apps' && id === wabaId) {
      for (const phone of state.data.phones.filter((p) => p.wabaId === wabaId))
        phone.subscribed = true;
      state.save();
      return { success: true };
    }

    if (method === 'GET' && edge === 'message_templates' && id === wabaId) {
      return {
        data: state.data.templates.map(({ rejectedReason, ...t }) => ({
          ...t,
          rejected_reason: rejectedReason ?? 'NONE',
          quality_score: { score: 'UNKNOWN' },
        })),
        paging: { cursors: { before: 'start', after: 'end' } },
      };
    }

    if (method === 'POST' && edge === 'media' && id) {
      ownedPhone(wabaId, id);
      const form = await new Request('http://sandbox/upload', {
        method: 'POST',
        headers: { 'content-type': String(req.headers['content-type'] ?? '') },
        body: new Uint8Array(raw),
      })
        .formData()
        .catch(() => {
          throw graphError(400, 100, 'Expected a multipart upload');
        });
      const file = form.get('file');
      if (!(file instanceof Blob)) throw graphError(400, 100, 'The parameter file is required.');
      const media = state.addMedia(
        Buffer.from(await file.arrayBuffer()),
        str(form.get('type'), file.type || 'application/octet-stream'),
        file instanceof File ? file.name : null,
      );
      return { id: media.id };
    }

    if (method === 'POST' && edge === 'messages' && id) {
      const phone = ownedPhone(wabaId, id);
      const body = json();
      if (body.status === 'read') {
        const target = state.message(str(body.message_id));
        if (target) {
          target.status = 'read';
          state.save();
        }
        return { success: true };
      }
      const to = str(body.to).replace(/\D/g, '');
      if (!to) throw graphError(400, 100, 'The parameter to is required.');
      if (state.data.failNextSendCode !== null) {
        const code = state.data.failNextSendCode;
        state.data.failNextSendCode = null;
        state.save();
        throw graphError(code === 190 ? 401 : 400, code, FAILURE_TITLES[code] ?? 'Sandbox failure');
      }
      const type = str(body.type, 'text');
      const part = (body[type] ?? {}) as Record<string, unknown>;
      const text =
        type === 'text'
          ? str(part.body)
          : type === 'template'
            ? `Template: ${str(part.name)}`
            : typeof part.caption === 'string'
              ? part.caption
              : null;
      state.customer(to);
      const message = state.addMessage({
        id: messageId(),
        phoneNumberId: phone.phoneNumberId,
        customer: to,
        direction: 'out',
        type,
        text,
        mediaId: typeof part.id === 'string' ? part.id : null,
        status: null,
        raw: body,
        at: Date.now(),
      });
      later(delays.sent, () => reportStatus(message, 'sent'));
      later(delays.delivered, () => reportStatus(message, 'delivered'));
      return {
        messaging_product: 'whatsapp',
        contacts: [{ input: to, wa_id: to }],
        messages: [{ id: message.id }],
      };
    }

    if (method === 'GET' && id && !edge) {
      const phone = state.phone(id);
      if (phone && phone.wabaId === wabaId) {
        return {
          id: phone.phoneNumberId,
          display_phone_number: phone.displayNumber,
          verified_name: phone.verifiedName,
          quality_rating: phone.quality,
          messaging_limit_tier: phone.tier,
        };
      }
      const media = state.media(id);
      if (media) {
        return {
          messaging_product: 'whatsapp',
          url: `${publicUrl}/graph-media/${media.id}`,
          mime_type: media.mime,
          sha256: media.sha256,
          file_size: media.size,
          id: media.id,
        };
      }
    }

    throw graphError(
      400,
      100,
      `Unsupported request - method type: ${method.toLowerCase()} ${path}`,
    );
  }

  // --- Simulator API -----------------------------------------------------------------------

  async function simulator(req: IncomingMessage, path: string, raw: Buffer): Promise<unknown> {
    const method = req.method ?? 'GET';
    const body = (): Record<string, unknown> => {
      try {
        return raw.length ? (JSON.parse(raw.toString('utf8')) as Record<string, unknown>) : {};
      } catch {
        throw new HttpError(400, { error: 'Invalid JSON' });
      }
    };
    if (method === 'GET' && path === 'state') {
      return { ...state.data, codes: undefined, tokens: undefined };
    }
    if (method === 'POST' && path === 'inbound') {
      const input = body() as unknown as InboundInput;
      if (!input.customer || typeof input.customer.waId !== 'string') {
        throw new HttpError(422, { error: 'customer.waId is required.' });
      }
      return sendInbound(input);
    }
    if (method === 'POST' && path === 'read') {
      const input = body();
      const count = await markReadByCustomer(String(input.phoneNumberId), String(input.customer));
      return { read: count };
    }
    if (method === 'POST' && path === 'fail-next') {
      const code = body().code;
      state.data.failNextSendCode = typeof code === 'number' && FAILURE_TITLES[code] ? code : null;
      state.save();
      return { failNextSendCode: state.data.failNextSendCode };
    }
    if (method === 'POST' && path === 'template-status') {
      // M1-22: approve, reject or pause a template; every connected WABA hears about it.
      const input = body();
      const template = state.data.templates.find((t) => t.name === String(input.name));
      const event = String(input.status);
      if (!template || !['APPROVED', 'REJECTED', 'PAUSED'].includes(event)) {
        throw new HttpError(422, {
          error: 'name (a sandbox template) and status (APPROVED, REJECTED, PAUSED) are required.',
        });
      }
      const reason = event === 'REJECTED' ? 'INVALID_FORMAT' : null;
      template.status = event as SandboxTemplate['status'];
      template.rejectedReason = reason;
      state.save();
      const statuses: (number | null)[] = [];
      for (const wabaId of new Set(state.data.phones.map((p) => p.wabaId))) {
        statuses.push(
          await deliver(
            templateStatusPayload({
              wabaId,
              templateId: template.id,
              name: template.name,
              language: template.language,
              event,
              reason,
            }),
            `template ${template.name} ${event}`,
          ),
        );
      }
      return { template: template.name, status: event, deliveries: statuses };
    }
    if (method === 'POST' && path === 'quality') {
      const input = body();
      const phone = state.phone(String(input.phoneNumberId));
      const quality = String(input.quality);
      if (!phone || !['GREEN', 'YELLOW', 'RED'].includes(quality)) {
        throw new HttpError(422, {
          error: 'phoneNumberId and quality (GREEN, YELLOW, RED) are required.',
        });
      }
      phone.quality = quality as SandboxPhone['quality'];
      state.save();
      const status = await deliver(
        {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: phone.wabaId,
              changes: [
                {
                  field: 'phone_number_quality_update',
                  value: {
                    display_phone_number: phone.displayNumber.replace(/\D/g, ''),
                    event: quality === 'GREEN' ? 'UPGRADE' : 'DOWNGRADE',
                    current_limit: phone.tier,
                  },
                },
              ],
            },
          ],
        },
        `quality ${quality}`,
      );
      return { status };
    }
    if (method === 'POST' && path === 'customers') {
      const input = body();
      const waId = str(input.waId).replace(/\D/g, '');
      if (!/^\d{6,15}$/.test(waId)) {
        throw new HttpError(422, { error: 'The customer number must be 6 to 15 digits.' });
      }
      const customer = state.customer(
        waId,
        typeof input.name === 'string' && input.name ? input.name : undefined,
      );
      state.save();
      return customer;
    }
    if (method === 'POST' && path === 'reset') {
      state.reset();
      return { ok: true };
    }
    throw new HttpError(404, { error: 'Not found' });
  }

  // --- HTTP --------------------------------------------------------------------------------

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://sandbox');
      const path = url.pathname;
      try {
        const raw = await readBody(req);
        const graphMatch = /^\/v\d+\.\d+\/(.+)$/.exec(path);
        if (graphMatch) {
          send(res, 200, await graph(req, graphMatch[1]!, url.searchParams, raw));
          return;
        }
        if (path.startsWith('/api/')) {
          send(res, 200, await simulator(req, path.slice('/api/'.length), raw));
          return;
        }
        const mediaMatch = /^\/(graph-media|media)\/(\d+)$/.exec(path);
        if (req.method === 'GET' && mediaMatch) {
          // Like Meta's media URLs, the Graph copy needs the access token; the simulator's does not.
          if (mediaMatch[1] === 'graph-media') tokenOf(req, url.searchParams);
          const media = state.media(mediaMatch[2]!);
          const bytes = media && state.mediaBytes(media.id);
          if (!media || !bytes) throw new HttpError(404, { error: 'Unknown media' });
          send(res, 200, bytes, { 'content-type': media.mime });
          return;
        }
        if (req.method === 'POST' && path === '/dialog/facebook-login') {
          // The person manages every sandbox Page; the app lists them with the token.
          const code = opaqueToken('SANDBOXCODE');
          state.data.codes[code] = { facebook: true };
          state.save();
          send(res, 200, { code });
          return;
        }
        if (req.method === 'POST' && path === '/dialog/embedded-signup') {
          const input = JSON.parse(raw.toString('utf8') || '{}') as Record<string, unknown>;
          const name = str(input.businessName).trim() || 'Sandbox Boutique';
          const display = str(input.displayNumber).trim() || '+91 90000 00000';
          const phone = state.addPhone({ displayNumber: display, verifiedName: name });
          const code = opaqueToken('SANDBOXCODE');
          state.data.codes[code] = { wabaId: phone.wabaId, phoneNumberId: phone.phoneNumberId };
          state.save();
          send(res, 200, { code, wabaId: phone.wabaId, phoneNumberId: phone.phoneNumberId });
          return;
        }
        if (req.method === 'GET') {
          const html = { 'content-type': 'text/html; charset=utf-8' };
          if (path === '/health') return send(res, 200, { ok: true });
          if (path === '/sdk.js') {
            return send(res, 200, sdkScript(publicUrl, options.facebookConfigId ?? ''), {
              'content-type': 'text/javascript; charset=utf-8',
              // The app loads the SDK with crossorigin="anonymous", as Meta's CDN allows.
              'access-control-allow-origin': '*',
            });
          }
          if (path === '/dialog/embedded-signup') {
            return send(res, 200, embeddedSignupPage(), html);
          }
          if (path === '/dialog/facebook-login') {
            return send(res, 200, facebookLoginPage(state.data.pages), html);
          }
          if (path === '/') return send(res, 200, simulatorPage(), html);
        }
        throw new HttpError(404, { error: 'Not found' });
      } catch (error) {
        if (error instanceof HttpError) send(res, error.status, error.body);
        else send(res, 500, { error: 'Sandbox error' });
      }
    })();
  });

  await new Promise<void>((resolve) =>
    server.listen(options.port, options.host ?? '127.0.0.1', resolve),
  );
  const { port } = server.address() as AddressInfo;
  publicUrl = (options.publicUrl ?? `http://127.0.0.1:${port}`).replace(/\/+$/, '');

  return {
    url: publicUrl,
    state,
    sendInbound,
    markReadByCustomer,
    deliver,
    close: () =>
      new Promise<void>((resolve) => {
        for (const timer of timers) clearTimeout(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
