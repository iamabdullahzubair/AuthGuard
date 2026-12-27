import { Router } from 'express';
import { z } from 'zod';
import { APIResponse } from '../../common/APIResponse.js';
import { requireTenantOwner } from '../auth/auth.middleware.js';
import {
  createApiKey,
  deleteRevokedApiKey,
  listApiKeys,
  notifyExpiringApiKeys,
  rotateApiKey,
  revokeApiKey,
  updateApiKey,
  ApiKeyError,
} from './apiKeys.service.js';
import { API_KEY_SCOPES, DEFAULT_API_KEY_SCOPES } from './apiKeyScopes.js';
import { DEFAULT_EXPIRY_WARNING_DAYS, MAX_IP_ALLOWLIST_ENTRIES } from './ipAllowlist.js';

const router = Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  return next();
});

function parse(schema, value, code = 'API_KEY_ERROR') {
  const out = schema.safeParse(value);
  if (!out.success) {
    throw new ApiKeyError(400, out.error.issues[0]?.message || 'Invalid request', code);
  }
  return out.data;
}

const keyIdSchema = z.string().uuid('Invalid API key ID');

router.use(requireTenantOwner);

router.get(
  '/',
  wrap(async (req, res) => {
    const filters = parse(
      z.object({
        search: z.string().trim().max(120).default(''),
        status: z.enum(['all', 'active', 'revoked', 'expired']).default('all'),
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
    const { name, environment, scopes, expiresInDays, ipAllowlist } = parse(
      z.object({
        name: z.string().trim().min(2).max(80),
        environment: z.enum(['live', 'test']).default('live'),
        scopes: z
          .array(z.string().refine((scope) => API_KEY_SCOPES.includes(scope)))
          .min(1)
          .max(API_KEY_SCOPES.length)
          .default(DEFAULT_API_KEY_SCOPES),
        expiresInDays: z
          .union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)])
          .default(365),
        ipAllowlist: z.array(z.string()).max(MAX_IP_ALLOWLIST_ENTRIES).default([]),
      }),
      req.body
    );

    return APIResponse.success(
      res,
      await createApiKey({
        tenantId: req.tenant.id,
        name,
        environment,
        scopes,
        expiresInDays,
        ipAllowlist,
        req,
      }),
      {
        statusCode: 201,
        message: 'API key created. Copy it now; it will not be shown again.',
      }
    );
  })
);

router.post(
  '/check-expiry-reminders',
  wrap(async (req, res) => {
    const { warningDays } = parse(
      z.object({
        warningDays: z.number().int().min(1).max(30).default(DEFAULT_EXPIRY_WARNING_DAYS),
      }),
      req.body || {}
    );
    return APIResponse.success(
      res,
      await notifyExpiringApiKeys({
        tenantId: req.tenant.id,
        warningDays,
        req,
      }),
      { message: 'Expiry reminder check completed' }
    );
  })
);

router.patch(
  '/:keyId',
  wrap(async (req, res) => {
    const keyId = parse(keyIdSchema, req.params.keyId, 'VALIDATION_ERROR');
    const { ipAllowlist, expiresInDays } = parse(
      z
        .object({
          ipAllowlist: z.array(z.string()).max(MAX_IP_ALLOWLIST_ENTRIES).optional(),
          expiresInDays: z
            .union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)])
            .optional(),
        })
        .refine(
          (data) => data.ipAllowlist !== undefined || data.expiresInDays !== undefined,
          'Provide at least one field to update'
        ),
      req.body || {}
    );
    return APIResponse.success(
      res,
      await updateApiKey({
        tenantId: req.tenant.id,
        keyId,
        ipAllowlist,
        expiresInDays,
        req,
      }),
      { message: 'API key updated' }
    );
  })
);

router.patch(
  '/:keyId/ip-allowlist',
  wrap(async (req, res) => {
    const keyId = parse(keyIdSchema, req.params.keyId, 'VALIDATION_ERROR');
    const { ipAllowlist } = parse(
      z.object({
        ipAllowlist: z.array(z.string()).max(MAX_IP_ALLOWLIST_ENTRIES),
      }),
      req.body || {}
    );
    return APIResponse.success(
      res,
      await updateApiKey({
        tenantId: req.tenant.id,
        keyId,
        ipAllowlist,
        req,
      }),
      { message: 'API key IP allowlist updated' }
    );
  })
);

router.post(
  '/:keyId/rotate',
  wrap(async (req, res) => {
    const { gracePeriodHours, expiresInDays } = parse(
      z.object({
        gracePeriodHours: z.number().int().min(0).max(168).default(24),
        expiresInDays: z
          .union([z.literal(30), z.literal(90), z.literal(180), z.literal(365)])
          .default(365),
      }),
      req.body || {}
    );
    return APIResponse.success(
      res,
      await rotateApiKey({
        tenantId: req.tenant.id,
        keyId: req.params.keyId,
        gracePeriodHours,
        expiresInDays,
        req,
      }),
      { statusCode: 201, message: 'API key rotated. Copy the replacement secret now.' }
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
