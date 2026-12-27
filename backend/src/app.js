import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { APIResponse } from './common/APIResponse.js';
import { attachClientContext } from './common/clientContext.js';
import apiRoutes from './routes.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', env.V2_TRUST_PROXY_HOPS);
app.use(attachClientContext);
app.use(helmet());

const corsOrigins = new Set(
  env.V2_CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && corsOrigins.has(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type,X-API-Key');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(origin && !corsOrigins.has(origin) ? 403 : 204);
  }
  return next();
});

app.use(express.json({ limit: '1mb' }));

app.get('/api/v2/health', (_req, res) => {
  APIResponse.success(
    res,
    { service: 'AuthGuard', timestamp: new Date().toISOString() },
    { message: 'Service healthy' }
  );
});

app.use('/api/v2', apiRoutes);

app.use('/api/v2', (_req, res) => {
  APIResponse.error(res, {
    statusCode: 404,
    code: 'ENDPOINT_NOT_FOUND',
    message: 'Endpoint not found',
  });
});

app.use((error, _req, res, _next) => {
  const status =
    Number.isInteger(error.status) &&
    ((error.status >= 400 && error.status < 500) || error.status === 503)
      ? error.status
      : 500;

  if (status >= 500) {
    console.error('[v2 unhandled error]', error);
  }

  if (Number.isInteger(error.retryAfterSeconds) && error.retryAfterSeconds > 0) {
    res.set('Retry-After', String(error.retryAfterSeconds));
  }

  APIResponse.error(res, {
    statusCode: status,
    code: error.code || (status === 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_FAILED'),
    message: status === 500 ? 'Internal Server Error' : error.message,
  });
});
