import { Module } from '@nestjs/common';
import { BillingRepository } from './billing.repository';
import { EntitlementsService } from './entitlements.service';

/** Entitlements (M1-31): beta plan limits with per-tenant admin overrides. Plans and billing: M3. */
@Module({
  providers: [BillingRepository, EntitlementsService],
  exports: [EntitlementsService],
})
export class BillingModule {}
