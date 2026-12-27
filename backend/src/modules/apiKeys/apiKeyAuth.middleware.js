import crypto from 'node:crypto';
import { APIResponse } from '../../common/APIResponse.js';
import { getClientIp } from '../../common/clientContext.js';
import { auditRequest } from '../audit/audit.service.js';
import { findActiveApiKey } from './apiKeys.repository.js';
import { isIpAllowed } from './ipAllowlist.js';

export function createRequireTenantApiKey({
  findKey = findActiveApiKey,
  audit = auditRequest,
} = {}) {
  return async function requireTenantApiKey(req, res, next) {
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
      const record = await findKey(digest);

      if (!record) {
        return APIResponse.error(res, {
          statusCode: 401,
          code: 'API_KEY_INVALID',
          message: 'API key is invalid or revoked, or tenant is suspended',
        });
      }

      const allowlist = Array.isArray(record.ip_allowlist) ? record.ip_allowlist : [];
      if (allowlist.length > 0) {
        const clientIp = getClientIp(req);
        if (!isIpAllowed(clientIp, allowlist)) {
          await audit(req, {
            event: 'TENANT_API_KEY_IP_DENIED',
            tenantId: record.tenant_id,
            actorRole: 'api_key',
            outcome: 'denied',
            metadata: {
              apiKeyId: record.id,
              name: record.name,
              environment: record.environment,
              clientIp: clientIp || null,
            },
          });

          return APIResponse.error(res, {
            statusCode: 403,
            code: 'API_KEY_IP_NOT_ALLOWED',
            message: 'API key is not allowed from this IP address',
          });
        }
      }

      req.apiKey = {
        id: record.id,
        name: record.name,
        environment: record.environment,
        scopes: record.scopes || [],
        expiresAt: record.expires_at,
        ipAllowlist: allowlist,
      };
      req.tenant = { id: record.tenant_id };

      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export const requireTenantApiKey = createRequireTenantApiKey();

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
