import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

// Ensure webhookCrypto can initialize when running unit tests standalone without .env
process.env.V2_ENCRYPTION_KEY ||= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const {
  WEBHOOK_MAX_ATTEMPTS,
  buildWebhookHeaders,
  buildWebhookPayload,
  deriveDeliveryStatus,
  sanitizeResponseSnippet,
} = await import('../src/modules/webhooks/webhookDeliveryUtils.js');
const { pool } = await import('../src/db/pool.js');
const repo = await import('../src/modules/webhooks/webhookManagement.repository.js');
const { WebhookManagementError, formatDeliveryRow, testWebhook } = await import(
  '../src/modules/webhooks/webhookManagement.service.js'
);
const { createInMemoryWindowStore, createWebhookTestRateLimiter } = await import(
  '../src/modules/webhooks/webhookTestRateLimit.js'
);

test('buildWebhookPayload and buildWebhookHeaders sign raw payload and strip reserved headers', () => {
  const timestamp = '2026-12-26T12:00:00.000Z';
  const payload = buildWebhookPayload(
    {
      outboxId: 'evt-1',
      event: 'webhook.test',
      tenantId: 'tenant-a',
      data: { message: 'ping' },
    },
    timestamp
  );
  const parsed = JSON.parse(payload);
  assert.deepEqual(parsed, {
    id: 'evt-1',
    event: 'webhook.test',
    tenantId: 'tenant-a',
    timestamp,
    data: { message: 'ping' },
  });

  const secret = 'test-signing-secret';
  const headers = buildWebhookHeaders(
    {
      'X-Custom-Header': 'custom-val',
      'X-AuthGuard-Signature': 'sha256=spoofed',
      Host: 'evil.example.com',
    },
    secret,
    payload,
    'webhook.test',
    'tenant-a',
    timestamp,
    'evt-1'
  );
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  assert.equal(headers['X-AuthGuard-Signature'], `sha256=${expectedSig}`);
  assert.equal(headers['X-AuthGuard-Event'], 'webhook.test');
  assert.equal(headers['X-AuthGuard-Tenant'], 'tenant-a');
  assert.equal(headers['X-AuthGuard-Event-Id'], 'evt-1');
  assert.equal(headers['Idempotency-Key'], 'evt-1');
  assert.equal(headers['X-Custom-Header'], 'custom-val');
  assert.equal(headers.Host, undefined);
});

test('sanitizeResponseSnippet redacts secrets and truncates long bodies', () => {
  assert.equal(sanitizeResponseSnippet(null), null);
  const raw =
    '{"ok":false,"secret":"super-secret","api_key":"ak_live_123","note":"Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def","sig":"sha256=0123456789abcdef0123456789abcdef"}';
  const sanitized = sanitizeResponseSnippet(raw);
  assert.ok(!sanitized.includes('super-secret'));
  assert.ok(!sanitized.includes('ak_live_123'));
  assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!sanitized.includes('0123456789abcdef0123456789abcdef'));
  assert.ok(sanitized.includes('[REDACTED]'));

  const long = 'a'.repeat(1200);
  const truncated = sanitizeResponseSnippet(long, 100);
  assert.equal(truncated.length, 101);
  assert.ok(truncated.endsWith('…'));
});

test('deriveDeliveryStatus maps all delivery states accurately', () => {
  assert.equal(deriveDeliveryStatus({ success: true, jobStatus: 'completed' }), 'delivered');
  assert.equal(deriveDeliveryStatus({ success: false, jobStatus: 'dead' }), 'dead');
  assert.equal(deriveDeliveryStatus({ success: null, jobStatus: 'dead' }), 'dead');
  assert.equal(deriveDeliveryStatus({ success: false, jobStatus: 'retrying' }), 'retrying');
  assert.equal(deriveDeliveryStatus({ success: false, jobStatus: 'completed' }), 'failed');
  assert.equal(deriveDeliveryStatus({ success: null, jobStatus: 'completed' }), 'skipped');
  assert.equal(deriveDeliveryStatus({ success: null, jobStatus: 'pending' }), 'pending');
  assert.equal(deriveDeliveryStatus({ success: null, jobStatus: 'queued' }), 'pending');
});

test('formatDeliveryRow returns normalized fields and sanitizes response body', () => {
  const row = formatDeliveryRow({
    delivery_id: 'del-1',
    job_id: 'job-1',
    outbox_id: 'evt-1',
    webhook_id: 'hook-1',
    url: 'https://example.com/hook',
    event: 'login.approved',
    job_status: 'dead',
    job_attempts: 12,
    attempt: 12,
    response_status: 500,
    response_body: '{"error":"boom","token":"secret-tok"}',
    duration_ms: 245,
    error_code: 'Webhook returned HTTP 500',
    job_last_error: 'Webhook returned HTTP 500',
    success: false,
    queued_at: '2026-12-26T10:00:00.000Z',
    attempted_at: '2026-12-26T10:05:00.000Z',
    next_retry_at: '2026-12-26T10:10:00.000Z',
  });
  assert.equal(row.status, 'dead');
  assert.equal(row.jobId, 'job-1');
  assert.equal(row.eventId, 'evt-1');
  assert.equal(row.attempts, 12);
  assert.equal(row.maxAttempts, WEBHOOK_MAX_ATTEMPTS);
  assert.equal(row.responseStatus, 500);
  assert.equal(row.durationMs, 245);
  assert.equal(row.latencyMs, 245);
  assert.equal(row.deliveredAt, null);
  assert.equal(row.nextRetryAt, null);
  assert.ok(!row.responseBody.includes('secret-tok'));
  assert.deepEqual(row.requestMetadata, {
    method: 'POST',
    url: 'https://example.com/hook',
    event: 'login.approved',
    eventId: 'evt-1',
    customHeaderNames: [],
    queryParamNames: [],
  });
});

test('listWebhookDeliveries scopes strictly by tenant_id and applies filters', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('COUNT(*)')) return { rows: [{ total: 1 }] };
    return { rows: [{ job_id: 'job-1', webhook_id: 'hook-1' }] };
  };
  try {
    const result = await repo.listWebhookDeliveries('tenant-alpha', {
      webhookId: 'hook-1',
      event: 'webhook.test',
      status: 'dead',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.000Z',
      limit: 10,
      offset: 20,
    });
    assert.equal(result.total, 1);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.ok(call.sql.includes('event.tenant_id = $1'));
      assert.equal(call.params[0], 'tenant-alpha');
      assert.ok(call.sql.includes('job.webhook_id = $2'));
      assert.ok(call.sql.includes('event.event = $3'));
      assert.ok(call.sql.includes("job.status = 'dead'"));
      assert.ok(call.sql.includes('>= $4'));
      assert.ok(call.sql.includes('<= $5'));
    }
    assert.equal(calls[1].params.at(-2), 10);
    assert.equal(calls[1].params.at(-1), 20);
  } finally {
    pool.query = originalQuery;
  }
});

test('retryWebhookDelivery enforces tenant isolation, allows dead jobs without attempt row, and rejects active duplicates', async () => {
  const originalConnect = pool.connect;

  function mockClient(handler) {
    const queries = [];
    const client = {
      queries,
      async query(sql, params) {
        queries.push({ sql, params });
        return handler(sql, params);
      },
      release() {},
    };
    pool.connect = async () => client;
    return client;
  }

  try {
    // 1. Cross-tenant denial (query returns 0 rows because event.tenant_id != $2)
    let client = mockClient((sql) => {
      if (sql.includes('FROM webhook_delivery_jobs job')) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    });
    let res = await repo.retryWebhookDelivery({ tenantId: 'tenant-b', deliveryId: 'job-of-a' });
    assert.deepEqual(res, { kind: 'not_found' });
    assert.ok(client.queries.some((q) => q.sql.includes('event.tenant_id = $2')));

    // 2. Dead job with no tenant_webhook_deliveries row can be replayed
    client = mockClient((sql) => {
      if (sql.includes('FROM webhook_delivery_jobs job')) {
        return {
          rowCount: 1,
          rows: [
            {
              job_id: 'job-dead',
              outbox_id: 'evt-1',
              webhook_id: 'hook-1',
              job_status: 'dead',
              latest_success: null,
              is_active: true,
            },
          ],
        };
      }
      if (sql.includes('SELECT id FROM webhook_delivery_jobs')) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    });
    res = await repo.retryWebhookDelivery({ tenantId: 'tenant-a', deliveryId: 'job-dead' });
    assert.equal(res.kind, 'created');
    assert.equal(res.outboxId, 'evt-1');
    assert.equal(res.webhookId, 'hook-1');
    assert.ok(client.queries.some((q) => q.sql.includes('INSERT INTO webhook_delivery_jobs')));

    // 3. Already active retry cycle rejected
    mockClient((sql) => {
      if (sql.includes('FROM webhook_delivery_jobs job')) {
        return {
          rowCount: 1,
          rows: [
            {
              job_id: 'job-dead',
              outbox_id: 'evt-1',
              webhook_id: 'hook-1',
              job_status: 'dead',
              latest_success: false,
              is_active: true,
            },
          ],
        };
      }
      if (sql.includes('SELECT id FROM webhook_delivery_jobs')) {
        return { rowCount: 1, rows: [{ id: 'active-job' }] };
      }
      return { rowCount: 0, rows: [] };
    });
    res = await repo.retryWebhookDelivery({ tenantId: 'tenant-a', deliveryId: 'job-dead' });
    assert.deepEqual(res, { kind: 'already_active' });

    // 4. Delivered job or inactive webhook rejected
    mockClient((sql) => {
      if (sql.includes('FROM webhook_delivery_jobs job')) {
        return {
          rowCount: 1,
          rows: [
            {
              job_id: 'job-ok',
              outbox_id: 'evt-2',
              webhook_id: 'hook-1',
              job_status: 'completed',
              latest_success: true,
              is_active: true,
            },
          ],
        };
      }
      return { rowCount: 0, rows: [] };
    });
    res = await repo.retryWebhookDelivery({ tenantId: 'tenant-a', deliveryId: 'job-ok' });
    assert.deepEqual(res, { kind: 'not_retryable' });
  } finally {
    pool.connect = originalConnect;
  }
});

test('testWebhook rejects oversized payload and returns 404 for inactive or cross-tenant webhook', async () => {
  await assert.rejects(
    () =>
      testWebhook({
        tenantId: 'tenant-a',
        webhookId: 'hook-1',
        data: { blob: 'x'.repeat(17_000) },
        sync: true,
        req: {},
      }),
    (err) => err instanceof WebhookManagementError && err.status === 400
  );

  const originalConnect = pool.connect;
  pool.connect = async () => ({
    async query(sql) {
      if (sql.includes('FROM tenant_webhooks')) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
    release() {},
  });
  try {
    await assert.rejects(
      () =>
        testWebhook({
          tenantId: 'tenant-b',
          webhookId: 'hook-of-a',
          sync: true,
          req: {},
        }),
      (err) => err instanceof WebhookManagementError && err.status === 404
    );
  } finally {
    pool.connect = originalConnect;
  }
});

test('webhookTestRateLimit enforces per-tenant/webhook quota and sets Retry-After on 429', async () => {
  const store = createInMemoryWindowStore();
  const limiter = createWebhookTestRateLimiter({
    maxRequests: 2,
    windowSeconds: 60,
    consume: (key, win) => store(key, win, 1_000_000),
  });

  async function invoke(tenantId, webhookId) {
    let nextCalled = false;
    let statusCode = null;
    let body = null;
    const headers = {};
    const req = { tenant: { id: tenantId }, params: { webhookId } };
    const res = {
      set(name, value) {
        headers[name] = value;
      },
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    await limiter(req, res, () => {
      nextCalled = true;
    });
    return { nextCalled, statusCode, body, headers };
  }

  // First 2 requests for tenant-a + hook-1 allowed
  assert.equal((await invoke('tenant-a', 'hook-1')).nextCalled, true);
  assert.equal((await invoke('tenant-a', 'hook-1')).nextCalled, true);

  // 3rd request blocked with 429 + Retry-After
  const blocked = await invoke('tenant-a', 'hook-1');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.headers['Retry-After'], '60');
  assert.equal(blocked.body?.error?.code, 'RATE_LIMITED');

  // Different webhook or different tenant is isolated
  assert.equal((await invoke('tenant-a', 'hook-2')).nextCalled, true);
  assert.equal((await invoke('tenant-b', 'hook-1')).nextCalled, true);
});

test('listWebhookDeliveries pending status filter excludes retrying rows', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('COUNT(*)')) return { rows: [{ total: 0 }] };
    return { rows: [] };
  };
  try {
    await repo.listWebhookDeliveries('tenant-a', {
      status: 'pending',
      limit: 20,
      offset: 0,
    });
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.ok(call.sql.includes("('pending', 'publishing', 'queued', 'processing')"));
      assert.ok(!call.sql.includes("'retrying'"));
    }
  } finally {
    pool.query = originalQuery;
  }
});

test('recordImmediateDeliveryResult sanitizes response body before persisting', async () => {
  const originalConnect = pool.connect;
  const queries = [];
  pool.connect = async () => ({
    async query(sql, params) {
      queries.push({ sql, params });
      return { rowCount: 1, rows: [] };
    },
    release() {},
  });
  try {
    await repo.recordImmediateDeliveryResult({
      jobId: 'job-1',
      outboxId: 'evt-1',
      webhookId: 'hook-1',
      response: {
        status: 500,
        body: '{"error":"bad","secret":"raw-secret-value","auth":"Bearer abc.def.ghi"}',
        durationMs: 120,
      },
      error: new Error('Webhook returned HTTP 500'),
    });
    const insertCall = queries.find((q) => q.sql.includes('INSERT INTO tenant_webhook_deliveries'));
    assert.ok(insertCall);
    const storedBody = insertCall.params[5];
    assert.ok(!storedBody.includes('raw-secret-value'));
    assert.ok(!storedBody.includes('abc.def.ghi'));
    assert.ok(storedBody.includes('[REDACTED]'));
  } finally {
    pool.connect = originalConnect;
  }
});
