import crypto from 'node:crypto';
import { APIResponse } from '../../common/APIResponse.js';
import { runWithRedis } from '../../infra/redis/redisClient.js';

export const WEBHOOK_TEST_RATE_LIMIT = 10;
export const WEBHOOK_TEST_WINDOW_SECONDS = 60;

const incrementWithTtl = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = tonumber(ARGV[1]) end
  return { count, ttl }
`;

function buildKey(tenantId, webhookId) {
  const hash = crypto.createHash('sha256').update(`${tenantId}:${webhookId}`).digest('hex');
  return `webhook:v2:test-rate-limit:${hash}`;
}

export function createInMemoryWindowStore() {
  const buckets = new Map();
  return function consumeInMemory(key, windowSeconds, now = Date.now()) {
    const windowMs = windowSeconds * 1000;
    const current = buckets.get(key);
    if (!current || now >= current.resetAt) {
      // Opportunistically prune expired entries if map grows
      if (buckets.size > 1000) {
        for (const [k, v] of buckets) {
          if (now >= v.resetAt) buckets.delete(k);
        }
      }
      const entry = { count: 1, resetAt: now + windowMs };
      buckets.set(key, entry);
      return { count: 1, retryAfterSeconds: windowSeconds };
    }
    current.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    return { count: current.count, retryAfterSeconds };
  };
}

async function consumeRedisWindow(key, windowSeconds) {
  const result = await runWithRedis((redis) =>
    redis.eval(incrementWithTtl, 1, key, String(windowSeconds))
  );
  return {
    count: Number(result[0]),
    retryAfterSeconds: Math.max(1, Number(result[1]) || windowSeconds),
  };
}

export function createWebhookTestRateLimiter({
  maxRequests = WEBHOOK_TEST_RATE_LIMIT,
  windowSeconds = WEBHOOK_TEST_WINDOW_SECONDS,
  consume,
} = {}) {
  const fallbackConsume = createInMemoryWindowStore();
  const consumeFn =
    consume ||
    (async (key, winSec) => {
      try {
        return await consumeRedisWindow(key, winSec);
      } catch {
        return fallbackConsume(key, winSec);
      }
    });

  return async function webhookTestRateLimit(req, res, next) {
    try {
      const tenantId = req.tenant?.id ?? 'unknown';
      const webhookId = req.params?.webhookId ?? 'unknown';
      const key = buildKey(tenantId, webhookId);
      const { count, retryAfterSeconds } = await consumeFn(key, windowSeconds);
      if (count > maxRequests) {
        res.set('Retry-After', String(retryAfterSeconds));
        return APIResponse.error(res, {
          statusCode: 429,
          code: 'RATE_LIMITED',
          message: `Too many test webhook requests. Try again in ${retryAfterSeconds}s.`,
        });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export const webhookTestRateLimit = createWebhookTestRateLimiter();
