import crypto from 'node:crypto';

export const WEBHOOK_MAX_ATTEMPTS = 12;

export const RESERVED_WEBHOOK_HEADERS = new Set([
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

export function buildWebhookHeaders(
  customHeaders,
  secret,
  payload,
  event,
  tenantId,
  timestamp,
  eventId
) {
  const safeCustomHeaders = Object.fromEntries(
    Object.entries(customHeaders || {}).filter(
      ([name]) => !RESERVED_WEBHOOK_HEADERS.has(name.toLowerCase())
    )
  );
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return {
    ...safeCustomHeaders,
    'Content-Type': 'application/json',
    'User-Agent': 'AuthGuard-Webhook-Dispatcher/2.0',
    'X-AuthGuard-Signature': `sha256=${signature}`,
    'X-AuthGuard-Event': event,
    'X-AuthGuard-Tenant': tenantId,
    'X-AuthGuard-Timestamp': timestamp,
    'X-AuthGuard-Event-Id': eventId,
    'Idempotency-Key': eventId,
  };
}

export function buildWebhookPayload({ outboxId, event, tenantId, data }, timestamp) {
  return JSON.stringify({
    id: outboxId,
    event,
    tenantId,
    timestamp,
    data,
  });
}

const SECRET_VALUE_PATTERNS = [
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]'],
  [/(Basic\s+)[A-Za-z0-9+/=]+/gi, '$1[REDACTED]'],
  [/(sha256=)[a-f0-9]{16,}/gi, '$1[REDACTED]'],
  [
    /("(?:secret|password|token|access_token|refresh_token|api_?key|authorization|x-authguard-signature|signing_?secret)"\s*:\s*")[^"]*(")/gi,
    '$1[REDACTED]$2',
  ],
  [
    /(\b(?:secret|password|token|access_token|refresh_token|api_?key|signing_?secret)=)[^&\s"']+/gi,
    '$1[REDACTED]',
  ],
];

export function sanitizeResponseSnippet(body, limit = 1024) {
  if (body == null) return null;
  let text = String(body);
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function deriveDeliveryStatus({ success, jobStatus }) {
  if (success === true) return 'delivered';
  if (jobStatus === 'dead') return 'dead';
  if (jobStatus === 'retrying') return 'retrying';
  if (success === false && jobStatus === 'completed') return 'failed';
  if (jobStatus === 'completed') return 'skipped';
  return 'pending';
}
