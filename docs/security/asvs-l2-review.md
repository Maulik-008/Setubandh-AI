# OWASP ASVS 4.0.3 Level 2 review

Ticket M1-33 (requirements §14.3, plan P10-02). Reviewed 2026-12-21 against the code on branch
`claude/dazzling-cerf-4q2giz`. This is a structured self-review, not a pen test: the external or
structured pen test before public launch (requirements §14.3) is still to come.

How to read it: one section per ASVS chapter. Each row is a group of L2 requirements, how the app
meets it, and the evidence (a test or a file). **Gaps** lists what is not met, with severity and
who closes it. Requirements that do not apply (no GraphQL, no SOAP, no server-side templates, no
user-supplied deserialisation) are left out.

## Summary

| Result | Count |
|---|---|
| Chapters reviewed | 14 (V1 to V14) |
| High or critical gaps | 0 |
| Medium gaps | 3 (upload content checks; dependency update bot; per-channel outbound limit) |
| Low gaps | 5 (threat model, admin IP allowlist, key rotation, log retention, failed-login events) |
| Accepted findings with an expiry | Image scan: 8 Go CVEs in the upstream Caddy binary (`.trivyignore.yaml`, until 2027-01-31) |

## V1 Architecture, design and threat modelling

| Requirement | How it is met | Evidence |
|---|---|---|
| 1.1 Secure development lifecycle, documented architecture | Requirements and ADRs; one spec per ticket with acceptance tests | `docs/requirements.md`, `docs/adr/`, `docs/specs/` |
| 1.2 Authentication architecture: one mechanism, low-privilege service accounts | One auth module; app connects as `orbit_app` (NOBYPASSRLS); migrations as `orbit_admin` | `apps/api/src/modules/auth`, `packages/db/README.md` |
| 1.4 Access control: enforced server side, deny by default, at a trusted point | Global guards (Auth, Tenant, Admin); an undeclared route fails closed and a test forbids it; RLS as the second wall | `apps/api/src/core/access.ts`, `test/route-permissions.test.ts`, `packages/db/test/tenant-isolation.int.test.ts` |
| 1.5 Input and output architecture | Zod schemas shared by API and UI; one error shape | `packages/shared`, `apps/api/src/core/error.filter.ts` |
| 1.6 Cryptographic architecture | One secret box (AES-256-GCM) for secrets at rest, key from env | `packages/channels/src/crypto/secret-box.ts` |
| 1.8 Data classification | Tenant data under RLS; message bodies never logged; retention per plan | `docs/specs/m1-32-legal-data-deletion-export/spec.md` |
| 1.14 Configuration: segregated components, no secrets in images | API, worker, web, admin as separate images; env validated at boot; `.env` never committed | `infra/docker/`, `packages/env`, `.dockerignore` |

**Gaps:** Low: no written threat model document beyond the specs. Close before the external pen test.

## V2 Authentication

| Requirement | How it is met | Evidence |
|---|---|---|
| 2.1 Passwords: at least 10 characters, up to 128, any characters, breached-password check | `passwordSchema` (10 to 128), HIBP range check | `packages/shared/src/auth.ts`, `modules/auth/breached-passwords.ts`, `test/breached-passwords.test.ts` |
| 2.2 Anti-automation | Per-IP limit on `/v1/auth/*` (30 a minute) and lockout (10 failures in 15 minutes) | `modules/auth/rate-limit.guard.ts`, `modules/auth/lockout.ts`, `test/auth.int.test.ts` |
| 2.4 Credential storage | argon2id, 19 MiB, 2 iterations (OWASP minimum) | `modules/auth/passwords.ts` |
| 2.5 Recovery | Single-use reset tokens, hashed at rest, expiring; all sessions revoked on reset | `test/auth-reset.int.test.ts` |
| 2.7, 2.8 Second factor | Optional TOTP for tenant users; mandatory for the admin realm; recovery codes | `modules/auth/two-factor.service.ts`, `test/two-factor.int.test.ts`, `test/admin-auth.int.test.ts` |
| 2.9 Secrets of the verifier | TOTP secrets sealed with AES-256-GCM | `secret-box.ts` |

**Gaps:** Low: the admin realm's optional IP allowlist (FR-ADM-17) is a reverse-proxy setting, documented in the M1-30 spec and not built. Set it at deployment.

## V3 Session management

| Requirement | How it is met | Evidence |
|---|---|---|
| 3.2 Session binding: new token at login, enough entropy | Fresh access JWT (HS256, 15 minutes) and a random opaque refresh token per login | `modules/auth/tokens.ts` |
| 3.3 Logout and timeout | Logout revokes the refresh token; refresh tokens expire after 30 days | `test/auth.int.test.ts` |
| 3.4 Cookie attributes | Refresh cookie `HttpOnly`, `Secure` (except local development), `SameSite=Lax`, `Path=/v1/auth` | `modules/auth/session-cookie.ts` |
| 3.5 Token-based sessions | Refresh rotation with reuse detection (a reused token revokes the family and records a security event) | `modules/auth/auth.service.ts`, `test/auth.int.test.ts` |
| 3.7 Re-authentication for sensitive actions | Turning 2FA off asks for a current TOTP code; admin sign-in always asks for one, and every admin write needs a written reason | `test/two-factor.int.test.ts`, `test/admin-data.int.test.ts` |

## V4 Access control

| Requirement | How it is met | Evidence |
|---|---|---|
| 4.1 Enforced at a trusted service layer, deny by default | Every endpoint declares `@RequirePermission`, `@UserScoped`, `@AdminPermission` or `@Public`; a test fails on an undeclared route | `test/route-permissions.test.ts` |
| 4.2 Operation level: IDOR, tenant boundary | Every tenant query through `db.withTenant()`; RLS with USING and WITH CHECK and FORCE; isolation suites in db and API | `packages/db/test/tenant-isolation.int.test.ts`, `apps/api/test/isolation.int.test.ts` |
| 4.3 Administrative interfaces | Admin lite on its own origin, token audience and realm, mandatory TOTP, every write audited with a reason | `modules/platform-admin`, `test/admin-auth.int.test.ts` |

## V5 Validation, sanitisation and encoding

| Requirement | How it is met | Evidence |
|---|---|---|
| 5.1 Input validation | Zod on every body, query and parameter; 422 `VALIDATION_FAILED` with field errors; 1 MiB body limit | `test/http.test.ts`, `apps/api/src/app.setup.ts` |
| 5.2 Sanitisation, no eval | React escapes output; Semgrep forbids `dangerouslySetInnerHTML`, `eval` and `new Function` | `.semgrep/rules.yml` |
| 5.3 Output encoding, injection | Drizzle with parameters; Semgrep forbids `sql.raw` with values outside `packages/db` and template-string queries; CSV export escapes per RFC 4180 | `.semgrep/rules.yml`, `modules/platform-admin/workspace-export.ts` |
| 5.5 Deserialisation | JSON only; webhook signatures checked on the raw bytes before parsing | `modules/webhooks`, `test/webhooks.int.test.ts` |

## V6 Stored cryptography

| Requirement | How it is met | Evidence |
|---|---|---|
| 6.2 Approved algorithms | AES-256-GCM with a random IV per seal; HMAC-SHA256 for Meta signatures with constant-time compare; argon2id | `secret-box.ts`, `packages/channels/src/meta/signature.ts` |
| 6.3 Random values | `crypto.randomBytes` / `randomUUID` for tokens, codes and IVs | `modules/auth/tokens.ts` |
| 6.4 Secret management | Keys only from the environment, validated at boot; never logged | `packages/env/src/schema.ts` |

**Gaps:** Low: no key rotation procedure for `ENCRYPTION_KEY` yet. Write it into the M1-34 runbooks.

## V7 Error handling and logging

| Requirement | How it is met | Evidence |
|---|---|---|
| 7.1 No sensitive data in logs | Pino redacts authorization, cookies and signature headers; Semgrep flags logging of request bodies, passwords and tokens | `apps/api/src/core/logging.ts`, `test/logging.test.ts`, `.semgrep/rules.yml` |
| 7.2 Security events logged | Signup, verification, login, logout, password reset, refresh-token reuse, recovery-code use and 2FA changes as security events; append-only tenant and platform audit logs | `modules/audit`, `test/platform-audit.int.test.ts` |
| 7.4 Generic errors | One error shape with fixed messages; no stack traces to clients | `test/http.test.ts` |

**Gaps:** Low: log retention (30 days) and central log storage are deployment work in M1-34. Low: failed logins and lockouts are counted in Valkey but not written as security events.

## V8 Data protection

| Requirement | How it is met | Evidence |
|---|---|---|
| 8.1 Caching of sensitive data | Every API response sends `Cache-Control: no-store` (added in this review); the apps' `index.html` is `no-cache` | `apps/api/test/security-headers.test.ts`, `infra/docker/static-app.Caddyfile` |
| 8.2 Client-side | Access token in memory only; refresh token in an HttpOnly cookie; nothing sensitive in local storage | `apps/web/src/api/client.ts` |
| 8.3 Sensitive private data | Retention job, deletion on Meta's callback, export and delete of a workspace | M1-32 spec and tests |

## V9 Communications

| Requirement | How it is met | Evidence |
|---|---|---|
| 9.1 TLS everywhere | Caddy terminates TLS with automatic certificates; HSTS on web, admin and API (production) | `static-app.Caddyfile`, `apps/api/test/security-headers.test.ts` |
| 9.2 Outbound TLS | Certificate checks on; Semgrep forbids turning them off | `.semgrep/rules.yml` |

## V10 Malicious code

| Requirement | How it is met | Evidence |
|---|---|---|
| 10.3 Application integrity, supply chain | Exact pins for Astryx, Drizzle and fflate; frozen lockfile in CI and images; install scripts blocked except an allowlist; `pnpm audit --audit-level high` and Trivy in CI | `pnpm-workspace.yaml`, `.github/workflows/ci.yml` |

**Gaps:** Medium: no Renovate or Dependabot configuration yet (requirements §14.3). Advisories are caught by `pnpm audit` and Trivy on every push, but updates are manual. Add a Dependabot config with the M1-34 operations work.

## V11 Business logic

| Requirement | How it is met | Evidence |
|---|---|---|
| 11.1 Sequential steps, limits, anti-automation | Per-user (300 a minute) and per-workspace (3,000 a minute) API limits; beta entitlements for channels and seats; send idempotency keys; 24-hour window enforced on the server | `test/api-rate-limit.int.test.ts`, `test/limits.int.test.ts`, `test/messages.int.test.ts` |

**Gaps:** Medium: per-channel outbound rate limiting (requirements §14.3) is not built. Meta enforces its own per-number limits and the worker retries their error codes; a per-channel limiter belongs with the M1-34 load work.

## V12 Files and resources

| Requirement | How it is met | Evidence |
|---|---|---|
| 12.1 Upload size and type | Allowed types and size per purpose checked before signing; the signed URL binds `Content-Type` and `Content-Length`; completion checks the stored object | `packages/shared/src/files.ts`, `modules/files`, `test/files.int.test.ts` |
| 12.3 File execution, path traversal | Keys generated by the server under `tenants/{id}/`; filenames only in `Content-Disposition` | `modules/files/storage.service.ts` |
| 12.5 Download | Signed, expiring URLs on the storage host; `attachment` disposition except for inline media types | `storage.service.ts` |

**Gaps:** Medium: uploaded bytes are not sniffed against the declared type and images are not re-encoded (requirements §14.3). The impact is limited because files are served from the storage origin, never the app origin, with the declared type and an attachment disposition. Close in a follow-up ticket before public beta.

## V13 API and web service

| Requirement | How it is met | Evidence |
|---|---|---|
| 13.1 Generic API security | Versioned under `/v1`; OpenAPI only outside production | `apps/api/src/core/openapi.ts`, `test/openapi.test.ts` |
| 13.2 RESTful: methods, CORS, content types | CORS allowlist of exactly the web and admin origins with credentials; JSON only | `apps/api/test/cors.test.ts` |

## V14 Configuration

| Requirement | How it is met | Evidence |
|---|---|---|
| 14.1 Build and deploy | Reproducible images from a frozen lockfile; images run as non-root (`node`); no npm in the API and worker runtime | `infra/docker/node-app.Dockerfile` |
| 14.2 Dependencies | `pnpm audit` and Trivy (fixable HIGH and CRITICAL fail) in CI | `.github/workflows/ci.yml`, `.trivyignore.yaml` |
| 14.3 No debug output in production | Swagger UI only outside production; no stack traces to clients | `app.setup.ts` |
| 14.4 HTTP security headers | Web and admin: CSP (scripts self plus Meta's SDK for web, nothing foreign for admin), HSTS, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy, COOP. API: `default-src 'none'`, DENY, `nosniff`, `no-referrer`, CORP | `infra/docker/csp/`, `apps/web/test/csp.test.ts`, `apps/api/test/security-headers.test.ts`; the e2e suites fail on any CSP violation |
| 14.5 HTTP request header validation | `X-Workspace-Id` validated as a UUID and checked against membership on every request | `modules/tenancy/tenant.guard.ts` |

## Not verified in this review

- The CSP with Meta's real SDK and login popups (Embedded Signup, Facebook Login): the e2e suites use the fake Meta SDK. Check in staging with the real app.
- Production TLS settings and HSTS on the real domains, the admin IP allowlist and log retention: deployment.
- An external pen test.
