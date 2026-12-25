import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import { createRedisConnection } from '../src/modules/webhooks/webhookQueue.js';
import { reconcileDeliveries } from '../src/modules/webhooks/reconcile.js';

test('Redis recovery distinguishes retained terminal jobs from missing and live jobs', async () => {
  const name = 'ag-recovery-' + randomUUID();
  const connection = createRedisConnection();
  await connection.connect();
  const queue = new Queue(name, { connection });
  const worker = new Worker(
    name,
    async (job) => {
      if (job.id === 'provider-error') throw new Error('Test provider unavailable');
    },
    { connection }
  );
  try {
    await worker.waitUntilReady();
    await queue.add('test', {}, { jobId: 'scheduled', delay: 60000 });
    const success = await queue.add('test', {}, { jobId: 'success' });
    const failed = await queue.add('test', {}, { jobId: 'provider-error', attempts: 1 });
    const deadline = Date.now() + 10000;
    while ((await success.getState()) !== 'completed' || (await failed.getState()) !== 'failed') {
      assert.ok(Date.now() < deadline, 'Redis worker did not finish');
      await delay(50);
    }
    const changes = {};
    await reconcileDeliveries(
      queue,
      async (cursor) =>
        cursor ? [] : ['provider-error', 'missing', 'scheduled', 'success'].map((id) => ({ id })),
      async ({ id }, status) => {
        changes[id] = status;
      }
    );
    assert.deepEqual(changes, {
      'provider-error': 'dead',
      missing: 'pending',
      success: 'completed',
    });
  } finally {
    await worker.close();
    try {
      await queue.obliterate({ force: true });
    } finally {
      await queue.close();
      await connection.quit();
    }
  }
});
