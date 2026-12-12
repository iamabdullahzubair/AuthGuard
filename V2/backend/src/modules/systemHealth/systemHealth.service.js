import { pool } from '../../db/pool.js';
import { runWithRedis } from '../../infra/redis/redisClient.js';

function component(status, detail = null, lastSeenAt = null) {
  return { status, detail, lastSeenAt };
}

export async function getSystemHealth() {
  const checkedAt = new Date().toISOString();
  let postgres = component('healthy');
  try {
    await pool.query('SELECT 1');
  } catch {
    postgres = component('unhealthy', 'Database query failed');
  }

  let redis = component('healthy');
  try {
    const response = await runWithRedis((client) => client.ping());
    if (response !== 'PONG')
      redis = component('unhealthy', 'Redis ping returned an unexpected response');
  } catch {
    redis = component('unhealthy', 'Redis ping failed');
  }

  let heartbeatRows = [];
  let heartbeatTableAvailable = postgres.status === 'healthy';
  if (heartbeatTableAvailable) {
    try {
      const result = await pool.query(
        `SELECT service_name, MAX(last_seen_at) AS last_seen_at, COUNT(*)::int AS instances
           FROM service_heartbeats
          WHERE last_seen_at >= NOW() - INTERVAL '45 seconds'
          GROUP BY service_name`
      );
      heartbeatRows = result.rows;
    } catch {
      heartbeatTableAvailable = false;
    }
  }
  const seen = new Map(heartbeatRows.map((row) => [row.service_name, row]));
  const heartbeatStatus = (name) => {
    if (!heartbeatTableAvailable)
      return component('unknown', 'Heartbeat migration is not available');
    const row = seen.get(name);
    return row
      ? component(
          'healthy',
          `${row.instances} instance${row.instances === 1 ? '' : 's'}`,
          row.last_seen_at
        )
      : component('unavailable', 'No active process heartbeat');
  };

  const components = {
    api: component('healthy', 'This API instance is responding'),
    postgres,
    redis,
    webhookRelay: heartbeatStatus('webhook_relay'),
    webhookWorker: heartbeatStatus('webhook_worker'),
  };
  const coreFailed = postgres.status === 'unhealthy' || redis.status === 'unhealthy';
  const backgroundUnavailable =
    components.webhookRelay.status !== 'healthy' || components.webhookWorker.status !== 'healthy';
  const status = coreFailed ? 'unhealthy' : backgroundUnavailable ? 'degraded' : 'healthy';
  const memory = process.memoryUsage();

  return {
    status,
    checkedAt,
    components,
    runtime: {
      nodeVersion: process.version,
      uptimeSeconds: Math.floor(process.uptime()),
      memoryUsageMb: Math.round(memory.rss / 1024 / 1024),
    },
  };
}
