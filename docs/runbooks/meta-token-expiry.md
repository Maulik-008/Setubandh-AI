# A channel's Meta access expired or was revoked

What happens, what the workspace sees, and how to get it working again (M1-26). A channel stops working when someone changes the Facebook password, removes the app from the business, loses their role on the Page, or when Meta expires the token.

## How we notice

- **A reply fails** with an access error: the channel is flagged at once.
- **The daily check** (`platform.channels-health`) asks Meta about every token and flags the ones that no longer work.
- **Admin › Channel health** lists every channel that needs attention, across workspaces.

## What the workspace sees

- Settings › Channels shows **Needs attention** with the reason and the steps to fix it.
- Owners and Admins get a notification and one email.
- Replies on that channel fail with the reason under the message. For WhatsApp, incoming messages usually keep arriving; for Messenger and Instagram they can stop too.

## One workspace

1. An Owner or Admin of the workspace opens Settings › Channels and chooses **Reconnect** on the channel, signs in to Facebook and picks the **same** number or Page. Conversations and history stay.
2. Messages that failed in the meantime have **Retry** in their conversation. Outside the 24-hour window only a template can be sent (WhatsApp).
3. If reconnecting fails: the person needs full control of the business in Meta Business Suite. We cannot reconnect for them, and we never ask for their Facebook password.

## Many workspaces at once

This is our app, not theirs. SEV1 (`docs/runbooks/incident-response.md`).

1. Open the Meta app dashboard: is the app restricted, in development mode, or is a permission or the business verification withdrawn? Its alerts say so.
2. Was `META_APP_SECRET` or `META_APP_ID` changed on the server? Tokens belong to one app. Put the right values back and run `docker compose up -d api worker`.
3. Was `ENCRYPTION_KEY` changed? Stored tokens can then not be read at all. Put the old key back.
4. When the cause is gone, replies work again at once, but a flagged channel keeps its **Needs attention** mark until someone reconnects it. Tokens Meta really revoked need the reconnect to work at all. Email the Owners of the affected workspaces with the steps above.
