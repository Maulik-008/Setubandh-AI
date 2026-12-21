import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @setubandh/db db:generate` turns schema changes into SQL migrations.
// Hand-written SQL (roles, RLS helpers, policies) goes in custom migrations (`--custom`).
export default defineConfig({
  dialect: 'postgresql',
  // audit.ts, webhooks.ts and messages.ts are excluded: their partitioned tables come from the hand-written
  // migrations 0005, 0010 and 0014.
  schema: [
    './src/schema/platform.ts',
    './src/schema/auth.ts',
    './src/schema/files.ts',
    './src/schema/channels.ts',
    './src/schema/inbox.ts',
    './src/schema/metrics.ts',
    './src/schema/admin.ts',
    './src/schema/billing.ts',
    './src/schema/privacy.ts',
  ],
  out: './migrations',
  strict: true,
  verbose: true,
});
