import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { VALKEY } from '../src/core/valkey';
import { bootAuthApi, type AuthTestApp } from './support/auth-app';

// M1-33 (requirements §5.4): per-user and per-workspace request limits, on real Valkey, with the
// limits lowered through their env values and a fake clock for the one-minute windows.
const PASSWORD = 'correct horse battery staple';
const USER_LIMIT = 3;
const TENANT_LIMIT = 5;

interface Actor {
  email: string;
  token: string;
}

describe('API rate limits per user and per workspace (M1-33)', () => {
  let t: AuthTestApp;
  let owner: Actor;
  let agent: Actor;
  let workspaceId: string;

  const ip = () => `10.33.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const call = (
    method: 'GET' | 'POST',
    url: string,
    actor?: Actor,
    payload?: object,
    ws: string | null = workspaceId,
  ) =>
    t.app.inject({
      method,
      url,
      payload,
      headers: {
        'x-forwarded-for': ip(),
        ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
        ...(ws ? { 'x-workspace-id': ws } : {}),
      },
    });
  const members = (actor: Actor) => call('GET', '/v1/members', actor);

  /** Move the fake clock to one second into the next window, so a test never straddles two. */
  const nextWindow = () => {
    const now = t.clock.now().getTime();
    t.clock.advance(60_000 - (now % 60_000) + 1_000);
  };

  beforeAll(async () => {
    t = await bootAuthApi({
      env: {
        API_USER_REQUESTS_PER_MINUTE: String(USER_LIMIT),
        API_TENANT_REQUESTS_PER_MINUTE: String(TENANT_LIMIT),
      },
    });
    const email = `${randomUUID()}@example.com`;
    await call(
      'POST',
      '/v1/auth/signup',
      undefined,
      { name: 'Owner', email, password: PASSWORD, workspaceName: 'Shop', acceptedTerms: true },
      null,
    );
    const login = await call(
      'POST',
      '/v1/auth/login',
      undefined,
      { email, password: PASSWORD },
      null,
    );
    owner = { email, token: login.json<{ accessToken: string }>().accessToken };
    const list = await call('GET', '/v1/workspaces', owner, undefined, null);
    workspaceId = list.json<{ workspaces: { id: string }[] }>().workspaces[0]!.id;

    const agentEmail = `${randomUUID()}@example.com`;
    const invite = await call('POST', '/v1/invitations', owner, {
      email: agentEmail,
      role: 'agent',
    });
    expect(invite.statusCode).toBe(201);
    const accepted = await call(
      'POST',
      '/v1/auth/accept-invite',
      undefined,
      { token: t.outbox.tokenFor(agentEmail), name: 'Agent', password: PASSWORD },
      null,
    );
    agent = { email: agentEmail, token: accepted.json<{ accessToken: string }>().accessToken };
  });

  afterAll(async () => {
    await t.close();
  });

  beforeEach(() => {
    nextWindow();
  });

  it('answers 429 RATE_LIMITED with Retry-After once a user passes their limit', async () => {
    for (let i = 0; i < USER_LIMIT; i += 1) expect((await members(owner)).statusCode).toBe(200);
    const limited = await members(owner);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    const retryAfter = Number(limited.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it('serves a second member until the workspace limit, then refuses them too', async () => {
    for (let i = 0; i < USER_LIMIT; i += 1) expect((await members(owner)).statusCode).toBe(200);
    expect((await members(owner)).statusCode).toBe(429); // 4 counted against the workspace
    expect((await members(agent)).statusCode).toBe(200); // 5: the workspace limit
    const limited = await members(agent);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });

  it('serves again in the next window', async () => {
    for (let i = 0; i <= USER_LIMIT; i += 1) await members(owner);
    expect((await members(owner)).statusCode).toBe(429);
    nextWindow();
    expect((await members(owner)).statusCode).toBe(200);
  });

  it('counts user routes (no workspace) against the user', async () => {
    for (let i = 0; i < USER_LIMIT; i += 1) {
      expect((await call('GET', '/v1/workspaces', agent, undefined, null)).statusCode).toBe(200);
    }
    expect((await call('GET', '/v1/workspaces', agent, undefined, null)).statusCode).toBe(429);
  });

  it('does not count public routes', async () => {
    for (let i = 0; i < USER_LIMIT * 3; i += 1) {
      expect((await call('GET', '/v1/legal', owner, undefined, null)).statusCode).toBe(200);
    }
    expect((await members(owner)).statusCode).toBe(200);
  });

  // Last: it cuts the connection.
  it('without Valkey signed-in requests pass uncounted, and signing in stays refused', async () => {
    t.app.get<Redis>(VALKEY).disconnect();
    for (let i = 0; i <= USER_LIMIT; i += 1) expect((await members(owner)).statusCode).toBe(200);
    expect((await call('GET', '/v1/workspace/limits', owner)).statusCode).toBe(200);
    const login = await call(
      'POST',
      '/v1/auth/login',
      undefined,
      { email: owner.email, password: PASSWORD },
      null,
    );
    expect(login.statusCode).toBeGreaterThanOrEqual(500);
  });
});
