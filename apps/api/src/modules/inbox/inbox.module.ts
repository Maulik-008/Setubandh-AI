import { Module } from '@nestjs/common';
import { FilesModule } from '../files';
import { TenancyModule } from '../tenancy';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsRepository } from './attachments.repository';
import { AttachmentsService } from './attachments.service';
import { ConversationsController } from './conversations.controller';
import { ConversationsRepository } from './conversations.repository';
import { ConversationsService } from './conversations.service';
import { InboxAccessService } from './inbox-access.service';
import './inbox.openapi';

/** The inbox API (M1-18 attachments, M1-20 conversation list; messages come with M1-21). */
@Module({
  imports: [FilesModule, TenancyModule],
  controllers: [AttachmentsController, ConversationsController],
  providers: [
    AttachmentsService,
    AttachmentsRepository,
    ConversationsRepository,
    ConversationsService,
    InboxAccessService,
  ],
  exports: [InboxAccessService],
})
export class InboxModule {}
