import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDatabase, type Database } from '@setubandh/db';
import { ENV, type AppEnv } from './env';

/** The worker's database client (orbit_app role). Tenant data only through `withTenant` (rule 1). */
export const DATABASE = Symbol('DATABASE');

@Global()
@Module({
  providers: [
    {
      provide: DATABASE,
      inject: [ENV],
      useFactory: (env: AppEnv) => {
        const logger = new Logger('Database');
        return createDatabase(env.DATABASE_URL, {
          // Jobs run side by side (each queue's `concurrency`); Postgres allows 200 connections.
          max: 20,
          onIdleError: (error) =>
            logger.warn({ err: error.message }, 'An idle database connection was lost'),
        });
      },
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.close();
  }
}
