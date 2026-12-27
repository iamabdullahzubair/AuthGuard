import crypto from 'node:crypto';
import { auditRequest } from '../audit/audit.service.js';
import { DEFAULT_API_KEY_SCOPES } from './apiKeyScopes.js';
import {
  DEFAULT_EXPIRY_WARNING_DAYS,
  getApiKeyExpiryStatus,
  validateIpAllowlist,
} from './ipAllowlist.js';
import * as repo from './apiKeys.repository.js';

export class ApiKeyError extends Error {
  constructor(status, message, code = 'API_KEY_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const createSecret = (environment) =>
  `agv2_${environment}_${crypto.randomBytes(32).toString('base64url')}`;

function expirationFromDays(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

function normalizeAllowlistOrThrow(entries) {
  try {
    return validateIpAllowlist(entries);
  } catch (error) {
    throw new ApiKeyError(400, error.message, 'INVALID_IP_ALLOWLIST');
  }
}

function decorateApiKey(key, now = new Date()) {
  const { status, daysRemaining } = getApiKeyExpiryStatus(
    key.expires_at,
    now,
    DEFAULT_EXPIRY_WARNING_DAYS
  );
  const allowlist = Array.isArray(key.ip_allowlist) ? key.ip_allowlist : [];
  return {
    ...key,
    ip_allowlist: allowlist,
    ipAllowlist: allowlist,
    expiryStatus: status,
    daysUntilExpiry: daysRemaining,
  };
}

export async function createApiKey({
  tenantId,
  name,
  environment = 'live',
  scopes = DEFAULT_API_KEY_SCOPES,
  expiresInDays = 365,
  ipAllowlist = [],
  req,
}) {
  const normalizedAllowlist = normalizeAllowlistOrThrow(ipAllowlist);
  const secret = createSecret(environment);
  const prefix = secret.slice(0, 16);
  const expiresAt = expirationFromDays(expiresInDays);
  const key = await repo.insertApiKey({
    tenantId,
    name: name.trim(),
    prefix,
    environment,
    scopes,
    expiresAt,
    ipAllowlist: normalizedAllowlist,
    hash: crypto.createHash('sha256').update(secret).digest('hex'),
  });

  await auditRequest(req, {
    event: 'TENANT_API_KEY_CREATED',
    tenantId,
    metadata: {
      apiKeyId: key.id,
      name: key.name,
      prefix,
      environment,
      scopes,
      expiresAt,
      ipAllowlistCount: normalizedAllowlist.length,
    },
  });

  return { apiKey: { ...decorateApiKey(key), secret } };
}

export async function rotateApiKey({
  tenantId,
  keyId,
  gracePeriodHours = 24,
  expiresInDays = 365,
  req,
}) {
  const oldSecretRecord = await repo.findApiKeyForRotation(tenantId, keyId);
  if (!oldSecretRecord) {
    throw new ApiKeyError(
      404,
      'Active API key not found or already expired.',
      'API_KEY_NOT_ROTATABLE'
    );
  }
  const secret = createSecret(oldSecretRecord.environment);
  const result = await repo.rotateApiKey({
    tenantId,
    keyId,
    gracePeriodHours,
    replacement: {
      id: crypto.randomUUID(),
      prefix: secret.slice(0, 16),
      hash: crypto.createHash('sha256').update(secret).digest('hex'),
      expiresAt: expirationFromDays(expiresInDays),
    },
  });
  if (!result)
    throw new ApiKeyError(
      404,
      'Active API key not found or already expired.',
      'API_KEY_NOT_ROTATABLE'
    );

  await auditRequest(req, {
    event: 'TENANT_API_KEY_ROTATED',
    tenantId,
    metadata: {
      previousApiKeyId: result.oldKey.id,
      replacementApiKeyId: result.newKey.id,
      gracePeriodHours,
      expiresAt: result.oldKey.expires_at,
    },
  });
  const now = new Date();
  return {
    apiKey: { ...decorateApiKey(result.newKey, now), secret },
    previousKey: decorateApiKey(result.oldKey, now),
  };
}

export async function listApiKeys(tenantId, filters) {
  const result = await repo.listApiKeys(tenantId, filters);
  const now = new Date();
  return {
    keys: result.keys.map((key) => decorateApiKey(key, now)),
    total: result.total,
  };
}

export async function updateApiKey({ tenantId, keyId, ipAllowlist, expiresInDays, req }) {
  const normalizedAllowlist =
    ipAllowlist !== undefined ? normalizeAllowlistOrThrow(ipAllowlist) : undefined;
  const expiresAt = expiresInDays !== undefined ? expirationFromDays(expiresInDays) : undefined;

  const key = await repo.updateApiKey({
    tenantId,
    keyId,
    ipAllowlist: normalizedAllowlist,
    expiresAt,
  });
  if (!key) {
    throw new ApiKeyError(404, 'Active API key not found', 'API_KEY_NOT_FOUND');
  }

  await auditRequest(req, {
    event: 'TENANT_API_KEY_UPDATED',
    tenantId,
    metadata: {
      apiKeyId: key.id,
      name: key.name,
      ...(normalizedAllowlist !== undefined
        ? { ipAllowlistCount: normalizedAllowlist.length, ipAllowlist: normalizedAllowlist }
        : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    },
  });

  return { key: decorateApiKey(key) };
}

export async function notifyExpiringApiKeys({
  tenantId,
  warningDays = DEFAULT_EXPIRY_WARNING_DAYS,
  req,
}) {
  const claimed = await repo.claimExpiringApiKeys({ tenantId, warningDays });
  const now = new Date();
  const keys = claimed.map((key) => decorateApiKey(key, now));

  if (req && keys.length > 0) {
    await auditRequest(req, {
      event: 'TENANT_API_KEY_EXPIRY_REMINDERS_SENT',
      tenantId,
      metadata: {
        warningDays,
        notifiedCount: keys.length,
        apiKeyIds: keys.map((key) => key.id),
      },
    });
  }

  return { notifiedCount: keys.length, keys };
}

export async function revokeApiKey({ tenantId, keyId, req }) {
  const key = await repo.revokeApiKey(tenantId, keyId);
  if (!key) {
    throw new ApiKeyError(404, 'API key not found', 'API_KEY_NOT_FOUND');
  }

  await auditRequest(req, {
    event: 'TENANT_API_KEY_REVOKED',
    tenantId,
    metadata: {
      apiKeyId: key.id,
      name: key.name,
      prefix: key.key_prefix,
    },
  });

  return { key: decorateApiKey(key) };
}

export async function deleteRevokedApiKey({ tenantId, keyId, req }) {
  const key = await repo.deleteRevokedApiKey(tenantId, keyId);
  if (!key) {
    throw new ApiKeyError(
      404,
      'API key history not found. Only revoked or expired keys can be permanently deleted.',
      'REVOKED_API_KEY_NOT_FOUND'
    );
  }

  await auditRequest(req, {
    event: 'TENANT_API_KEY_HISTORY_DELETED',
    tenantId,
    metadata: {
      apiKeyId: key.id,
      name: key.name,
      prefix: key.key_prefix,
      environment: key.environment,
    },
  });

  return null;
}
