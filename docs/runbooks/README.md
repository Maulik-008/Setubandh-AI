# Runbooks

Operational procedures. These are placeholders; each is written in the ticket that introduces the thing it covers.

| Runbook | Purpose | Written in |
|---|---|---|
| `restore.md` | Restore Postgres from the R2 backup bucket (media lives in R2) into staging; verification script | M1-34 (requirements §15.5) |
| `meta-token-expiry.md` | A channel token expired or was revoked; how to reconnect and what tenants see | M1-26 |
| `meta-webhooks.md` | Webhook host and deploy notes, local tunnel test, unrouted events, manual replay | M1-15 (written) |
| `webhook-replay.md` | Replay stored Meta webhook events from Admin lite after an outage | M1-30 |
| `incident-response.md` | Severity levels, who to notify, status page updates | M1-34 |
| `storage-and-email-setup.md` | R2 bucket, token and CORS; SMTP provider, SPF, DKIM and DMARC | M1-14 (written) |
| `deploy-and-rollback.md` | Production deploy with migrations (expand/contract) and rollback | M1-06 |
