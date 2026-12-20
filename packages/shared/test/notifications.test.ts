import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_CHANNELS,
  NOTIFICATION_TYPES,
  defaultNotificationPreference,
  markNotificationsReadSchema,
  notificationEnabled,
  notificationEventsFor,
  parseNotificationOverrides,
  permissionsFor,
  pushPayloadFor,
  pushPayloadSchema,
  pushSubscriptionSchema,
  resolveNotificationPreferences,
  updateNotificationPreferenceSchema,
  vapidKeysUsable,
} from '../src';

const settings = { agentsSeeAllConversations: false };

describe('notification preferences (M1-29, plan §4.5)', () => {
  it('has exactly the cells the plan marks', () => {
    expect(NOTIFICATION_EVENT_CHANNELS).toEqual({
      new_conversation: ['inApp', 'sound', 'push'],
      assigned_message: ['inApp', 'sound', 'push'],
      assigned: ['inApp', 'push'],
      mention: ['inApp', 'push'],
      channel_needs_attention: ['inApp', 'push', 'email'],
    });
  });

  it('turns new conversations on for Owners and Admins and leaves them opt-in for Agents', () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(defaultNotificationPreference(role, 'new_conversation', 'inApp')).toBe(true);
      expect(defaultNotificationPreference(role, 'new_conversation', 'sound')).toBe(true);
      expect(defaultNotificationPreference(role, 'new_conversation', 'push')).toBe(false);
    }
    expect(defaultNotificationPreference('agent', 'new_conversation', 'inApp')).toBe(false);
    expect(defaultNotificationPreference('agent', 'new_conversation', 'sound')).toBe(false);
  });

  it('turns every other marked cell on and every unmarked cell off', () => {
    for (const event of NOTIFICATION_TYPES.filter((e) => e !== 'new_conversation')) {
      for (const channel of NOTIFICATION_CHANNELS) {
        expect(defaultNotificationPreference('agent', event, channel)).toBe(
          NOTIFICATION_EVENT_CHANNELS[event].includes(channel),
        );
      }
    }
  });

  it('turning one channel off leaves the others of that event on', () => {
    const overrides = { assigned: { push: false } };
    expect(notificationEnabled('agent', overrides, 'assigned', 'push')).toBe(false);
    expect(notificationEnabled('agent', overrides, 'assigned', 'inApp')).toBe(true);
    expect(notificationEnabled('agent', overrides, 'mention', 'push')).toBe(true);
  });

  it('never sends on a channel the event does not have, whatever is stored', () => {
    expect(notificationEnabled('owner', { mention: { email: true } }, 'mention', 'email')).toBe(
      false,
    );
  });

  it('plays the sound only with the in-app notification', () => {
    const overrides = { assigned_message: { inApp: false } };
    expect(notificationEnabled('agent', overrides, 'assigned_message', 'sound')).toBe(false);
    expect(notificationEnabled('agent', overrides, 'assigned_message', 'push')).toBe(true);
  });

  it('lets an Agent opt in to new conversations', () => {
    const overrides = { new_conversation: { inApp: true, push: true } };
    expect(notificationEnabled('agent', overrides, 'new_conversation', 'inApp')).toBe(true);
    expect(notificationEnabled('agent', overrides, 'new_conversation', 'sound')).toBe(false);
    expect(notificationEnabled('agent', overrides, 'new_conversation', 'push')).toBe(true);
  });

  it('offers channel problems only to members who manage channels', () => {
    expect(notificationEventsFor(permissionsFor('agent', settings))).toEqual([
      'new_conversation',
      'assigned_message',
      'assigned',
      'mention',
    ]);
    expect(notificationEventsFor(permissionsFor('admin', settings))).toEqual([
      ...NOTIFICATION_TYPES,
    ]);
    expect(notificationEventsFor([])).toEqual(['assigned_message', 'assigned', 'mention']);
  });

  it('resolves the matrix with stored switches over defaults', () => {
    const rows = resolveNotificationPreferences('agent', permissionsFor('agent', settings), {
      mention: { push: false },
    });
    expect(rows.find((r) => r.event === 'mention')).toEqual({
      event: 'mention',
      channels: { inApp: true, push: false },
    });
    expect(rows.find((r) => r.event === 'new_conversation')?.channels).toEqual({
      inApp: false,
      sound: false,
      push: false,
    });
  });

  it('reads an unreadable stored value as no overrides', () => {
    expect(parseNotificationOverrides({ mention: { push: 'yes' } })).toEqual({});
    expect(parseNotificationOverrides(null)).toEqual({});
    expect(parseNotificationOverrides({ mention: { push: false } })).toEqual({
      mention: { push: false },
    });
  });

  it('refuses an update for a channel the event does not have', () => {
    expect(
      updateNotificationPreferenceSchema.safeParse({
        event: 'mention',
        channel: 'email',
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      updateNotificationPreferenceSchema.safeParse({
        event: 'channel_needs_attention',
        channel: 'email',
        enabled: false,
      }).success,
    ).toBe(true);
  });
});

describe('notification centre and push schemas (M1-29)', () => {
  it('marks some or all as read, never both or neither', () => {
    expect(markNotificationsReadSchema.safeParse({ all: true }).success).toBe(true);
    expect(
      markNotificationsReadSchema.safeParse({ ids: ['01890a5d-ac96-774b-bcce-b302099a8057'] })
        .success,
    ).toBe(true);
    expect(markNotificationsReadSchema.safeParse({}).success).toBe(false);
    expect(markNotificationsReadSchema.safeParse({ ids: [] }).success).toBe(false);
  });

  it('accepts a browser subscription and refuses a plain-http endpoint', () => {
    const subscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      expirationTime: null,
      keys: {
        p256dh:
          'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        auth: 'tBHItJI5svbpez7KI4CCXg',
      },
    };
    expect(pushSubscriptionSchema.safeParse(subscription).success).toBe(true);
    expect(
      pushSubscriptionSchema.safeParse({ ...subscription, endpoint: 'http://push.example/abc' })
        .success,
    ).toBe(false);
  });

  it('keeps push links inside the app', () => {
    const payload = {
      title: 'Assigned to you',
      body: 'Priya on WhatsApp',
      tag: 'c-1',
      url: '/w/x',
    };
    expect(pushPayloadSchema.safeParse(payload).success).toBe(true);
    expect(pushPayloadSchema.safeParse({ ...payload, url: 'https://evil.example' }).success).toBe(
      false,
    );
  });
});

describe('push payloads (M1-29)', () => {
  const tenant = '01890a5d-ac96-774b-bcce-b302099a8057';
  const conversationId = '01890a5d-ac96-774b-bcce-b302099a8058';

  it('names the event and the contact, links into the workspace, and carries no message text', () => {
    const payload = pushPayloadFor(tenant, 'mention', {
      conversationId,
      authorName: 'Asha',
      excerpt: 'secret note text',
    });
    expect(payload).toEqual({
      title: 'You were mentioned',
      body: 'Asha mentioned you in a note',
      tag: `conversation-${conversationId}`,
      url: `/inbox/${conversationId}?workspace=${tenant}`,
    });
    expect(JSON.stringify(payload)).not.toContain('secret');
    expect(pushPayloadSchema.safeParse(payload).success).toBe(true);
  });

  it('gives every event a valid payload', () => {
    for (const type of NOTIFICATION_TYPES) {
      const payload = pushPayloadFor(tenant, type, {
        conversationId: type === 'channel_needs_attention' ? undefined : conversationId,
        contactName: 'P'.repeat(300),
        channelType: 'whatsapp',
        channelName: 'Shop',
      });
      expect(pushPayloadSchema.safeParse(payload).success, type).toBe(true);
    }
    expect(pushPayloadFor(tenant, 'channel_needs_attention', { channelName: 'Shop' }).url).toBe(
      `/settings/channels?workspace=${tenant}`,
    );
  });

  it('turns push off for placeholder VAPID keys', () => {
    expect(vapidKeysUsable('local-placeholder', 'local-placeholder')).toBe(false);
    expect(
      vapidKeysUsable(
        'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
        'I8bQXcY6qPqR1Hn0_hfX8T0VgFJh-RsWq3g0Kqk4L7A',
      ),
    ).toBe(true);
  });
});
