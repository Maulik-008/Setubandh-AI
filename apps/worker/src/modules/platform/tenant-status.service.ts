import { Inject, Injectable } from '@nestjs/common';
import { eq, tenants, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

/**
 * Admin lite (M1-30): whether a workspace is suspended. Tenants are platform rows, so the
 * outbound worker asks here instead of reading the platform scope itself.
 */
@Injectable()
export class TenantStatusService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async isSuspended(tenantId: string): Promise<boolean> {
    const [tenant] = await this.db.platform
      .select({ status: tenants.status })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return tenant?.status === 'suspended';
  }
}
