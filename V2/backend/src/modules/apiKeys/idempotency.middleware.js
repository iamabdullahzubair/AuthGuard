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

export async function idempotencyMiddleware(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) || !req.apiKey?.id) return next();
  const key = req.get('idempotency-key');
  if (!key) return next();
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

  try {
    const result = await claimIdempotencyRecord({
      id: crypto.randomUUID(),
      apiKeyId: req.apiKey.id,
      tenantId: req.tenant.id,
      key,
      method: req.method,
      path,
      requestHash,
    });
    if (!result.claimed) {
      if (!result.record || result.record.request_hash !== requestHash) {
        return APIResponse.error(res, {
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This Idempotency-Key was already used with a different request.',
        });
      }
      if (result.record.state !== 'completed') {
        res.set('Retry-After', '2');
        return APIResponse.error(res, {
          statusCode: 409,
          code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
          message: 'A matching request is still processing. Retry with the same Idempotency-Key.',
        });
      }
      return res
        .status(result.record.response_status)
        .type('application/json')
        .send(decryptResponse(result.record));
    }

    res.locals.idempotencyRecordId = result.record.id;
    const sendJson = res.json.bind(res);
    let responseStarted = false;
    res.json = (payload) => {
      if (responseStarted) return res;
      responseStarted = true;
      const encrypted = encryptResponse(JSON.stringify(payload));
      completeIdempotencyRecord({
        id: result.record.id,
        status: res.statusCode,
        ...encrypted,
      })
        .then(() => sendJson(payload))
        .catch((error) => {
          console.error('[v2 idempotency] response could not be persisted', error.message);
          sendJson(payload);
        });
      return res;
    };
    return next();
  } catch (error) {
    return next(error);
  }
}
