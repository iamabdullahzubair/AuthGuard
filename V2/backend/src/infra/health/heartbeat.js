import os from 'node:os';

const HEARTBEAT_PREFIX = 'authguard:v2:heartbeat';
const HEARTBEAT_TTL_SECONDS = 45;

export function heartbeatKeyPattern(serviceName) {
  return `${HEARTBEAT_PREFIX}:${serviceName}:*`;
}

export function startHeartbeat(serviceName, redis, intervalMs = 15_000) {
  const instanceId = Buffer.from(`${os.hostname()}:${process.pid}`).toString('base64url');
  const key = `${HEARTBEAT_PREFIX}:${serviceName}:${instanceId}`;
  let stopped = false;
  let pending = Promise.resolve();

  const beat = () => {
    if (stopped || redis.status !== 'ready') return pending;
    pending = pending
      .then(() => redis.set(key, new Date().toISOString(), 'EX', HEARTBEAT_TTL_SECONDS))
      .catch((error) => {
        console.error(`[v2 heartbeat] ${serviceName} Redis update failed: ${error.message}`);
      });
    return pending;
  };

  redis.on('ready', beat);
  const timer = setInterval(() => void beat(), intervalMs);
  timer.unref();
  void beat();

  return async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    redis.off('ready', beat);
    await pending;
    if (redis.status === 'ready') await redis.del(key);
  };
}
