import { Module } from '@nestjs/common';
import { ENV, type AppEnv } from '../../core/env';
import { TenancyModule } from '../tenancy';
import {
  NotificationPreferencesController,
  NotificationsController,
} from './notifications.controller';
import './notifications.openapi';
import { NotificationsRepository } from './notifications.repository';
import { NotificationsService } from './notifications.service';
import { BullPushQueue, PUSH_QUEUE_TOKEN } from './push.queue';

/** Notifications (M1-29): the centre, preferences and queuing browser pushes. */
@Module({
  imports: [TenancyModule],
  controllers: [NotificationsController, NotificationPreferencesController],
  providers: [
    NotificationsRepository,
    NotificationsService,
    {
      provide: PUSH_QUEUE_TOKEN,
      inject: [ENV],
      useFactory: (env: AppEnv) => new BullPushQueue(env.REDIS_URL),
    },
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
