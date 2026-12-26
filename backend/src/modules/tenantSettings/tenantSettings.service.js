import { getClientContext } from '../../common/clientContext.js';
import * as repo from './tenantSettings.repository.js';

export class TenantSettingsError extends Error {
  constructor(status, message, code = 'TENANT_SETTINGS_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function updatePolicy(req, input) {
  const policy = input.allowAuthGuardMobile
    ? input.allowExternalAuthenticator
      ? 'both'
      : 'mobile'
    : 'external';
  await repo.setPolicy(req, policy, input.allowPushLogin);
  return getSettings(req.tenant.id);
}

export async function getSettings(tenantId) {
  const tenant = await repo.getTenantSettings(tenantId);
  if (!tenant) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      status: tenant.status,
      tier: tenant.tier,
      branding: tenant.branding,
      pushPolicyVersion: tenant.push_policy_version,
      verificationMode: tenant.verification_mode,
      allowPushModeDowngrade: Boolean(tenant.allow_push_mode_downgrade),
      authenticationPolicy: {
        allowExternalAuthenticator: tenant.auth_policy !== 'mobile',
        allowAuthGuardMobile: tenant.auth_policy !== 'external',
        allowPushLogin: tenant.push_enabled,
      },
      createdAt: tenant.created_at,
    },
  };
}

export async function updateVerification(req, input) {
  const result = await repo.updateVerification(req, input);
  if (result === 'disabled')
    throw new TenantSettingsError(409, 'Enable push login first.', 'PUSH_DISABLED');
  if (!result)
    throw new TenantSettingsError(
      409,
      'Verification settings changed. Reload before saving.',
      'POLICY_CONFLICT'
    );
  return result;
}

export async function updateBranding({ tenantId, input, req }) {
  const branding = {};
  for (const key of ['issuerName', 'primaryColor', 'logoUrl']) {
    if (input[key] !== undefined) branding[key] = input[key];
  }
  const changes = { branding };
  const client = getClientContext(req);
  const tenant = await repo.updateTenantBranding({
    tenantId,
    changes,
    actor: req.member,
    ipAddress: client.ipAddress,
    userAgent: client.userAgent,
  });
  if (!tenant) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return {
    branding: tenant.branding,
    verificationMode: tenant.verification_mode,
    allowPushModeDowngrade: Boolean(tenant.allow_push_mode_downgrade),
  };
}

export function getStats(tenantId) {
  return repo.getTenantStats(tenantId);
}
