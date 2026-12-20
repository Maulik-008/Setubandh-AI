import { describe, expect, it } from 'vitest';
import {
  canSendFreeform,
  channelHasTemplates,
  messagePreview,
  renderTemplate,
  sendMessageRequestSchema,
  templatePlaceholders,
  templateUnsendableReason,
  windowState,
} from '../src';

const now = new Date('2026-12-21T10:00:00Z');
const at = (msFromNow: number) => new Date(now.getTime() + msFromNow).toISOString();

describe('messaging window (M1-22)', () => {
  it('is open until window_expires_at, for every channel', () => {
    for (const channelType of ['whatsapp', 'messenger', 'instagram'] as const) {
      expect(canSendFreeform({ channelType, windowExpiresAt: at(60_000) }, now)).toBe(true);
      expect(canSendFreeform({ channelType, windowExpiresAt: at(0) }, now)).toBe(false);
      expect(canSendFreeform({ channelType, windowExpiresAt: at(-1) }, now)).toBe(false);
    }
  });

  it('is closed before the customer has written', () => {
    expect(canSendFreeform({ channelType: 'whatsapp', windowExpiresAt: null }, now)).toBe(false);
    expect(windowState({ channelType: 'whatsapp', windowExpiresAt: null }, now)).toEqual({
      open: false,
      expiresAt: null,
      msLeft: null,
    });
  });

  it('reports the time left, negative once closed', () => {
    expect(windowState({ channelType: 'whatsapp', windowExpiresAt: at(90_000) }, now).msLeft).toBe(
      90_000,
    );
    expect(
      windowState({ channelType: 'whatsapp', windowExpiresAt: at(-3_600_000) }, now).msLeft,
    ).toBe(-3_600_000);
  });

  it('offers templates on WhatsApp only', () => {
    expect(channelHasTemplates('whatsapp')).toBe(true);
    expect(channelHasTemplates('messenger')).toBe(false);
    expect(channelHasTemplates('instagram')).toBe(false);
  });
});

const orderUpdate = {
  components: [
    { type: 'BODY', text: 'Hi {{1}}, your order {{2}} is on its way.' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Track order' }] },
  ],
};

describe('templates (M1-22)', () => {
  it('lists header then body variables, positional ones by number', () => {
    const t = {
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}' },
        { type: 'BODY', text: 'Hi {{2}}, then {{1}} again and {{2}}' },
      ],
    };
    expect(templatePlaceholders(t)).toEqual([
      { part: 'header', key: '1' },
      { part: 'body', key: '1' },
      { part: 'body', key: '2' },
    ]);
  });

  it('keeps named variables in the order they appear', () => {
    const t = { components: [{ type: 'BODY', text: 'Hi {{first_name}}, code {{ code }}' }] };
    expect(templatePlaceholders(t).map((p) => p.key)).toEqual(['first_name', 'code']);
  });

  it('renders the text the customer reads, leaving unfilled variables visible', () => {
    expect(renderTemplate(orderUpdate, ['Riya', 'A-104'])).toBe(
      'Hi Riya, your order A-104 is on its way.',
    );
    expect(renderTemplate(orderUpdate, ['Riya'])).toBe('Hi Riya, your order {{2}} is on its way.');
    const full = {
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Order {{1}}' },
        { type: 'BODY', text: 'Thanks {{1}}' },
        { type: 'FOOTER', text: 'Reply STOP to opt out' },
      ],
    };
    expect(renderTemplate(full, ['A-1', 'Riya'])).toBe(
      'Order A-1\n\nThanks Riya\n\nReply STOP to opt out',
    );
  });

  it('refuses templates that need a file, code or link per send', () => {
    expect(templateUnsendableReason(orderUpdate)).toBeNull();
    expect(
      templateUnsendableReason({
        components: [
          { type: 'HEADER', format: 'IMAGE' },
          { type: 'BODY', text: 'Look' },
        ],
      }),
    ).toMatch(/file, code or link/);
    expect(
      templateUnsendableReason({
        components: [
          { type: 'BODY', text: 'Track' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.test/{{1}}' }] },
        ],
      }),
    ).toMatch(/file, code or link/);
    expect(
      templateUnsendableReason({
        components: [
          { type: 'BODY', text: 'Visit' },
          { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.test/shop' }] },
        ],
      }),
    ).toBeNull();
    expect(
      templateUnsendableReason({
        components: [
          { type: 'BODY', text: 'Your code' },
          { type: 'BUTTONS', buttons: [{ type: 'OTP', text: 'Copy' }] },
        ],
      }),
    ).toMatch(/file, code or link/);
  });

  it('previews a sent template by its text', () => {
    expect(
      messagePreview({
        type: 'template',
        name: 'order_update',
        language: 'en',
        text: 'Hi Riya, your order A-104 is on its way.',
        variables: ['Riya', 'A-104'],
      }),
    ).toBe('Hi Riya, your order A-104 is on its way.');
  });
});

describe('send request with a template (M1-22)', () => {
  const id = '0193e9c3-6f6e-7c4b-9a51-2f4d5e6a7b8c';

  it('accepts a template with variables', () => {
    const parsed = sendMessageRequestSchema.safeParse({
      template: { id, variables: [' Riya ', 'A-104'] },
    });
    expect(parsed.success && parsed.data.template).toEqual({ id, variables: ['Riya', 'A-104'] });
  });

  it('refuses a template mixed with text or a file', () => {
    const parsed = sendMessageRequestSchema.safeParse({ text: 'Hi', template: { id } });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['template']);
  });

  it('refuses variables Meta would reject', () => {
    for (const bad of ['', 'two\nlines', 'a\tb', 'too     wide']) {
      expect(
        sendMessageRequestSchema.safeParse({ template: { id, variables: [bad] } }).success,
      ).toBe(false);
    }
  });
});
