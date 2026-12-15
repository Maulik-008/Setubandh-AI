import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @setubandh/db db:generate` turns schema changes into SQL migrations.
// Hand-written SQL (roles, RLS helpers, policies) goes in custom migrations (`--custom`).
export default defineConfig({
  dialect: 'postgresql',
  // audit.ts and webhooks.ts are excluded: their partitioned tables come from the hand-written
  // migrations 0005 and 0010.
  schema: [
    './src/schema/platform.ts',
    './src/schema/auth.ts',
    './src/schema/files.ts',
    './src/schema/channels.ts',
  ],
  out: './migrations',
  strict: true,
  verbose: true,
});
