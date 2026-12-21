# Runbooks

Operational procedures. These are placeholders; each is written in the ticket that introduces the thing it covers.

| Runbook | Purpose | Written in |
|---|---|---|
| `restore.md` | Restore Postgres from the backup bucket; monthly drill script and drill log | M1-34 (written) |
| `meta-token-expiry.md` | A channel token expired or was revoked; how to reconnect and what tenants see | M1-26 |
| `meta-webhooks.md` | Webhook host and deploy notes, local tunnel test, unrouted events, manual replay | M1-15 (written) |
| `webhook-replay.md` | Replay stored Meta webhook events from Admin lite after an outage | M1-30 |
| `incident-response.md` | Severity levels, who to notify, status page, first steps for each alert | M1-34 (written) |
| `private-pilot.md` | Onboarding pilot businesses as Meta testers, daily check-ins, results log | M1-35 (written) |
| `storage-and-email-setup.md` | R2 bucket, token and CORS; SMTP provider, SPF, DKIM and DMARC | M1-14 (written) |
| `deploy-and-rollback.md` | Production deploy with migrations (expand/contract) and rollback | M1-06 |
