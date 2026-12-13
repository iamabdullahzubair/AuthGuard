import { Router } from 'express';
import { z } from 'zod';
import { APIResponse } from '../../common/APIResponse.js';
import { requireTenantOwner } from '../auth/auth.middleware.js';
import {
  createApiKey,
  deleteRevokedApiKey,
  listApiKeys,
  revokeApiKey,
  ApiKeyError,
} from './apiKeys.service.js';

const router = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});

function parse(schema, value) {
  const out = schema.safeParse(value);
  if (!out.success) {
    throw new ApiKeyError(400, out.error.issues[0]?.message || 'Invalid request');
  }
  return out.data;
}

router.use(requireTenantOwner);

router.get(
  '/',
  wrap(async (req, res) => {
    const filters = parse(
      z.object({
        search: z.string().trim().max(120).default(''),
        status: z.enum(['all', 'active', 'revoked']).default('all'),
        environment: z.enum(['all', 'live', 'test']).default('all'),
      }),
      req.query
    );
    return APIResponse.success(res, await listApiKeys(req.tenant.id, filters));
  })
);

router.post(
  '/',
  wrap(async (req, res) => {
    const { name, environment } = parse(
      z.object({
        name: z.string().trim().min(2).max(80),
        environment: z.enum(['live', 'test']).default('live'),
      }),
      req.body
    );

    return APIResponse.success(
      res,
      await createApiKey({ tenantId: req.tenant.id, name, environment, req }),
      {
        statusCode: 201,
        message: 'API key created. Copy it now; it will not be shown again.',
      }
    );
  })
);

router.delete(
  '/:keyId/permanent',
  wrap(async (req, res) => {
    return APIResponse.success(
      res,
      await deleteRevokedApiKey({
        tenantId: req.tenant.id,
        keyId: req.params.keyId,
        req,
      }),
      { message: 'Revoked API key history deleted' }
    );
  })
);

router.delete(
  '/:keyId',
  wrap(async (req, res) => {
    return APIResponse.success(
      res,
      await revokeApiKey({
        tenantId: req.tenant.id,
        keyId: req.params.keyId,
        req,
      }),
      { message: 'API key revoked' }
    );
  })
);

export default router;
