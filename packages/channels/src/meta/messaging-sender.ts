import {
  graphAttachmentUploadSchema,
  graphMessagingProfileSchema,
  graphMessagingSendSchema,
  type MessagingChannel,
} from '@setubandh/shared';
import { ChannelSendError, toChannelSendError } from '../whatsapp/errors';
import type { GraphClient } from './graph';
import { messagingErrorMapping } from './messaging-errors';

// Messenger and Instagram sends (M1-25; requirements §10.5). Both go through the Page:
// `POST /{page-id}/messages` with the Page token. Media is uploaded first and sent by attachment
// id, so a send never depends on Meta fetching a signed URL in time (as for WhatsApp).

export type MessagingMediaKind = 'image' | 'video' | 'audio' | 'document';

export interface MessagingMedia {
  kind: MessagingMediaKind;
  bytes: Uint8Array;
  mime: string;
  filename?: string;
  /** Messenger and Instagram have no captions: a caption goes as a text right after the file. */
  caption?: string;
}

export interface MessagingProfile {
  name: string | null;
  /** Instagram only. */
  username: string | null;
}

const ATTACHMENT_TYPE: Record<MessagingMediaKind, string> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  document: 'file',
};

/** Instagram DMs take images, videos and audio, not files. */
export const INSTAGRAM_MEDIA_KINDS: readonly MessagingMediaKind[] = ['image', 'video', 'audio'];

export class MetaMessagingSender {
  private readonly mapping;

  constructor(
    private readonly graph: GraphClient,
    private readonly account: { channel: MessagingChannel; pageId: string; accessToken: string },
  ) {
    this.mapping = messagingErrorMapping(account.channel);
  }

  sendText(to: string, text: string): Promise<{ externalId: string }> {
    return this.send(to, { text });
  }

  async sendMedia(to: string, media: MessagingMedia): Promise<{ externalId: string }> {
    if (this.account.channel === 'instagram' && !INSTAGRAM_MEDIA_KINDS.includes(media.kind)) {
      throw new ChannelSendError({
        code: 0,
        message: 'Instagram does not accept files. Send an image, a video or an audio file.',
        channelState: 'unchanged',
        retry: 'no',
      });
    }
    const type = ATTACHMENT_TYPE[media.kind];
    const form = new FormData();
    form.set('message', JSON.stringify({ attachment: { type, payload: { is_reusable: false } } }));
    if (this.account.channel === 'instagram') form.set('platform', 'instagram');
    form.set(
      'filedata',
      // Copy into a plain ArrayBuffer-backed view (a Buffer may sit on a shared pool).
      new Blob([new Uint8Array(media.bytes)], { type: media.mime }),
      media.filename ?? media.kind,
    );
    let attachmentId: string;
    try {
      const uploaded = await this.graph.post(
        `${this.account.pageId}/message_attachments`,
        graphAttachmentUploadSchema,
        { token: this.account.accessToken, form },
      );
      attachmentId = uploaded.attachment_id;
    } catch (error) {
      throw toChannelSendError(error, this.mapping);
    }
    const sent = await this.send(to, {
      attachment: { type, payload: { attachment_id: attachmentId } },
    });
    if (media.caption) await this.send(to, { text: media.caption });
    return sent;
  }

  /** The customer's name (and Instagram username), for a contact seen for the first time. */
  async profile(customerId: string): Promise<MessagingProfile> {
    const fields =
      this.account.channel === 'instagram' ? 'name,username' : 'name,first_name,last_name';
    const p = await this.graph.get(customerId, graphMessagingProfileSchema, {
      token: this.account.accessToken,
      query: { fields },
    });
    const joined = [p.first_name, p.last_name].filter(Boolean).join(' ');
    return { name: p.name || joined || null, username: p.username ?? null };
  }

  private async send(
    to: string,
    message: Record<string, unknown>,
  ): Promise<{ externalId: string }> {
    try {
      const res = await this.graph.post(
        `${this.account.pageId}/messages`,
        graphMessagingSendSchema,
        {
          token: this.account.accessToken,
          json: { recipient: { id: to }, messaging_type: 'RESPONSE', message },
        },
      );
      return { externalId: res.message_id };
    } catch (error) {
      throw toChannelSendError(error, this.mapping);
    }
  }
}
