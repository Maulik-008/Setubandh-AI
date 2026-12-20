import { Module } from '@nestjs/common';
import { ENV, type AppEnv } from '../../core/env';
import { FilesModule } from '../files';
import { NotificationsModule } from '../notifications';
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
import { NotesController } from './notes.controller';
import { NotesRepository } from './notes.repository';
import { NotesService } from './notes.service';
import { BullOutboundQueue, OUTBOUND_QUEUE_TOKEN } from './outbound.queue';
import { OwnershipRepository } from './ownership.repository';
import { OwnershipService } from './ownership.service';
import { TemplatesController } from './templates.controller';
import { TemplatesRepository } from './templates.repository';

/** The inbox API (M1-18 attachments, M1-20 conversation list, M1-21 thread, replies and notes, M1-22 templates, M1-23 assignment and status). */
@Module({
  imports: [FilesModule, NotificationsModule, TenancyModule],
  controllers: [
    AttachmentsController,
    ConversationsController,
    MessagesController,
    NotesController,
    TemplatesController,
  ],
  providers: [
    AttachmentsService,
    AttachmentsRepository,
    ConversationsRepository,
    ConversationsService,
    InboxAccessService,
    MessagesRepository,
    MessagesService,
    NotesRepository,
    NotesService,
    OwnershipRepository,
    OwnershipService,
    TemplatesRepository,
    {
      provide: OUTBOUND_QUEUE_TOKEN,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullOutboundQueue(env.REDIS_URL),
    },
  ],
  exports: [InboxAccessService],
})
export class InboxModule {}
