import { pool } from '../../db/pool.js';
import { runWithRedis } from '../../infra/redis/redisClient.js';
import { heartbeatKeyPattern } from '../../infra/health/heartbeat.js';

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

  const heartbeats = new Map();
  let heartbeatsAvailable = redis.status === 'healthy';
  if (heartbeatsAvailable) {
    try {
      await runWithRedis(async (client) => {
        const keys = [];
        let cursor = '0';
        do {
          const result = await client.scan(
            cursor,
            'MATCH',
            heartbeatKeyPattern('webhook_*'),
            'COUNT',
            100
          );
          [cursor] = result;
          keys.push(...result[1]);
        } while (cursor !== '0');

        if (!keys.length) return;
        const values = await client.mget(...keys);
        keys.forEach((key, index) => {
          const value = values[index];
          if (!value) return;
          const serviceName = key.split(':')[3];
          const current = heartbeats.get(serviceName) || { instances: 0, lastSeenAt: null };
          current.instances += 1;
          if (!current.lastSeenAt || value > current.lastSeenAt) current.lastSeenAt = value;
          heartbeats.set(serviceName, current);
        });
      });
    } catch {
      heartbeatsAvailable = false;
    }
  }
  const heartbeatStatus = (name) => {
    if (!heartbeatsAvailable) return component('unknown', 'Redis heartbeat data is unavailable');
    const row = heartbeats.get(name);
    return row
      ? component(
          'healthy',
          `${row.instances} instance${row.instances === 1 ? '' : 's'}`,
          row.lastSeenAt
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
