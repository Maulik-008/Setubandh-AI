import { Module } from '@nestjs/common';
import { InboxRepository } from './inbox.repository';

/** Inbox writes from the worker (M1-18): contacts, conversations, messages, attachments. */
@Module({ providers: [InboxRepository], exports: [InboxRepository] })
export class InboxModule {}
