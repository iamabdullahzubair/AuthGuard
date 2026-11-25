import crypto from 'node:crypto';
import { auditRequest } from '../audit/audit.service.js';
import * as repo from './apiKeys.repository.js';

export class ApiKeyError extends Error {
  constructor(status, message, code = 'API_KEY_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function createApiKey({
  tenantId,
  name,
  environment = 'live',
  req,
}) {
  const secret = `agv2_${environment}_${crypto.randomBytes(32).toString('base64url')}`;
  const prefix = secret.slice(0, 16);
  const key = await repo.insertApiKey({
    tenantId,
    name: name.trim(),
    prefix,
    environment,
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
    },
  });

  return { apiKey: { ...key, secret } };
}

export async function listApiKeys(tenantId) {
  return { keys: await repo.listApiKeys(tenantId) };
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

  return null;
}

export async function createApiKey({ tenantId, name, environment = 'live', req }) {
  const secret = `agv2_${environment}_${crypto.randomBytes(32).toString('base64url')}`;
  const prefix = secret.slice(0, 16);
  const key = await repo.insertApiKey({
    tenantId,
    name: name.trim(),
    prefix,
    environment,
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
    },
  });

  return { apiKey: { ...key, secret } };
}

export async function listApiKeys(tenantId) {
  return { keys: await repo.listApiKeys(tenantId) };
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

  return null;
}
