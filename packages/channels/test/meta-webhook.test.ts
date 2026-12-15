import { describe, expect, it } from 'vitest';
import {
  constantTimeEquals,
  isValidMetaSignature,
  metaSignature,
  summariseMetaDelivery,
} from '../src/index';

// M1-15: the pure parts of webhook ingress (signature check, routing ids).
const SECRET = 'app-secret-for-tests';

describe('isValidMetaSignature', () => {
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');

  it('accepts the HMAC-SHA256 of the exact bytes', () => {
    expect(isValidMetaSignature(body, metaSignature(body, SECRET), SECRET)).toBe(true);
    // Meta sends lower-case hex; upper case is the same digest.
    expect(isValidMetaSignature(body, metaSignature(body, SECRET).toUpperCase(), SECRET)).toBe(
      true,
    );
  });

  it('rejects a missing, malformed or wrong header', () => {
    expect(isValidMetaSignature(body, undefined, SECRET)).toBe(false);
    expect(isValidMetaSignature(body, '', SECRET)).toBe(false);
    expect(isValidMetaSignature(body, 'sha1=abc', SECRET)).toBe(false);
    expect(isValidMetaSignature(body, metaSignature(body, 'other-secret'), SECRET)).toBe(false);
  });

  it('rejects a valid signature over a changed body (even one byte)', () => {
    const signature = metaSignature(body, SECRET);
    const changed = Buffer.from(body.toString().replace('[]', '[ ]'));
    expect(isValidMetaSignature(changed, signature, SECRET)).toBe(false);
  });
});

describe('constantTimeEquals', () => {
  it('compares strings of any length', () => {
    expect(constantTimeEquals('token', 'token')).toBe(true);
    expect(constantTimeEquals('token', 'token2')).toBe(false);
    expect(constantTimeEquals('', 'x')).toBe(false);
  });
});

describe('summariseMetaDelivery', () => {
  it('collects the WABA id and every phone_number_id of a WhatsApp delivery', () => {
    const payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '102290129340398',
          changes: [
            { field: 'messages', value: { metadata: { phone_number_id: '106540352242922' } } },
            { field: 'messages', value: { metadata: { phone_number_id: '106540352242922' } } },
          ],
        },
        { id: 102290129340399, changes: [{ field: 'account_update', value: {} }] },
      ],
    };
    expect(summariseMetaDelivery(payload)).toEqual({
      object: 'whatsapp_business_account',
      assetIds: {
        wa_business_account: ['102290129340398', '102290129340399'],
        wa_phone_number: ['106540352242922'],
      },
    });
  });

  it('maps Page and Instagram entries to their route types', () => {
    expect(summariseMetaDelivery({ object: 'page', entry: [{ id: '1' }] }).assetIds).toEqual({
      fb_page: ['1'],
    });
    expect(summariseMetaDelivery({ object: 'instagram', entry: [{ id: '2' }] }).assetIds).toEqual({
      ig_account: ['2'],
    });
  });

  it('never throws on payloads that are not Meta-shaped', () => {
    for (const payload of [null, 'text', 42, [], {}, { object: 'page' }, { entry: 'x' }]) {
      expect(summariseMetaDelivery(payload)).toEqual({ object: 'unknown', assetIds: {} });
    }
    expect(summariseMetaDelivery({ object: 'user', entry: [{ id: '9' }] })).toEqual({
      object: 'user',
      assetIds: {},
    });
  });
});
