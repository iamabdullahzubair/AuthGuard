import { findStaleQueuedDeliveries, repairStaleDelivery } from './webhookRepository.js';

export async function reconcileDeliveries(
  queue,
  scan = findStaleQueuedDeliveries,
  repair = repairStaleDelivery
) {
  let cursor = '';
  for (;;) {
    const page = await scan(cursor);
    if (!page.length) return;
    for (const row of page) {
      const job = await queue.getJob(row.id);
      const state = job ? await job.getState() : 'unknown';
      if (state === 'failed') {
        await repair(row, 'dead', 'Delivery failed in the queue');
      } else if (state === 'completed') {
        await repair(row, 'completed', null);
      } else if (state === 'unknown') {
        await repair(row, 'pending', 'Queue job was missing; scheduled for republish');
      }
    }
    cursor = page.at(-1).id;
  }
}
