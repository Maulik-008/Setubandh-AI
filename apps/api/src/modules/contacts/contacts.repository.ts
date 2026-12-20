import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  channels,
  contactIdentities,
  contacts,
  eq,
  isNull,
  type Database,
} from '@setubandh/db';
import { DATABASE } from '../../core/database';

/** Contact reads and writes for the contact panel (M1-27). Tenant data: withTenant only (rule 1). */
@Injectable()
export class ContactsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The contact and how it is known on each channel, or undefined when it is not here. */
  async find(tenantId: string, userId: string, contactId: string) {
    return this.db.withTenant(tenantId, userId, async (tx) => {
      const [contact] = await tx
        .select({
          id: contacts.id,
          name: contacts.name,
          phone: contacts.phoneE164,
          tags: contacts.tags,
          createdAt: contacts.createdAt,
        })
        .from(contacts)
        .where(and(eq(contacts.id, contactId), isNull(contacts.deletedAt)))
        .limit(1);
      if (!contact) return undefined;
      const identities = await tx
        .select({
          channelType: contactIdentities.channelType,
          externalId: contactIdentities.externalId,
          profile: contactIdentities.profile,
          channelName: channels.name,
        })
        .from(contactIdentities)
        .innerJoin(channels, eq(channels.id, contactIdentities.channelId))
        .where(eq(contactIdentities.contactId, contactId))
        .orderBy(asc(contactIdentities.createdAt));
      return { ...contact, identities };
    });
  }

  /**
   * Saves the name and/or tags. A saved name sets `name_edited`, so a later WhatsApp profile name
   * no longer replaces it (M1-18). Returns false when the contact is not here.
   */
  async update(
    tenantId: string,
    userId: string,
    contactId: string,
    change: { name?: string; tags?: string[] },
  ): Promise<boolean> {
    const rows = await this.db.withTenant(tenantId, userId, (tx) =>
      tx
        .update(contacts)
        .set({
          ...(change.name !== undefined ? { name: change.name, nameEdited: true } : {}),
          ...(change.tags !== undefined ? { tags: change.tags } : {}),
        })
        .where(and(eq(contacts.id, contactId), isNull(contacts.deletedAt)))
        .returning({ id: contacts.id }),
    );
    return rows.length > 0;
  }
}
