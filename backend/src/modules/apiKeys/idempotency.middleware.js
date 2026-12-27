import { inRequestTransaction } from '../../db/requestTransaction.js';
import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { APIResponse } from '../../common/APIResponse.js';
import { claimIdempotencyRecord, completeIdempotencyRecord } from './idempotency.repository.js';

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, stableValue(value[key])])
  );
}

function encryptResponse(text) {
  const key = Buffer.from(env.V2_ENCRYPTION_KEY || '', 'hex');
  if (key.length !== 32)
    throw new Error('V2_ENCRYPTION_KEY must be configured for idempotent API responses');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function decryptResponse(record) {
  const key = Buffer.from(env.V2_ENCRYPTION_KEY || '', 'hex');
  if (key.length !== 32) throw new Error('V2_ENCRYPTION_KEY is not configured');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(record.response_iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(record.response_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(record.response_ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export async function runIdempotent(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || !req.apiKey?.id) return next(res);
  const key = req.get('idempotency-key');
  if (!key) return next(res);
  if (Buffer.from(env.V2_ENCRYPTION_KEY || '', 'hex').length !== 32) {
    return APIResponse.error(res, {
      statusCode: 503,
      code: 'IDEMPOTENCY_NOT_CONFIGURED',
      message: 'Idempotent requests require V2_ENCRYPTION_KEY configuration.',
    });
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    return APIResponse.error(res, {
      statusCode: 400,
      code: 'INVALID_IDEMPOTENCY_KEY',
      message:
        'Idempotency-Key must be 8–128 letters, numbers, dots, underscores, colons or hyphens.',
    });
  }

  const path = `${req.baseUrl}${req.path}`;
  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ query: stableValue(req.query), body: stableValue(req.body) }))
    .digest('hex');

  const reply = await inRequestTransaction(async () => {
    const result = await claimIdempotencyRecord({
      id: crypto.randomUUID(),
      apiKeyId: req.apiKey.id,
      tenantId: req.tenant.id,
      key,
      method: req.method,
      path,
      requestHash,
    });

    if (!result.claimed) return { existing: result.record };
    // Integration controllers return APIResponse JSON. Buffer it until COMMIT succeeds.
    const buffered = {
      statusCode: 200,
      headers: {},
      set(name, value) {
        this.headers[name] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        return {
          status: this.statusCode,
          code: payload.error?.code,
          headers: { ...this.headers },
          body: JSON.stringify(payload),
        };
      },
    };
    const response = await next(buffered);
    if (!response?.body) throw new Error('Missing integration response');
    const commitOn429 = new Set(['ENROLLMENT_ATTEMPTS_EXCEEDED', 'PUSH_MFA_COOLDOWN']);
    if (
      response.status >= 500 ||
      (response.status === 429 && !commitOn429.has(response.code))
    ) {
      const { error, message } = JSON.parse(response.body);
      throw Object.assign(new Error(message), { status: response.status, code: error?.code });
    }
    await completeIdempotencyRecord({
      id: result.record.id,
      status: response.status,
      ...encryptResponse(response.body),
    });
    return response;
  });
  if ('existing' in reply) {
    const record = reply.existing;
    if (!record || record.request_hash !== requestHash) {
      return APIResponse.error(res, {
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This Idempotency-Key was already used with a different request.',
      });
    }
    if (record.state !== 'completed') {
      res.set('Retry-After', '2');
      return APIResponse.error(res, {
        statusCode: 409,
        code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
        message: 'A matching request is still processing. Retry with the same Idempotency-Key.',
      });
    }
    return res
      .status(record.response_status)
      .type('application/json')
      .send(decryptResponse(record));
  }
  if (reply.headers) {
    for (const [headerName, headerValue] of Object.entries(reply.headers)) {
      if (headerValue !== undefined) res.set(headerName, String(headerValue));
    }
  }
  return res.status(reply.status).type('application/json').send(reply.body);
}
