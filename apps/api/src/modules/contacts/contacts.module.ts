import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox';
import { TenancyModule } from '../tenancy';
import { ContactsController } from './contacts.controller';
import './contacts.openapi';
import { ContactsRepository } from './contacts.repository';
import { ContactsService } from './contacts.service';

/** Contacts (M1-27): the contact panel's `/v1/contacts/:id`. The Contacts page is M3 and M6. */
@Module({
  imports: [InboxModule, TenancyModule],
  controllers: [ContactsController],
  providers: [ContactsRepository, ContactsService],
})
export class ContactsModule {}
