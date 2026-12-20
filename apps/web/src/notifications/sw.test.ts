import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// M1-29: the service worker shows what the push says and opens only same-origin paths.
const source = readFileSync(resolve(import.meta.dirname, '../../public/sw.js'), 'utf8');

type Listener = (event: Record<string, unknown>) => void;

function load(
  windows: {
    url: string;
    focus: () => Promise<void>;
    navigate: (u: string) => Promise<void>;
  }[] = [],
) {
  const listeners = new Map<string, Listener>();
  const self = {
    location: { origin: 'https://app.test' },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
    registration: { showNotification: vi.fn(() => Promise.resolve()) },
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn(() => Promise.resolve(windows)),
      openWindow: vi.fn(() => Promise.resolve()),
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped file as-is
  const run = new Function('self', source) as (scope: typeof self) => void;
  run(self);
  const fire = async (type: string, event: Record<string, unknown>) => {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  return { self, fire };
}

const pushEvent = (data: unknown) => ({
  data: {
    json: () => {
      if (data instanceof Error) throw data;
      return data;
    },
  },
});

describe('service worker (M1-29)', () => {
  it('shows the push title, body and tag, and keeps the path to open', async () => {
    const { self, fire } = load();
    await fire(
      'push',
      pushEvent({
        title: 'Assigned to you',
        body: 'Owner assigned you Priya',
        tag: 'conversation-1',
        url: '/inbox/1?workspace=w',
      }),
    );
    expect(self.registration.showNotification).toHaveBeenCalledWith('Assigned to you', {
      body: 'Owner assigned you Priya',
      tag: 'conversation-1',
      data: { url: '/inbox/1?workspace=w' },
    });
  });

  it('falls back safely for an unreadable push and refuses links to other sites', async () => {
    const { self, fire } = load();
    await fire('push', pushEvent(new Error('not json')));
    expect(self.registration.showNotification).toHaveBeenLastCalledWith('Setubandh AI', {
      body: '',
      tag: 'setubandh',
      data: { url: '/' },
    });
    await fire('push', pushEvent({ title: 'x', url: 'https://evil.example/' }));
    await fire('push', pushEvent({ title: 'x', url: '//evil.example/' }));
    for (const call of self.registration.showNotification.mock.calls.slice(1)) {
      expect((call as unknown as [string, { data: { url: string } }])[1].data.url).toBe('/');
    }
  });

  it('a click focuses an open app tab and moves it to the conversation, else opens one', async () => {
    const tab = {
      url: 'https://app.test/inbox',
      focus: vi.fn(() => Promise.resolve()),
      navigate: vi.fn(() => Promise.resolve()),
    };
    const withTab = load([tab]);
    const close = vi.fn();
    await withTab.fire('notificationclick', {
      notification: { close, data: { url: '/inbox/1?workspace=w' } },
    });
    expect(close).toHaveBeenCalled();
    expect(tab.focus).toHaveBeenCalled();
    expect(tab.navigate).toHaveBeenCalledWith('https://app.test/inbox/1?workspace=w');

    const none = load([]);
    await none.fire('notificationclick', {
      notification: { close: vi.fn(), data: { url: '/settings/channels?workspace=w' } },
    });
    expect(none.self.clients.openWindow).toHaveBeenCalledWith(
      'https://app.test/settings/channels?workspace=w',
    );
  });
});
