import type { SandboxPhone, SandboxStatus } from './state';

// WhatsApp Cloud API webhook bodies, shaped like Meta's documented examples (the same shape as
// packages/testing/fixtures/meta/whatsapp). The sandbox signs and posts them to the app.

export interface WebhookEnvelope {
  object: 'whatsapp_business_account';
  entry: { id: string; changes: { field: string; value: Record<string, unknown> }[] }[];
}

const seconds = (at: number) => String(Math.floor(at / 1000));

function envelope(phone: SandboxPhone, value: Record<string, unknown>): WebhookEnvelope {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: phone.wabaId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: phone.displayNumber.replace(/\D/g, ''),
                phone_number_id: phone.phoneNumberId,
              },
              ...value,
            },
          },
        ],
      },
    ],
  };
}

/** One inbound customer message. `message` is the type-specific part (`{ type, text }` etc.). */
export function inboundMessagePayload(input: {
  phone: SandboxPhone;
  customer: { waId: string; name: string };
  id: string;
  at: number;
  message: Record<string, unknown>;
  replyToId?: string | null;
}): WebhookEnvelope {
  return envelope(input.phone, {
    contacts: [{ profile: { name: input.customer.name }, wa_id: input.customer.waId }],
    messages: [
      {
        from: input.customer.waId,
        id: input.id,
        timestamp: seconds(input.at),
        ...(input.replyToId
          ? { context: { from: input.phone.displayNumber, id: input.replyToId } }
          : {}),
        ...input.message,
      },
    ],
  });
}

/** A delivery status for a message the business sent. */
export function statusPayload(input: {
  phone: SandboxPhone;
  messageId: string;
  recipient: string;
  status: SandboxStatus;
  at: number;
  error?: { code: number; title: string } | null;
}): WebhookEnvelope {
  const status: Record<string, unknown> = {
    id: input.messageId,
    status: input.status,
    timestamp: seconds(input.at),
    recipient_id: input.recipient,
  };
  if (input.status === 'sent' || input.status === 'delivered') {
    status.conversation = { id: `sandbox-conv-${input.recipient}`, origin: { type: 'service' } };
    status.pricing = { billable: false, pricing_model: 'PMP', category: 'service' };
  }
  if (input.error) {
    status.errors = [
      { code: input.error.code, title: input.error.title, message: input.error.title },
    ];
  }
  return envelope(input.phone, { statuses: [status] });
}
