import { Inject, Injectable } from '@nestjs/common';
import { and, dataDeletionRequests, eq, type Database } from '@setubandh/db';
import { DATABASE } from '../../core/database';

export interface DataDeletionRow {
  id: string;
  confirmationCode: string;
  status: 'pending' | 'completed';
  createdAt: Date;
  completedAt: Date | null;
}

const COLUMNS = {
  id: dataDeletionRequests.id,
  confirmationCode: dataDeletionRequests.confirmationCode,
  status: dataDeletionRequests.status,
  createdAt: dataDeletionRequests.createdAt,
  completedAt: dataDeletionRequests.completedAt,
};

/** Platform scope (requirements §11.2): one request can span workspaces (M1-32). */
@Injectable()
export class DataDeletionRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The pending request for this person, so a repeated callback answers the same code. */
  async findPending(scopedIdHash: string): Promise<DataDeletionRow | undefined> {
    const [row] = await this.db.platform
      .select(COLUMNS)
      .from(dataDeletionRequests)
      .where(
        and(
          eq(dataDeletionRequests.scopedIdHash, scopedIdHash),
          eq(dataDeletionRequests.status, 'pending'),
        ),
      )
      .limit(1);
    return row;
  }

  async insert(row: {
    confirmationCode: string;
    scopedId: string;
    scopedIdHash: string;
  }): Promise<DataDeletionRow> {
    const [created] = await this.db.platform
      .insert(dataDeletionRequests)
      .values(row)
      .returning(COLUMNS);
    return created!;
  }

  async findByCode(confirmationCode: string): Promise<DataDeletionRow | undefined> {
    const [row] = await this.db.platform
      .select(COLUMNS)
      .from(dataDeletionRequests)
      .where(eq(dataDeletionRequests.confirmationCode, confirmationCode))
      .limit(1);
    return row;
  }
}
