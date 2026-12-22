import { createServer, type Server } from 'node:http';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { WorkerHost } from '@nestjs/bullmq';
import { META_EVENT_JOB } from '@setubandh/shared';
import { Queue, type Job, type Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { ENV, type AppEnv } from './env';
import { isFinalFailure, reportJobFailure } from './sentry';

/** The job states shown as `queue_jobs{state}`. */
export const QUEUE_STATES = ['waiting', 'active', 'delayed', 'failed', 'prioritized'] as const;

/**
 * Prometheus metrics of the worker (M1-34), on `METRICS_PORT` (internal network only).
 *
 * - `queue_jobs{queue,state}` and `queue_oldest_waiting_seconds{queue}` are read from Valkey on
 *   each scrape, for every queue a processor in this app consumes.
 * - `job_failures_total{queue,name}` counts failed attempts (a retried job counts each time);
 *   the last failed attempt is also reported to Sentry (core/sentry.ts).
 * - `meta_send_errors_total{channel_type,code}` counts errors Meta returned on a send.
 * - `webhook_lag_seconds` is the time from storing a Meta delivery to processing it (replays of
 *   old events are left out).
 *
 * Labels never hold tenant ids, message ids or message content (rule 7).
 */
@Injectable()
export class WorkerMetrics implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerMetrics.name);
  readonly registry = new Registry();
  private readonly queues = new Map<string, Queue>();
  private connection: Redis | undefined;
  private server: Server | undefined;

  readonly jobFailures = new Counter({
    name: 'job_failures_total',
    help: 'Failed job attempts by queue and job name.',
    labelNames: ['queue', 'name'] as const,
    registers: [this.registry],
  });

  readonly metaSendErrors = new Counter({
    name: 'meta_send_errors_total',
    help: 'Errors Meta returned on an outbound send, by channel type and Meta error code.',
    labelNames: ['channel_type', 'code'] as const,
    registers: [this.registry],
  });

  readonly webhookLag = new Histogram({
    name: 'webhook_lag_seconds',
    help: 'Seconds from storing a Meta webhook delivery to the end of its processing.',
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
    registers: [this.registry],
  });

  constructor(
    @Inject(ENV) private readonly env: AppEnv,
    private readonly discovery: DiscoveryService,
  ) {
    this.registry.setDefaultLabels({ app: 'worker' });
    collectDefaultMetrics({ register: this.registry });
    const queues = this.queues;
    new Gauge({
      name: 'queue_jobs',
      help: 'Jobs in each queue by state, read at scrape time.',
      labelNames: ['queue', 'state'] as const,
      registers: [this.registry],
      async collect() {
        this.reset();
        await Promise.all(
          [...queues].map(async ([name, queue]) => {
            const counts = await queue.getJobCounts(...QUEUE_STATES);
            for (const state of QUEUE_STATES) this.set({ queue: name, state }, counts[state] ?? 0);
          }),
        );
      },
    });
    new Gauge({
      name: 'queue_oldest_waiting_seconds',
      help: 'Age of the oldest job waiting in each queue (0 when none waits).',
      labelNames: ['queue'] as const,
      registers: [this.registry],
      async collect() {
        this.reset();
        const now = Date.now();
        await Promise.all(
          [...queues].map(async ([name, queue]) => {
            const [oldest] = await queue.getJobs(['waiting'], 0, 0, true);
            this.set({ queue: name }, oldest ? Math.max(0, (now - oldest.timestamp) / 1000) : 0);
          }),
        );
      },
    });
  }

  /** Workers exist once modules have initialised, so listeners are attached here. */
  async onApplicationBootstrap(): Promise<void> {
    for (const wrapper of this.discovery.getProviders()) {
      const instance: unknown = wrapper.instance;
      if (instance instanceof WorkerHost) this.watch(instance as WorkerHost<Worker>);
    }
    if (this.env.METRICS_PORT) await this.listen(this.env.METRICS_PORT);
  }

  async onApplicationShutdown(): Promise<void> {
    this.server?.close();
    await Promise.all([...this.queues.values()].map((q) => q.close().catch(() => undefined)));
    await this.connection?.quit().catch(() => undefined);
  }

  /** Starts the internal server; `port` 0 picks a free port (tests). Returns the bound port. */
  async listen(port: number): Promise<number> {
    const server = createServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/metrics') {
        res.writeHead(404).end();
        return;
      }
      this.registry.metrics().then(
        (body) => res.writeHead(200, { 'content-type': this.registry.contentType }).end(body),
        (error: Error) => {
          this.logger.warn({ err: error.message }, 'Metrics scrape failed');
          res.writeHead(500).end();
        },
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => resolve());
    });
    this.server = server;
    const address = server.address();
    return address && typeof address !== 'string' ? address.port : port;
  }

  private watch(host: WorkerHost<Worker>): void {
    const worker = host.worker;
    const name = worker.name;
    worker.on('failed', (job: Job | undefined, error: Error) => {
      this.jobFailures.inc({ queue: name, name: job?.name ?? 'unknown' });
      // Errors go to Sentry once a job is out of attempts; retried attempts are only counted.
      if (job && isFinalFailure(job, error)) reportJobFailure(name, job, error);
    });
    worker.on('completed', (job: Job) => {
      const data = job.data as { replay?: unknown } | undefined;
      if (job.name === META_EVENT_JOB && data?.replay !== true && job.finishedOn) {
        this.webhookLag.observe(Math.max(0, (job.finishedOn - job.timestamp) / 1000));
      }
    });
    if (!this.queues.has(name)) {
      // The default key prefix, as QueueModule uses.
      this.queues.set(name, new Queue(name, { connection: this.redis() }));
    }
  }

  /** One connection for every queue read; fails fast while Valkey is down so a scrape errors. */
  private redis(): Redis {
    if (!this.connection) {
      this.connection = new Redis(this.env.REDIS_URL, {
        connectionName: 'setubandh-worker-metrics',
        maxRetriesPerRequest: 1,
      });
      this.connection.on('error', (error: Error) =>
        this.logger.warn({ err: error.message }, 'Metrics connection error'),
      );
    }
    return this.connection;
  }
}

@Global()
@Module({ imports: [DiscoveryModule], providers: [WorkerMetrics], exports: [WorkerMetrics] })
export class MetricsModule {}
