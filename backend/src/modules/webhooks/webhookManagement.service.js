import crypto from 'node:crypto';
import { auditRequest } from '../audit/audit.service.js';
import { decryptWebhookValue, encryptWebhookValue } from './webhookCrypto.js';
import {
  WEBHOOK_MAX_ATTEMPTS,
  buildWebhookHeaders,
  buildWebhookPayload,
  deriveDeliveryStatus,
  sanitizeResponseSnippet,
} from './webhookDeliveryUtils.js';
import * as repo from './webhookManagement.repository.js';
import { postWebhook } from './webhookTransport.js';

export class WebhookManagementError extends Error {
  constructor(status, message, code = 'WEBHOOK_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const readCustomHeaders = (row) =>
  JSON.parse(
    decryptWebhookValue({
      ciphertext: row.custom_headers_ciphertext,
      iv: row.custom_headers_iv,
      tag: row.custom_headers_tag,
    })
  );

const readQueryParams = (row) => {
  if (!row.custom_query_ciphertext) return {};
  return JSON.parse(
    decryptWebhookValue({
      ciphertext: row.custom_query_ciphertext,
      iv: row.custom_query_iv,
      tag: row.custom_query_tag,
    })
  );
};

export async function listWebhooks(tenantId) {
  const rows = await repo.listWebhookEndpoints(tenantId);
  return {
    webhooks: rows.map((row) => ({
      id: row.id,
      url: row.url,
      customHeaderNames: Object.keys(readCustomHeaders(row)),
      queryParamNames: Object.keys(readQueryParams(row)),
      events: row.events,
      isActive: row.is_active,
      deliveryCount: row.delivery_count,
      lastDeliveryAt: row.last_delivery_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  };
}

export async function createWebhook({ tenantId, url, customHeaders, queryParams, events, req }) {
  const secretValue = crypto.randomBytes(32).toString('base64url');
  const id = crypto.randomUUID();
  await repo.insertWebhook({
    tenantId,
    id,
    url,
    secret: encryptWebhookValue(secretValue),
    customHeaders: encryptWebhookValue(JSON.stringify(customHeaders)),
    queryParams: encryptWebhookValue(JSON.stringify(queryParams)),
    events,
  });
  await auditRequest(req, {
    event: 'TENANT_WEBHOOK_CREATED',
    tenantId,
    metadata: {
      webhookId: id,
      url,
      events,
      customHeaderNames: Object.keys(customHeaders),
      queryParamNames: Object.keys(queryParams),
    },
  });
  return {
    webhook: {
      id,
      url,
      customHeaderNames: Object.keys(customHeaders),
      queryParamNames: Object.keys(queryParams),
      events,
      isActive: true,
    },
    secret: secretValue,
  };
}

export async function updateWebhook({ tenantId, webhookId, input, req }) {
  const changes = {};
  if (input.url !== undefined) changes.url = input.url;
  if (input.events !== undefined) changes.events = input.events;
  if (input.isActive !== undefined) changes.isActive = input.isActive;
  if (input.customHeaders !== undefined) {
    const encrypted = encryptWebhookValue(JSON.stringify(input.customHeaders));
    changes.customHeadersCiphertext = encrypted.ciphertext;
    changes.customHeadersIv = encrypted.iv;
    changes.customHeadersTag = encrypted.tag;
  }
  if (input.queryParams !== undefined) {
    const encrypted = encryptWebhookValue(JSON.stringify(input.queryParams));
    changes.customQueryCiphertext = encrypted.ciphertext;
    changes.customQueryIv = encrypted.iv;
    changes.customQueryTag = encrypted.tag;
  }
  if (!Object.keys(changes).length)
    throw new WebhookManagementError(400, 'Provide a webhook setting to update', 'EMPTY_UPDATE');
  const row = await repo.updateWebhook({ tenantId, webhookId, changes });
  if (!row) throw new WebhookManagementError(404, 'Webhook not found', 'WEBHOOK_NOT_FOUND');
  await auditRequest(req, {
    event: 'TENANT_WEBHOOK_UPDATED',
    tenantId,
    metadata: { webhookId, fields: Object.keys(input) },
  });
  return {
    webhook: {
      id: row.id,
      url: row.url,
      customHeaderNames: Object.keys(readCustomHeaders(row)),
      queryParamNames: Object.keys(readQueryParams(row)),
      events: row.events,
      isActive: row.is_active,
      updatedAt: row.updated_at,
    },
  };
}

export async function removeWebhook({ tenantId, webhookId, req }) {
  if (!(await repo.deleteWebhook(tenantId, webhookId))) {
    throw new WebhookManagementError(404, 'Webhook not found', 'WEBHOOK_NOT_FOUND');
  }
  await auditRequest(req, { event: 'TENANT_WEBHOOK_DELETED', tenantId, metadata: { webhookId } });
}

export function formatDeliveryRow(row) {
  const status = deriveDeliveryStatus({ success: row.success, jobStatus: row.job_status });
  const customHeaderNames = row.custom_headers_ciphertext
    ? Object.keys(readCustomHeaders(row))
    : [];
  const queryParamNames = row.custom_query_ciphertext ? Object.keys(readQueryParams(row)) : [];
  const attempts = row.job_attempts ?? row.attempt ?? 0;
  const durationMs = row.duration_ms ?? null;
  const error = row.error_code ?? row.job_last_error ?? null;
  const nextRetryAt = ['pending', 'publishing', 'queued', 'processing', 'retrying'].includes(
    row.job_status
  )
    ? (row.next_retry_at ?? null)
    : null;

  return {
    id: row.delivery_id ?? null,
    jobId: row.job_id,
    eventId: row.outbox_id ?? null,
    webhookId: row.webhook_id,
    url: row.url,
    event: row.event,
    status,
    jobStatus: row.job_status,
    attempt: row.attempt ?? null,
    attempts,
    maxAttempts: WEBHOOK_MAX_ATTEMPTS,
    responseStatus: row.response_status ?? null,
    responseBody: sanitizeResponseSnippet(row.response_body),
    durationMs,
    latencyMs: durationMs,
    error,
    lastError: row.job_last_error ?? row.error_code ?? null,
    createdAt: row.queued_at,
    queuedAt: row.queued_at,
    lastAttemptAt: row.attempted_at ?? null,
    attemptedAt: row.attempted_at ?? null,
    nextRetryAt,
    deliveredAt: row.success === true ? (row.attempted_at ?? null) : null,
    requestMetadata: {
      method: 'POST',
      url: row.url,
      event: row.event,
      eventId: row.outbox_id ?? null,
      customHeaderNames,
      queryParamNames,
    },
  };
}

export async function listDeliveries(tenantId, filters) {
  const result = await repo.listWebhookDeliveries(tenantId, filters);
  return {
    deliveries: result.deliveries.map(formatDeliveryRow),
    pagination: {
      total: result.total,
      limit: filters.limit,
      offset: filters.offset,
      hasMore: filters.offset + result.deliveries.length < result.total,
    },
  };
}

export async function testWebhook({ tenantId, webhookId, data, sync = false, req }) {
  const testData = data || {
    message: 'AuthGuard webhook test',
    timestamp: new Date().toISOString(),
  };
  if (Buffer.byteLength(JSON.stringify(testData), 'utf8') > 16_384) {
    throw new WebhookManagementError(400, 'Test payload cannot exceed 16 KB', 'PAYLOAD_TOO_LARGE');
  }
  const job = await repo.createTestDelivery({
    tenantId,
    webhookId,
    data: testData,
    immediate: sync,
  });
  if (!job) throw new WebhookManagementError(404, 'Active webhook not found', 'WEBHOOK_NOT_FOUND');

  if (!sync) {
    await auditRequest(req, {
      event: 'TENANT_WEBHOOK_TEST_QUEUED',
      tenantId,
      metadata: { webhookId, deliveryJobId: job.id },
    });
    return { deliveryJobId: job.id, eventId: job.outboxId, status: 'queued' };
  }

  const hook = job.webhook;
  const startedAt = Date.now();
  let response = null;
  let error = null;
  try {
    const secret = decryptWebhookValue({
      ciphertext: hook.secret_ciphertext,
      iv: hook.secret_iv,
      tag: hook.secret_tag,
    });
    const customHeaders = readCustomHeaders(hook);
    const queryParams = readQueryParams(hook);
    const timestamp = new Date().toISOString();
    const payload = buildWebhookPayload(
      { outboxId: job.outboxId, event: 'webhook.test', tenantId, data: testData },
      timestamp
    );
    const headers = buildWebhookHeaders(
      customHeaders,
      secret,
      payload,
      'webhook.test',
      tenantId,
      timestamp,
      job.outboxId
    );
    response = await postWebhook(hook.url, headers, payload, queryParams);
    response.durationMs = Date.now() - startedAt;
    if (!response.ok) {
      error = new Error(`Webhook returned HTTP ${response.status}`);
    }
  } catch (caught) {
    error = caught instanceof Error ? caught : new Error(String(caught));
    response ??= { durationMs: Date.now() - startedAt };
  }

  const deliveryId = await repo.recordImmediateDeliveryResult({
    jobId: job.id,
    outboxId: job.outboxId,
    webhookId,
    response,
    error,
  });

  await auditRequest(req, {
    event: 'TENANT_WEBHOOK_TEST_SENT',
    tenantId,
    metadata: {
      webhookId,
      deliveryJobId: job.id,
      deliveryId,
      status: error ? 'failed' : 'delivered',
      responseStatus: response?.status ?? null,
      durationMs: response?.durationMs ?? null,
    },
  });

  return {
    deliveryJobId: job.id,
    deliveryId,
    eventId: job.outboxId,
    status: error ? 'failed' : 'delivered',
    responseStatus: response?.status ?? null,
    httpStatus: response?.status ?? null,
    durationMs: response?.durationMs ?? null,
    latencyMs: response?.durationMs ?? null,
    responseBody: sanitizeResponseSnippet(response?.body),
    error: error ? error.message.slice(0, 200) : null,
    message: error
      ? `Test delivery failed (${response?.status ? `HTTP ${response.status}` : error.message})`
      : `Test event delivered (HTTP ${response?.status} in ${response?.durationMs} ms)`,
  };
}

export async function retryDelivery({ tenantId, deliveryId, req }) {
  const result = await repo.retryWebhookDelivery({ tenantId, deliveryId });
  if (result.kind === 'not_found')
    throw new WebhookManagementError(
      404,
      'Failed webhook delivery not found',
      'DELIVERY_NOT_FOUND'
    );
  if (result.kind === 'not_retryable')
    throw new WebhookManagementError(
      409,
      'Only failed or dead deliveries to active webhooks can be replayed',
      'DELIVERY_NOT_RETRYABLE'
    );
  if (result.kind === 'already_active')
    throw new WebhookManagementError(
      409,
      'A delivery attempt is already active',
      'DELIVERY_IN_PROGRESS'
    );
  await auditRequest(req, {
    event: 'TENANT_WEBHOOK_DELIVERY_RETRIED',
    tenantId,
    metadata: {
      deliveryId,
      deliveryJobId: result.id,
      outboxId: result.outboxId,
      webhookId: result.webhookId,
    },
  });
  return { deliveryJobId: result.id, status: 'queued' };
}
