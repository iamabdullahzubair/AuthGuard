import crypto from 'node:crypto';
import { auditRequest } from '../audit/audit.service.js';
import { DEFAULT_API_KEY_SCOPES } from './apiKeyScopes.js';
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

export async function createApiKey({
  tenantId,
  name,
  environment = 'live',
  scopes = DEFAULT_API_KEY_SCOPES,
  expiresInDays = 365,
  req,
}) {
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
    },
  });

  return { apiKey: { ...key, secret } };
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
  return { apiKey: { ...result.newKey, secret }, previousKey: result.oldKey };
}

export async function listApiKeys(tenantId, filters) {
  return repo.listApiKeys(tenantId, filters);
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

  return { key };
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
