import { Module } from '@nestjs/common';
import { ENV, type AppEnv } from '../../core/env';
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
import { MessagesController } from './messages.controller';
import { MessagesRepository } from './messages.repository';
import { MessagesService } from './messages.service';
import { BullOutboundQueue, OUTBOUND_QUEUE_TOKEN } from './outbound.queue';

/** The inbox API (M1-18 attachments, M1-20 conversation list, M1-21 thread and replies). */
@Module({
  imports: [FilesModule, TenancyModule],
  controllers: [AttachmentsController, ConversationsController, MessagesController],
  providers: [
    AttachmentsService,
    AttachmentsRepository,
    ConversationsRepository,
    ConversationsService,
    InboxAccessService,
    MessagesRepository,
    MessagesService,
    {
      provide: OUTBOUND_QUEUE_TOKEN,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullOutboundQueue(env.REDIS_URL),
    },
  ],
  exports: [InboxAccessService],
})
export class InboxModule {}
