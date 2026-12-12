import os from 'node:os';
import { pool } from '../../db/pool.js';

const instanceId = `${os.hostname()}:${process.pid}`;

export function startHeartbeat(serviceName, intervalMs = 15_000) {
  let stopped = false;
  let pending = Promise.resolve();
  const beat = () => {
    pending = pending
      .then(() =>
        pool.query(
          `INSERT INTO service_heartbeats(service_name, instance_id, last_seen_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (service_name, instance_id)
           DO UPDATE SET last_seen_at = NOW()`,
          [serviceName, instanceId]
        )
      )
      .catch((error) => {
        console.error(`[v2 heartbeat] ${serviceName} update failed: ${error.message}`);
      });
    return pending;
  };
  const timer = setInterval(() => void beat(), intervalMs);
  timer.unref();
  void beat();

  return async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await pending;
    await pool.query(
      `DELETE FROM service_heartbeats WHERE service_name = $1 AND instance_id = $2`,
      [serviceName, instanceId]
    );
  };
}
