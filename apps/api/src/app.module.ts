import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ClockModule } from './core/clock';
import { DatabaseModule } from './core/database';
import { EnvModule } from './core/env';
import { AppErrorFilter } from './core/error.filter';
import { LoggingModule } from './core/logging';
import { MailerModule } from './core/mailer';
import { ValkeyModule } from './core/valkey';
import { AuditModule } from './modules/audit';
import { AuthModule } from './modules/auth';
import { TenancyModule } from './modules/tenancy';
import { UsersModule } from './modules/users';
import { ExampleModule } from './modules/example';
import { FilesModule } from './modules/files';
import { HealthModule } from './modules/health';
import { WebhooksModule } from './modules/webhooks';
import { ChannelsModule } from './modules/channels';
import { ContactsModule } from './modules/contacts';
import { HomeModule } from './modules/home';
import { LegalModule } from './modules/legal';
import { InboxModule } from './modules/inbox';
import { NotificationsModule } from './modules/notifications';
import { PlatformAdminModule } from './modules/platform-admin';
import { RealtimeModule } from './modules/realtime';
import { SavedRepliesModule } from './modules/saved-replies';

/** Root module of the api app. Feature modules are added here as tickets land. */
@Module({
  imports: [
    EnvModule,
    ClockModule,
    LoggingModule,
    DatabaseModule,
    ValkeyModule,
    MailerModule,
    AuditModule,
    AuthModule,
    TenancyModule,
    UsersModule,
    FilesModule,
    ChannelsModule,
    NotificationsModule,
    InboxModule,
    ContactsModule,
    HomeModule,
    LegalModule,
    RealtimeModule,
    SavedRepliesModule,
    WebhooksModule,
    PlatformAdminModule,
    HealthModule,
    ExampleModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: AppErrorFilter }],
})
export class AppModule {}
