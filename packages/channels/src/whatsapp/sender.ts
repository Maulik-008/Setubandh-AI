import {
  graphMediaUploadSchema,
  graphSendResponseSchema,
  graphSuccessSchema,
} from '@setubandh/shared';
import type { GraphClient } from '../meta/graph';
import { toChannelSendError } from './errors';

// Sending on WhatsApp Cloud API (M1-17; requirements §10.5). Each method returns the message's
// external id, or throws a ChannelSendError with the mapped error. No database or queue code:
// the worker (M1-18 / M1-21) reads bytes from object storage and calls this.

export type WhatsAppMediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export interface WhatsAppMedia {
  kind: WhatsAppMediaKind;
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  caption?: string;
}

export interface WhatsAppTemplate {
  name: string;
  language: string;
  /** Body variables by position: `{ "1": "Riya" }`. */
  variables?: Record<string, string>;
}

const CAPTIONED: ReadonlySet<WhatsAppMediaKind> = new Set(['image', 'video', 'document']);

export class WhatsAppSender {
  constructor(
    private readonly graph: GraphClient,
    private readonly account: { phoneNumberId: string; accessToken: string },
  ) {}

  sendText(
    to: string,
    text: string,
    options: { replyToExternalId?: string } = {},
  ): Promise<{ externalId: string }> {
    return this.send({
      to,
      type: 'text',
      text: { body: text, preview_url: false },
      ...(options.replyToExternalId ? { context: { message_id: options.replyToExternalId } } : {}),
    });
  }

  /**
   * Upload the bytes to Meta first, then send by media id. This never depends on Meta fetching a
   * signed URL before it expires (developer decision, 2026-12-01).
   */
  async sendMedia(to: string, media: WhatsAppMedia): Promise<{ externalId: string }> {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', media.mime);
    form.set(
      'file',
      // Copy into a plain ArrayBuffer-backed view (a Buffer may sit on a shared pool).
      new Blob([new Uint8Array(media.bytes)], { type: media.mime }),
      media.filename ?? `${media.kind}`,
    );
    let mediaId: string;
    try {
      const uploaded = await this.graph.post(
        `${this.account.phoneNumberId}/media`,
        graphMediaUploadSchema,
        { token: this.account.accessToken, form },
      );
      mediaId = uploaded.id;
    } catch (error) {
      throw toChannelSendError(error);
    }
    const object: Record<string, string> = { id: mediaId };
    if (media.caption && CAPTIONED.has(media.kind)) object.caption = media.caption;
    if (media.kind === 'document' && media.filename) object.filename = media.filename;
    return this.send({ to, type: media.kind, [media.kind]: object });
  }

  sendTemplate(to: string, template: WhatsAppTemplate): Promise<{ externalId: string }> {
    const variables = Object.entries(template.variables ?? {})
      .filter(([key]) => /^\d+$/.test(key))
      .sort(([a], [b]) => Number(a) - Number(b));
    return this.send({
      to,
      type: 'template',
      template: {
        name: template.name,
        language: { code: template.language },
        ...(variables.length > 0
          ? {
              components: [
                {
                  type: 'body',
                  parameters: variables.map(([, value]) => ({ type: 'text', text: value })),
                },
              ],
            }
          : {}),
      },
    });
  }

  /** Blue ticks for a customer's message. */
  async markRead(externalMessageId: string): Promise<void> {
    try {
      await this.graph.post(`${this.account.phoneNumberId}/messages`, graphSuccessSchema, {
        token: this.account.accessToken,
        json: { messaging_product: 'whatsapp', status: 'read', message_id: externalMessageId },
      });
    } catch (error) {
      throw toChannelSendError(error);
    }
  }

  private async send(message: Record<string, unknown>): Promise<{ externalId: string }> {
    try {
      const res = await this.graph.post(
        `${this.account.phoneNumberId}/messages`,
        graphSendResponseSchema,
        {
          token: this.account.accessToken,
          json: { messaging_product: 'whatsapp', recipient_type: 'individual', ...message },
        },
      );
      return { externalId: res.messages[0]!.id };
    } catch (error) {
      throw toChannelSendError(error);
    }
  }
}
