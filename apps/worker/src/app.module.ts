import { Module } from '@nestjs/common';
import { DatabaseModule } from './core/database';
import { EnvModule } from './core/env';
import { LoggingModule } from './core/logging';
import { MetricsModule } from './core/metrics';
import { EventsModule } from './core/events';
import { QueueModule } from './core/queue';
import { StorageModule } from './core/storage';
import { ChannelsModule } from './modules/channels';
import { EmailModule } from './modules/email';
import { ExampleModule } from './modules/example';
import { MediaModule } from './modules/media';
import { OutboundModule } from './modules/outbound';
import { PlatformModule } from './modules/platform';
import { WebhooksModule } from './modules/webhooks';

/** Root module of the worker app: BullMQ processors are added here as tickets land. */
@Module({
  imports: [
    EnvModule,
    LoggingModule,
    DatabaseModule,
    QueueModule,
    StorageModule,
    EventsModule,
    MetricsModule,
    PlatformModule,
    EmailModule,
    WebhooksModule,
    MediaModule,
    OutboundModule,
    ChannelsModule,
    ExampleModule,
  ],
})
export class AppModule {}
