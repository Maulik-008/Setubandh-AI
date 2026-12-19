import { Module } from '@nestjs/common';
import { FilesModule } from '../files';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsService } from './attachments.service';
import { ConversationsRepository } from './conversations.repository';
import { InboxAccessService } from './inbox-access.service';
import './inbox.openapi';

/** The inbox API (M1-18 attachments; conversations and messages come with M1-20, M1-21). */
@Module({
  imports: [FilesModule],
  controllers: [AttachmentsController],
  providers: [
    AttachmentsService,
    AttachmentsRepository,
    ConversationsRepository,
    InboxAccessService,
  ],
  exports: [InboxAccessService],
})
export class InboxModule {}
