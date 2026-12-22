# Runbooks

Operational procedures.

| Runbook | Purpose | Written in |
|---|---|---|
| `restore.md` | Restore Postgres from the backup bucket; monthly drill script and drill log | M1-34 (written) |
| `meta-token-expiry.md` | A channel token expired or was revoked: what tenants see, how to reconnect, and what to do when many fail at once | Written (readiness review) |
| `meta-webhooks.md` | Webhook host and deploy notes, local tunnel test, unrouted events, replay after an outage | M1-15 (written) |
| `incident-response.md` | Severity levels, who to notify, status page, first steps for each alert | M1-34 (written) |
| `private-pilot.md` | Onboarding pilot businesses as Meta testers, daily check-ins, results log | M1-35 (written) |
| `storage-and-email-setup.md` | R2 bucket, token and CORS; SMTP provider, SPF, DKIM and DMARC | M1-14 (written) |
| `deploy-and-rollback.md` | First deploy, every deploy with migrations (expand/contract), rollback | Written (readiness review) |
