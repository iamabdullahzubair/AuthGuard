import { createRedisClient } from '../../infra/redis/redisClient.js';
import { WEBHOOK_MAX_ATTEMPTS } from './webhookDeliveryUtils.js';

export { WEBHOOK_MAX_ATTEMPTS };

export const webhookQueueName = 'authguard-webhook-delivery-v2';

export const createRedisConnection = () => createRedisClient({ bullMq: true });

export const webhookJobOptions = (deliveryId) => ({
  jobId: deliveryId,
  attempts: WEBHOOK_MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: 86_400, count: 5_000 },
  removeOnFail: { age: 604_800, count: 10_000 },
});
