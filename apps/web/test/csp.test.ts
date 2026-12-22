import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cspDirectives, cspFor } from '../../../infra/docker/csp/read.mjs';

// M1-33: the Content-Security-Policy the web and admin containers send. The e2e suites run every
// screen under this same policy (vite preview sends it) and fail on any reported violation.
const MEDIA = 'https://media.example.test';

describe.each(['web', 'admin'] as const)('the %s policy', (app) => {
  const policy = cspDirectives(cspFor(app, MEDIA));

  it('allows no inline or eval script, plugins, framing or foreign form posts', () => {
    expect(policy['default-src']).toEqual(["'self'"]);
    expect(policy['script-src']).not.toContain("'unsafe-inline'");
    expect(policy['script-src']).not.toContain("'unsafe-eval'");
    expect(policy['style-src']).not.toContain("'unsafe-inline'");
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['frame-ancestors']).toEqual(["'none'"]);
    expect(policy['base-uri']).toEqual(["'self'"]);
    expect(policy['form-action']).toEqual(["'self'"]);
  });

  it('lets errors reach the Sentry host only when one is set (M1-34)', () => {
    const SENTRY = 'https://o1.ingest.sentry.io';
    expect(cspDirectives(cspFor(app, MEDIA, SENTRY))['connect-src']).toContain(SENTRY);
    expect(cspFor(app, MEDIA)).not.toContain('sentry');
    expect(cspFor(app, MEDIA)).not.toContain('{$SENTRY_ORIGIN}');
    expect(cspFor(app, MEDIA)).not.toMatch(/ {2}| ;/);
  });

  it('is imported by the shared Caddy config and copied by the image', () => {
    const caddyfile = readFileSync(
      new URL('../../../infra/docker/static-app.Caddyfile', import.meta.url),
      'utf8',
    );
    const dockerfile = readFileSync(
      new URL('../../../infra/docker/static-app.Dockerfile', import.meta.url),
      'utf8',
    );
    expect(caddyfile).toContain('import /etc/caddy/csp.caddy');
    expect(dockerfile).toContain('infra/docker/csp/${APP}.caddy');
  });
});

describe('the web policy', () => {
  const policy = cspDirectives(cspFor('web', MEDIA));

  it('lets media, uploads and signed attachment URLs reach the storage host', () => {
    expect(policy['img-src']).toContain(MEDIA);
    expect(policy['media-src']).toContain(MEDIA);
    expect(policy['connect-src']).toContain(MEDIA);
  });

  it("allows Meta's SDK and login frames, and nothing else foreign", () => {
    expect(policy['script-src']).toEqual(["'self'", 'https://connect.facebook.net']);
    expect(policy['frame-src']?.every((s) => s.endsWith('facebook.com'))).toBe(true);
  });

  it('leaves no placeholder behind when the storage host is unset', () => {
    expect(cspFor('web')).not.toContain('{$MEDIA_ORIGIN}');
    expect(cspFor('web')).not.toMatch(/ {2}| ;/);
  });
});

describe('the admin policy', () => {
  it('loads nothing from another origin', () => {
    expect(cspFor('admin', MEDIA)).not.toMatch(/https?:\/\//);
  });
});
