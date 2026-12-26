import { AsyncLocalStorage } from 'node:async_hooks';
import { pool } from './pool.js';

const requests = new AsyncLocalStorage();
export const requestDb = () => requests.getStore()?.client ?? pool;

// Best-effort side effects must never run for an aborted transaction or a replay.
export function deferUntilCommit(callback) {
  const request = requests.getStore();
  if (!request) return false;
  request.callbacks.push(callback);
  return true;
}

export async function inRequestTransaction(work) {
  const active = requests.getStore();
  if (active) return work(active.client);
  const client = await pool.connect();
  const callbacks = [];
  let result;
  try {
    await client.query('BEGIN');
    result = await requests.run({ client, callbacks }, () => work(client));
    const commit = await client.query('COMMIT');
    if (commit.command !== 'COMMIT') throw new Error('Request transaction aborted');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  for (const callback of callbacks) {
    Promise.resolve()
      .then(callback)
      .catch(() => {
        console.error('[v2 integration] post-commit action failed');
      });
  }
  return result;
}

// Existing repository operations own their transaction outside a keyed request.
// Inside one, a local rollback must leave the outer claim transaction intact.
export async function beginOperation() {
  const parent = requests.getStore()?.client;
  const client = parent ?? (await pool.connect());
  try {
    await client.query(parent ? 'SAVEPOINT domain_operation' : 'BEGIN');
  } catch (error) {
    if (!parent) client.release(error);
    throw error;
  }
  return {
    client,
    commit: () => client.query(parent ? 'RELEASE SAVEPOINT domain_operation' : 'COMMIT'),
    rollback: () => client.query(parent ? 'ROLLBACK TO SAVEPOINT domain_operation' : 'ROLLBACK'),
    release: () => {
      if (!parent) client.release();
    },
  };
}
