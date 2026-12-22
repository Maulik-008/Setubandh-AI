import { Inject, Injectable } from '@nestjs/common';
import { and, channels, eq, homeMetrics, inArray, ne, sql, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

/** Home's reads of tenant tables (M1-28), each inside withTenant. */
@Injectable()
export class HomeRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The worker's latest rollup, or undefined before its first run. */
  async metrics(tenantId: string, userId: string) {
    const [row] = await this.db.withTenant(tenantId, userId, (tx) =>
      tx.select().from(homeMetrics).where(eq(homeMetrics.tenantId, tenantId)).limit(1),
    );
    return row;
  }

  /** Which kinds of channel the workspace has that are not disconnected. */
  async activeChannelTypes(tenantId: string, userId: string): Promise<Set<string>> {
    const rows = await this.db.withTenant(tenantId, userId, (tx) =>
      tx
        .selectDistinct({ type: channels.type })
        .from(channels)
        .where(
          and(
            ne(channels.status, 'disconnected'),
            inArray(channels.type, ['whatsapp', 'messenger', 'instagram']),
          ),
        ),
    );
    return new Set(rows.map((r) => r.type));
  }

  /** Whether anyone has replied from Orbit yet (checklist, M1-28). */
  async agentHasReplied(tenantId: string, userId: string): Promise<boolean> {
    const { rows } = await this.db.withTenant(tenantId, userId, (tx) =>
      tx.execute<{ found: boolean }>(
        sql`SELECT EXISTS (
              SELECT 1 FROM messages WHERE direction = 'out' AND sender_type = 'agent'
            ) AS found`,
      ),
    );
    return rows[0]?.found === true;
  }
}
