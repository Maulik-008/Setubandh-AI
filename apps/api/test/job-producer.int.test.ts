import { Queue } from 'bullmq';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, inject, it } from 'vitest';
import { JobProducer } from '../src/core/job-producer';

// Production readiness review: a request never hangs on a queue that cannot be reached.
describe('JobProducer', () => {
  const producers: JobProducer[] = [];
  const producer = (url: string, timeoutMs?: number) => {
    const p = new JobProducer('producer-test', url, 'test-producer', timeoutMs);
    producers.push(p);
    return p;
  };
  /** A port nothing listens on. */
  const deadUrl = async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return `redis://127.0.0.1:${port}`;
  };

  afterEach(async () => {
    await Promise.all(producers.splice(0).map((p) => p.close()));
  });

  it('adds single jobs and batches, connecting on first use', async () => {
    const url = `${inject('valkeyUrl')}/13`;
    const p = producer(url);
    await p.add('one', { n: 1 }, { jobId: 'a' });
    await p.addBulk([
      { name: 'one', data: { n: 1 }, opts: { jobId: 'a' } },
      { name: 'two', data: { n: 2 }, opts: { jobId: 'b' } },
    ]);
    const queue = new Queue('producer-test', { connection: { url } });
    try {
      expect((await queue.getWaiting()).map((j) => j.id).sort()).toEqual(['a', 'b']);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it('gives up when Valkey cannot be reached, also on the first use, and still closes', async () => {
    const p = producer(await deadUrl(), 300);
    const started = Date.now();
    await expect(p.add('one', {}, {})).rejects.toThrow('did not answer in time');
    await p.close();
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
