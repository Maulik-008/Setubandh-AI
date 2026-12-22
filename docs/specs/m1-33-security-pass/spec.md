# M1-33 Security pass

Status: done (CI image scan of the Alpine fixes, the real Meta SDK under the CSP and the pen test are pending)

References:
- plan §9 ticket M1-33, §11 Definition of Done, §12 launch checklist
- requirements §14.3 (security: ASVS L2, headers, CSP, rate limiting, dependencies, logging), §5.4 (API rate limits: 300 requests per minute per user, 3,000 per tenant), §15.2 (edge Caddy, TLS, HSTS), P10-02
- ADR 0011 (R2 via the S3 API: media and uploads use signed URLs on the storage host)

## Scope

In:
- **Security headers and CSP on both browser apps** (web and admin, served by Caddy):
  - A strict Content-Security-Policy per app. Web allows Meta's SDK domain for Embedded Signup and Facebook Login. Admin allows nothing from Meta.
  - `X-Frame-Options: DENY` and `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`, `X-Content-Type-Options`, `Cross-Origin-Opener-Policy`.
  - HSTS on every response (browsers ignore it over plain HTTP, so it is safe behind the edge too).
- **Security headers on the API**: `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a `default-src 'none'; frame-ancestors 'none'` CSP on API responses (the non-production API docs page is left out), and HSTS in production.
- **CORS allowlist**: confirm it is exactly the web and admin origins, with a test.
- **Rate limits**: per IP on auth (exists, M1-09), and now per user (300 per minute) and per tenant (3,000 per minute) on every authenticated API route, answering 429 `RATE_LIMITED` with `Retry-After`.
- **CI**: `pnpm audit` (high and critical fail the build), Trivy scans of the four images (high and critical with a fix fail the build), and Semgrep with repository rules for injection and secrets.
- **ASVS L2 checklist review**: a document listing each ASVS 4.0.3 chapter with how the app meets it, the evidence, and any gap with its owner ticket.
- **Findings**: run all three scanners here and fix every high or critical finding.

Out:
- Per-channel outbound rate limiting (requirements §14.3 lists it; plan M1-33 does not). The worker already backs off on Meta's rate-limit errors. Noted as an open item.
- Admin IP allowlist (optional in requirements §14.3; it belongs to the deployment, M1-34).
- External pen test (P1 before public launch, M1-36).

## Design

### Browser app headers (`infra/docker/static-app.Caddyfile` and `infra/docker/csp/{web,admin}.caddy`)
- The shared Caddyfile imports `/etc/caddy/csp.caddy`. The image copies the app's own snippet there (`--build-arg APP`).
- Each snippet holds one `header Content-Security-Policy "..."` line. The storage host is read at container start from `MEDIA_ORIGIN` (`{$MEDIA_ORIGIN}`): media and upload URLs are signed on the R2 host, which differs per environment, and one image serves every environment.
- **Web policy:**
  - `default-src 'self'`
  - `script-src 'self' https://connect.facebook.net`
  - `style-src 'self'` plus the hash of the one `<style>` element Astryx adds at run time (no `'unsafe-inline'`)
  - `img-src 'self' data: blob: {$MEDIA_ORIGIN}`, `media-src 'self' blob: {$MEDIA_ORIGIN}`
  - `connect-src 'self' {$MEDIA_ORIGIN} https://graph.facebook.com https://www.facebook.com`
  - `frame-src https://www.facebook.com https://web.facebook.com https://staticxx.facebook.com`
  - `font-src 'self'`, `worker-src 'self'`, `manifest-src 'self'`
  - `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`
- **Admin policy:** the same without any Meta host.
- The API is on the app's own host (`/v1` and the socket), so `'self'` covers it.
- **e2e runs under the real policy:** the Vite preview server used by Playwright reads the app's snippet, puts the e2e storage host in place of `{$MEDIA_ORIGIN}`, and sends the policy. A fixture fails any test that logs a CSP violation. A unit test checks each snippet's directives.

### API headers (`apps/api/src/app.setup.ts`)
- The existing `onRequest` hook sets the headers on every response, errors included: `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-site`, `Cache-Control: no-store`, and `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`. The CSP is skipped under `/v1/docs` (Swagger UI, never in production). HSTS only when `NODE_ENV` is `production`.

### Rate limits (`apps/api/src/modules/tenancy/api-rate-limit.guard.ts`)
- A global guard after `TenantGuard`.
- Fixed one-minute windows in Valkey, like the auth limiter:
  - `t:api:rl:u:{userId}:{window}` with `API_USER_REQUESTS_PER_MINUTE` (default 300)
  - `t:api:rl:t:{tenantId}:{window}` with `API_TENANT_REQUESTS_PER_MINUTE` (default 3000)
- Public and admin-realm routes are not counted here (auth routes keep their per-IP limit; admin is behind its own login and TOTP).
- Over the limit: 429 `RATE_LIMITED` with `details.retryAfterSeconds`, which the error filter sends as `Retry-After`.
- Without Valkey nothing is counted and requests pass (readiness review): agents can read their inbox during an outage, and a reply is stored as failed with Retry. The per-IP sign-in limits still refuse, because they guard against guessing.
- The two env values are optional with the requirement's defaults, so a test can lower them.

### CI (`.github/workflows/ci.yml`)
- `security` job:
  - `pnpm audit --audit-level high` (dev and production dependencies).
  - Semgrep (the `semgrep/semgrep` image) with `.semgrep/rules.yml`: raw SQL built from template strings outside `packages/db`, `eval`/`new Function`, `child_process` with a template string, `dangerouslySetInnerHTML`, disabled TLS checks, hard-coded secrets (private keys, AWS keys, Meta tokens, Stripe keys), logging of request bodies or tokens.
- `images` job: Trivy (the `aquasec/trivy` image, pinned) on each built image, `--severity HIGH,CRITICAL --ignore-unfixed --exit-code 1`, with `.trivyignore.yaml` for accepted findings (each scoped to a file, with a reason and an expiry). Images are loaded into the runner for the scan.
- Both tools run from pinned Docker images rather than their GitHub actions, so the versions are set in the workflow.

### ASVS (`docs/security/asvs-l2-review.md`)
- One section per ASVS 4.0.3 chapter (V1 to V14), with the L2 requirements that apply, how the app meets each, the test or file that shows it, and gaps with the ticket that closes them.

## Acceptance criteria and tests

| Criterion | Tests |
|---|---|
| No high or critical findings open (plan M1-33) | `pnpm audit --audit-level high`, Trivy on the four images and Semgrep run here with their output in Evidence, and in CI on every push. Each finding fixed or recorded with a reason in `docs/security/asvs-l2-review.md`. |
| CSP and headers on both apps (requirements §14.3) | Unit: each snippet has the expected directives, admin has no Meta host, no `'unsafe-eval'`. e2e: every screen runs under the real policy with no violation (fixture), both apps. Docker: the built web image answers with the headers (checked here). |
| API headers | API test `security-headers.test.ts`: a JSON response and an error response have `nosniff`, `no-referrer`, `DENY`, CORP, `no-store` and the API CSP; Swagger UI keeps its own policy; HSTS only in production. |
| CORS allowlist | API test `cors.test.ts`: a preflight from the web or admin origin is allowed; from another origin it gets no `access-control-allow-origin`. |
| Per-user and per-tenant limits (requirements §5.4) | API int: with low limits, the user's next request after the limit answers 429 with `Retry-After`; a second user in the same workspace is still served until the tenant limit, then 429; the next window serves again (fake clock). Public routes are not counted. |

## Not verifiable here
- Meta's SDK and login popup under the CSP with the real Meta domains (staging, with the real app).
- HSTS and TLS at the edge Caddy (deployment, M1-34).
- Trivy's fix for busybox and OpenSSL in the web and admin images (`apk upgrade`): this sandbox cannot reach the Alpine mirror, so CI's image job is the check.
- An external pen test (requirements §14.3, before public launch).

## Decisions

- **Inline style by hash, not `'unsafe-inline'`.** The e2e CSP check found exactly one inline style element: `<style id="astryx-layer-slide-rules">`, built from constants by Astryx. Its SHA-256 is in both snippets. An Astryx upgrade that changes it fails the e2e check, which names the blocked element.
- **Zod without its JIT in the browser.** Zod probes `new Function()` while building object schemas, which a CSP without `'unsafe-eval'` reports. `packages/shared/src/zod.ts` sets `jitless` when `document` exists, before any schema is built; API and worker keep the JIT.
- **CSP in the e2e preview.** `infra/docker/csp/read.mjs` reads the snippet line the image ships, so the tested policy is the shipped one; the e2e fixture (web) and a local `test.extend` (admin) fail a test on any `securitypolicyviolation`.
- **API `Cache-Control: no-store`** on every response, found missing during the ASVS review (8.1.1).
- **`npm` removed from the API and worker runtime images.** Trivy's only finding there was the `tar` bundled with the base image's global npm, which the runtime never uses.
- **cross-spawn override.** `pnpm audit` found one critical and two high advisories, all in cross-spawn under eslint and @swc/cli (dev only, Windows only). `pnpm-workspace.yaml` overrides it to `^7.1.1` (now 7.1.2). Nine moderate and one low dev-only advisories remain and do not fail CI.
- **Caddy binary findings accepted until 2027-01-31.** Eight HIGH Go CVEs are compiled into the upstream Caddy v2.11.9 binary with no fixed Caddy release yet; all are denial of service or proxy and client paths our static server does not use. They are in `.trivyignore.yaml`, scoped to `usr/bin/caddy`, and CI fails again on the expiry date.
- **Rate limits count user-scoped routes too** (per user, no workspace key), so `/v1/me`-style calls cannot bypass the per-user limit.
- **Permissions-Policy** drops the obsolete `interest-cohort` feature (browsers warn about it).

## Evidence (2026-12-21)

- e2e under the shipped CSP: web chromium-desktop 45 passed; the 3 failures are screenshot baselines (2 sign-in baselines absent locally, 1 design-system font anti-aliasing diff; CI owns baselines). Admin 4 passed. Before the fixes, every page reported `script-src blocked eval` (Zod) and `style-src-elem blocked inline` (Astryx).
- Caddy with the web snippet and `MEDIA_ORIGIN=https://media.example.test` answered with the full CSP (storage host substituted), HSTS, COOP, Permissions-Policy, `nosniff`, DENY and Referrer-Policy.
- Unit: `apps/web/test/csp.test.ts` 8 passed; API `security-headers.test.ts` + `cors.test.ts` 8 passed. Integration: `api-rate-limit.int.test.ts` 5 passed; full API integration 303 passed; API unit 55 passed; env 37 passed.
- `pnpm audit --audit-level high`: 0 high or critical after the override (was 1 critical, 2 high).
- Semgrep 1.189.0 with `.semgrep/rules.yml`: 0 findings on the repo; each of the 8 rules fired on a planted sample (11 planted lines, 11 findings).
- Trivy 0.77.0: API image 0 fixable HIGH/CRITICAL after removing npm (was 22 HIGH in npm's tar). Web image: Caddy binary 0 with the ignore file; 13 Alpine HIGH remain locally because the mirror is unreachable here (fixed by `apk upgrade` in CI).
- ASVS L2 review: `docs/security/asvs-l2-review.md`, 0 high or critical gaps, 3 medium and 5 low recorded with owners.
