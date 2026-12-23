// Run on stdin inside the API container. Keep diagnostics off the public API.
import { connectRedis } from './src/infra/redis/redisClient.js';
import { getSystemHealth } from './src/modules/systemHealth/systemHealth.service.js';

await connectRedis();
const { status, components } = await getSystemHealth();
const since = Number(process.argv[2]);
const fresh = [components.webhookWorker, components.webhookRelay].every(
  (item) => Date.parse(item.lastSeenAt) >= since
);
if (status !== 'healthy' || !fresh) {
  console.error('Waiting for healthy dependencies and fresh webhook heartbeats', status);
  process.exit(1);
}
process.exit(0);
