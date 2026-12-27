import { z } from 'zod';
import { APIResponse } from '../../common/APIResponse.js';
import * as service from './webhookManagement.service.js';
import { WebhookManagementError } from './webhookManagement.service.js';

const allowedEvents = [
  'login.approved',
  'login.denied',
  'user.enrolled',
  'security.mfa_bombing_detected',
  'api_key.expiring_soon',
];
const reservedHeaders = new Set([
  'content-type',
  'user-agent',
  'x-authguard-signature',
  'x-authguard-event',
  'x-authguard-tenant',
  'x-authguard-timestamp',
  'x-authguard-event-id',
  'idempotency-key',
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
]);
const customHeadersSchema = z
  .record(
    z.string().regex(/^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$/),
    z
      .string()
      .max(2000)
      .refine((value) => !/[\r\n]/.test(value), 'Header values cannot contain newlines')
  )
  .default({})
  .superRefine((headers, context) => {
    for (const name of Object.keys(headers)) {
      if (reservedHeaders.has(name.toLowerCase())) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Header ${name} is managed by AuthGuard`,
        });
      }
    }
  });

const customQueryParamsSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(128)
      .refine((key) => !/[\r\n]/.test(key), 'Query keys cannot contain newlines'),
    z.string().max(2000)
  )
  .default({})
  .refine((params) => Object.keys(params).length <= 50, 'Use no more than 50 query parameters');

const urlSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Webhook URL must use HTTPS and cannot contain credentials');

function parse(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new WebhookManagementError(
      400,
      parsed.error.issues[0]?.message || 'Invalid request',
      'INVALID_INPUT'
    );
  }
  return parsed.data;
}

export const webhookManagementController = {
  async list(req, res) {
    return APIResponse.success(res, await service.listWebhooks(req.tenant.id));
  },

  async create(req, res) {
    const input = parse(
      z
        .object({
          url: urlSchema,
          customHeaders: customHeadersSchema,
          queryParams: customQueryParamsSchema,
          events: z
            .array(z.enum(allowedEvents))
            .min(1)
            .max(allowedEvents.length)
            .default(['login.approved', 'login.denied']),
        })
        .strict(),
      req.body
    );
    return APIResponse.success(
      res,
      await service.createWebhook({ tenantId: req.tenant.id, ...input, req }),
      {
        statusCode: 201,
        message: 'Webhook created. Copy its signing secret now; it will not be shown again.',
      }
    );
  },

  async update(req, res) {
    const input = parse(
      z
        .object({
          url: urlSchema.optional(),
          customHeaders: customHeadersSchema.optional(),
          queryParams: customQueryParamsSchema.optional(),
          events: z.array(z.enum(allowedEvents)).min(1).max(allowedEvents.length).optional(),
          isActive: z.boolean().optional(),
        })
        .strict(),
      req.body
    );
    return APIResponse.success(
      res,
      await service.updateWebhook({
        tenantId: req.tenant.id,
        webhookId: req.params.webhookId,
        input,
        req,
      })
    );
  },

  async remove(req, res) {
    await service.removeWebhook({ tenantId: req.tenant.id, webhookId: req.params.webhookId, req });
    return APIResponse.success(res, null, { message: 'Webhook deleted' });
  },

  async deliveries(req, res) {
    const isoDate = z
      .string()
      .min(1)
      .max(64)
      .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid date filter')
      .optional();
    const query = parse(
      z.object({
        webhookId: z.string().min(1).max(64).optional(),
        webhookEndpointId: z.string().min(1).max(64).optional(),
        endpointId: z.string().min(1).max(64).optional(),
        event: z.string().min(1).max(64).optional(),
        eventType: z.string().min(1).max(64).optional(),
        status: z
          .enum(['delivered', 'success', 'pending', 'retrying', 'dead', 'failed', 'skipped'])
          .optional(),
        from: isoDate,
        to: isoDate,
        limit: z.coerce.number().int().min(1).max(100).default(25),
        offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
      }),
      req.query
    );
    const normalized = {
      webhookId: query.webhookId || query.webhookEndpointId || query.endpointId,
      event: query.event || query.eventType,
      status: query.status,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    };
    return APIResponse.success(res, await service.listDeliveries(req.tenant.id, normalized));
  },

  async test(req, res) {
    const input = parse(
      z
        .object({
          data: z.record(z.string(), z.unknown()).optional(),
          sync: z.boolean().optional().default(false),
        })
        .strict(),
      req.body || {}
    );
    const result = await service.testWebhook({
      tenantId: req.tenant.id,
      webhookId: req.params.webhookId,
      ...input,
      req,
    });
    return APIResponse.success(res, result, {
      statusCode: input.sync ? 200 : 202,
      message: input.sync ? result.message : 'Test delivery queued',
    });
  },

  async retry(req, res) {
    return APIResponse.success(
      res,
      await service.retryDelivery({
        tenantId: req.tenant.id,
        deliveryId: req.params.deliveryId,
        req,
      }),
      { statusCode: 202, message: 'Delivery replay queued' }
    );
  },
};
