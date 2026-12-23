import crypto from 'node:crypto';
import { APIResponse } from '../../common/APIResponse.js';
import { findActiveApiKey } from './apiKeys.repository.js';

export async function requireTenantApiKey(req, res, next) {
  const key = req.get('x-api-key') || '';

  if (!/^agv2_(?:live|test)_[A-Za-z0-9_-]{40,60}$/.test(key)) {
    return APIResponse.error(res, {
      statusCode: 401,
      code: 'API_KEY_REQUIRED',
      message: 'A valid tenant API key is required',
    });
  }

  try {
    const digest = crypto.createHash('sha256').update(key).digest('hex');
    const record = await findActiveApiKey(digest);

    if (!record) {
      return APIResponse.error(res, {
        statusCode: 401,
        code: 'API_KEY_INVALID',
        message: 'API key is invalid or revoked, or tenant is suspended',
      });
    }

    req.apiKey = {
      id: record.id,
      name: record.name,
      environment: record.environment,
      scopes: record.scopes || [],
      expiresAt: record.expires_at,
    };
    req.tenant = { id: record.tenant_id };

    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireApiKeyScope(scope) {
  return (req, res, next) => {
    if (!req.apiKey?.scopes?.includes(scope)) {
      return APIResponse.error(res, {
        statusCode: 403,
        code: 'API_KEY_SCOPE_REQUIRED',
        message: `This API key does not have the required ${scope} permission.`,
      });
    }
    return next();
  };
}
