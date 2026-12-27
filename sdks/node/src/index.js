import crypto from 'node:crypto';

const DEFAULT_TIMEOUT_MS = 10_000;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH']);
const SIGNATURE_HEX_PATTERN = /^[a-f0-9]{64}$/i;

export class AuthGuardError extends Error {
  constructor({
    message,
    status = 0,
    code = 'REQUEST_FAILED',
    retryAfterSeconds = null,
    requestId = null,
    details = undefined,
    cause = undefined,
  }) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'AuthGuardError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.requestId = requestId;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function normalizeBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new TypeError('baseUrl must be a non-empty URL string');
  }
  let parsed;
  try {
    parsed = new URL(baseUrl.trim());
  } catch (err) {
    throw new TypeError(`Invalid baseUrl: ${baseUrl}`, { cause: err });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError('baseUrl must use http:// or https://');
  }
  // Remove trailing slashes so path joining never produces double slashes.
  return parsed.toString().replace(/\/+$/, '');
}

function parseRetryAfterSeconds(headerValue) {
  if (!headerValue) return null;
  const trimmed = String(headerValue).trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diffSeconds = Math.ceil((dateMs - Date.now()) / 1000);
    return diffSeconds > 0 ? diffSeconds : 0;
  }
  return null;
}

function requireNonEmptyString(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function encodeSegment(value, name) {
  const segment = requireNonEmptyString(value, name);
  if (segment === '.' || segment === '..') {
    throw new TypeError(`${name} cannot be '.' or '..'`);
  }
  return encodeURIComponent(segment);
}

function parseTimestampMs(timestamp) {
  if (timestamp instanceof Date) {
    const ms = timestamp.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) {
    // Support both Unix seconds and Unix milliseconds.
    return timestamp < 1e12 ? timestamp * 1000 : timestamp;
  }
  if (typeof timestamp === 'string' && timestamp.trim()) {
    const trimmed = timestamp.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      return numeric < 1e12 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Verify an AuthGuard webhook signature in constant time.
 *
 * Matches backend `buildWebhookHeaders`:
 *   X-AuthGuard-Signature: sha256=<hex HMAC-SHA256(secret, rawPayload)>
 *
 * @param {object} params
 * @param {string|Buffer|Uint8Array} params.payload Raw request body bytes or UTF-8 string.
 * @param {string} params.signature Value of the `X-AuthGuard-Signature` header.
 * @param {string} params.secret Webhook endpoint signing secret.
 * @param {string|number|Date} [params.timestamp] Optional `X-AuthGuard-Timestamp` header value.
 * @param {number} [params.toleranceSeconds] Optional replay-window tolerance in seconds.
 * @param {number} [params.nowMs] Optional override for current epoch ms (for testing).
 * @returns {boolean}
 */
export function verifyWebhookSignature({
  payload,
  signature,
  secret,
  timestamp,
  toleranceSeconds,
  nowMs = Date.now(),
} = {}) {
  if (typeof secret !== 'string' || !secret) return false;
  if (typeof signature !== 'string' || !signature.trim()) return false;
  if (payload === null || payload === undefined) return false;

  if (toleranceSeconds !== undefined) {
    if (
      typeof toleranceSeconds !== 'number' ||
      !Number.isFinite(toleranceSeconds) ||
      toleranceSeconds < 0
    ) {
      return false;
    }
    if (timestamp === undefined || timestamp === null || timestamp === '') return false;
    const tsMs = parseTimestampMs(timestamp);
    if (tsMs === null || !Number.isFinite(nowMs)) return false;
    if (Math.abs(nowMs - tsMs) > toleranceSeconds * 1000) return false;
  }

  const trimmedSig = signature.trim();
  const providedHex = trimmedSig.startsWith('sha256=')
    ? trimmedSig.slice('sha256='.length)
    : trimmedSig;

  if (!SIGNATURE_HEX_PATTERN.test(providedHex)) return false;

  const payloadBuffer = Buffer.isBuffer(payload)
    ? payload
    : payload instanceof Uint8Array
      ? Buffer.from(payload)
      : Buffer.from(String(payload), 'utf8');

  const expectedHex = crypto.createHmac('sha256', secret).update(payloadBuffer).digest('hex');

  const expectedBytes = Buffer.from(expectedHex, 'hex');
  const providedBytes = Buffer.from(providedHex.toLowerCase(), 'hex');

  if (expectedBytes.length !== providedBytes.length) return false;
  return crypto.timingSafeEqual(expectedBytes, providedBytes);
}

export class AuthGuardClient {
  /**
   * @param {object} config
   * @param {string} config.apiKey Tenant API key (sent via `X-API-Key`).
   * @param {string} config.baseUrl Base URL of the AuthGuard API (e.g. `https://api.example.com`).
   * @param {number} [config.timeoutMs=10000] Request timeout in milliseconds.
   * @param {typeof fetch} [config.fetch] Optional custom fetch implementation.
   */
  constructor({ apiKey, baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, fetch: fetchImpl } = {}) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new TypeError('apiKey must be a non-empty string');
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError('timeoutMs must be a positive number');
    }
    this.apiKey = apiKey.trim();
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.timeoutMs = timeoutMs;
    this._fetch = fetchImpl ?? globalThis.fetch;
    if (typeof this._fetch !== 'function') {
      throw new TypeError('A fetch implementation is required (Node >= 20 provides global fetch)');
    }
  }

  async request(method, path, { query, body, idempotencyKey, timeoutMs } = {}) {
    const upperMethod = method.toUpperCase();
    const url = new URL(`${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers = {
      'X-API-Key': this.apiKey,
      Accept: 'application/json',
    };

    if (MUTATING_METHODS.has(upperMethod)) {
      headers['Idempotency-Key'] = idempotencyKey || crypto.randomUUID();
    } else if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    const hasBody = body !== undefined;
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }

    const effectiveTimeoutMs = timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

    let response;
    try {
      response = await this._fetch(url.toString(), {
        method: upperMethod,
        headers,
        body: hasBody ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new AuthGuardError({
          message: `AuthGuard request timed out after ${effectiveTimeoutMs}ms`,
          status: 0,
          code: 'REQUEST_TIMEOUT',
          cause: err,
        });
      }
      throw new AuthGuardError({
        message: err?.message || 'AuthGuard network request failed',
        status: 0,
        code: 'NETWORK_ERROR',
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    const requestId = response.headers?.get?.('x-request-id') ?? null;
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('retry-after'))
        : null;

    const rawText = await response.text();
    let payload = null;
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const errorCode =
        payload?.error?.code || (response.status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED');
      const errorMessage =
        payload?.message ||
        response.statusText ||
        `AuthGuard request failed with status ${response.status}`;
      throw new AuthGuardError({
        message: errorMessage,
        status: response.status,
        code: errorCode,
        retryAfterSeconds,
        requestId,
        details: payload?.error?.details,
      });
    }

    return payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
  }

  // --- Users & Enrollment ---

  createUser({ email, externalId } = {}, options = {}) {
    const body = { email };
    if (externalId !== undefined) body.externalId = externalId;
    return this.request('POST', '/api/v2/integration/users', { ...options, body });
  }

  getUserStatus(query = {}, options = {}) {
    return this.request('GET', '/api/v2/integration/users/status', { ...options, query });
  }

  listDevices(userId, options = {}) {
    return this.request(
      'GET',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/devices`,
      options
    );
  }

  startEnrollment(userId, { mode } = {}, options = {}) {
    const body = mode !== undefined ? { mode } : {};
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/enrollments`,
      { ...options, body }
    );
  }

  verifyEnrollment(userId, { enrollmentId, code }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/enrollments/verify`,
      { ...options, body: { enrollmentId, code } }
    );
  }

  verifyTotp(userId, { code }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/totp/verify`,
      { ...options, body: { code } }
    );
  }

  // --- Push Login Challenges ---

  createPushChallenge(userId, { verificationMode, endUserContext } = {}, options = {}) {
    const body = {};
    if (verificationMode !== undefined) body.verificationMode = verificationMode;
    if (endUserContext !== undefined) body.endUserContext = endUserContext;
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/push-login-challenges`,
      { ...options, body }
    );
  }

  pollPushChallenge(challengeId, { challengeToken }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/push-login-challenges/${encodeSegment(challengeId, 'challengeId')}/poll`,
      { ...options, body: { challenge_token: challengeToken } }
    );
  }

  // --- Recovery Codes ---

  verifyRecoveryCode(userId, { code }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/recovery-codes/verify`,
      { ...options, body: { code } }
    );
  }

  // --- Trusted Devices ---

  issueTrustedDevice(userId, { deviceLabel } = {}, options = {}) {
    const body = deviceLabel !== undefined ? { deviceLabel } : {};
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/trusted-devices`,
      { ...options, body }
    );
  }

  verifyTrustedDevice(userId, { deviceToken }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/trusted-devices/verify`,
      { ...options, body: { deviceToken } }
    );
  }

  revokeTrustedDevice(userId, deviceId, options = {}) {
    return this.request(
      'DELETE',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/trusted-devices/${encodeSegment(deviceId, 'deviceId')}`,
      options
    );
  }

  // --- Passkeys (WebAuthn) ---

  getPasskeyRegistrationOptions(userId, { rpId, origin, rpName }, options = {}) {
    const body = { rpId, origin };
    if (rpName !== undefined) body.rpName = rpName;
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/passkeys/register/options`,
      { ...options, body }
    );
  }

  verifyPasskeyRegistration(
    userId,
    { challengeId, response, deviceLabel, requireUserVerification },
    options = {}
  ) {
    const body = { challengeId, response };
    if (deviceLabel !== undefined) body.deviceLabel = deviceLabel;
    if (requireUserVerification !== undefined) {
      body.requireUserVerification = requireUserVerification;
    }
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/passkeys/register/verify`,
      { ...options, body }
    );
  }

  getPasskeyAuthenticationOptions(userId, { rpId, origin }, options = {}) {
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/passkeys/authenticate/options`,
      { ...options, body: { rpId, origin } }
    );
  }

  verifyPasskeyAuthentication(
    userId,
    { challengeId, response, requireUserVerification },
    options = {}
  ) {
    const body = { challengeId, response };
    if (requireUserVerification !== undefined) {
      body.requireUserVerification = requireUserVerification;
    }
    return this.request(
      'POST',
      `/api/v2/integration/users/${encodeSegment(userId, 'userId')}/passkeys/authenticate/verify`,
      { ...options, body }
    );
  }
}
