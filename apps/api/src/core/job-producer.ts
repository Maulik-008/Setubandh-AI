import { Logger } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';

/** The longest a request waits for Valkey to take its job. */
export const JOB_ADD_TIMEOUT_MS = 3_000;

/**
 * How the API adds jobs to one of the worker's queues. Connects on first use, so an API that never
 * adds to a queue never opens its connection.
 *
 * While Valkey is away an add fails, so the request can say so: at once on an open connection, and
 * after `JOB_ADD_TIMEOUT_MS` on the first use, where BullMQ would wait for the connection for as
 * long as it takes. Such an add can still land later, so every consumer must be safe with a job
 * whose producer gave up (they are: jobs are idempotent and check the stored state first).
 */
export class JobProducer {
  private readonly logger = new Logger(JobProducer.name);
  private queue: Queue | undefined;

  constructor(
    private readonly queueName: string,
    private readonly redisUrl: string,
    private readonly connectionName: string,
    private readonly timeoutMs = JOB_ADD_TIMEOUT_MS,
  ) {}

  async add(name: string, data: object, opts: JobsOptions): Promise<void> {
    await this.withinTimeout(this.connected.add(name, data, opts));
  }

  async addBulk(jobs: { name: string; data: object; opts: JobsOptions }[]): Promise<void> {
    await this.withinTimeout(this.connected.addBulk(jobs));
  }

  async close(): Promise<void> {
    // Closing also waits for a connection that is still being made.
    if (this.queue) await this.withinTimeout(this.queue.close()).catch(() => undefined);
  }

  private get connected(): Queue {
    if (!this.queue) {
      this.queue = new Queue(this.queueName, {
        connection: {
          url: this.redisUrl,
          connectionName: this.connectionName,
          enableOfflineQueue: false,
        },
      });
      this.queue.on('error', (error) =>
        this.logger.warn({ queue: this.queueName, err: error.message }, 'Queue connection error'),
      );
    }
    return this.queue;
  }

  private withinTimeout(work: Promise<unknown>): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The ${this.queueName} queue did not answer in time`)),
        this.timeoutMs,
      );
    });
    // When the timeout wins, `work` may still fail later with nobody listening.
    work.catch(() => undefined);
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }
}
