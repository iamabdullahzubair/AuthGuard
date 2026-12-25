import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileDeliveries } from '../src/modules/webhooks/reconcile.js';

test('reconciliation scans past live jobs and repairs terminal or missing jobs', async () => {
  const rows = Array.from({ length: 104 }, (_, i) => ({
    id: String(i + 100),
    version: 'original',
  }));
  const changes = [];
  await reconcileDeliveries(
    {
      getJob: async (id) =>
        id === '202'
          ? null
          : {
              getState: async () =>
                ({ 200: 'failed', 201: 'completed', 203: 'delayed' })[id] ?? 'active',
            },
    },
    async (cursor) => rows.filter((row) => row.id > cursor).slice(0, 100),
    async (row, status) => changes.push([row.id, status])
  );
  assert.deepEqual(changes, [
    ['200', 'dead'],
    ['201', 'completed'],
    ['202', 'pending'],
  ]);
});
