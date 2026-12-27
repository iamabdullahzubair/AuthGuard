import { getClientContext } from '../../common/clientContext.js';
import { normalizeAdaptiveMfaPolicy } from '../endUsers/adaptiveRiskPolicy.js';
import { normalizeMfaBombingPolicy } from '../endUsers/mfaBombingPolicy.js';
import { normalizeTrustedDevicePolicy } from '../endUsers/trustedDevices.js';
import * as repo from './tenantSettings.repository.js';
import { resolveTenantBranding } from './tenantBranding.js';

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
  const resolved = resolveTenantBranding({
    name: tenant.name,
    slug: tenant.slug,
    branding: tenant.branding,
  });
  return {
    tenant: {
      id: tenant.id,
      name: tenant.name,
      slug: tenant.slug,
      tenantSlug: resolved.tenantSlug,
      status: tenant.status,
      tier: tenant.tier,
      branding: {
        ...(tenant.branding && typeof tenant.branding === 'object' ? tenant.branding : {}),
        issuerName: resolved.issuerName,
        primaryColor: resolved.primaryColor,
        ...(resolved.logoUrl ? { logoUrl: resolved.logoUrl } : {}),
      },
      pushPolicyVersion: tenant.push_policy_version,
      verificationMode: tenant.verification_mode,
      allowPushModeDowngrade: Boolean(tenant.allow_push_mode_downgrade),
      adaptiveMfaPolicy: normalizeAdaptiveMfaPolicy(tenant.adaptive_mfa_policy),
      adaptiveMfaVersion: tenant.adaptive_mfa_version,
      mfaBombingPolicy: normalizeMfaBombingPolicy(tenant.mfa_bombing_policy),
      mfaBombingVersion: tenant.mfa_bombing_version,
      trustedDevicePolicy: normalizeTrustedDevicePolicy(tenant.trusted_device_policy),
      trustedDeviceVersion: tenant.trusted_device_version,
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

export async function updateAdaptiveMfaPolicy(req, input, expectedVersion) {
  const normalized = normalizeAdaptiveMfaPolicy(input);
  const result = await repo.updateAdaptiveMfaPolicy(req, normalized, expectedVersion);
  if (result?.conflict) {
    throw new TenantSettingsError(
      409,
      'This policy was updated by another admin. Reload settings and try again.',
      'POLICY_VERSION_CONFLICT'
    );
  }
  if (!result) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return { adaptiveMfaPolicy: result.policy, adaptiveMfaVersion: result.version };
}

export async function updateMfaBombingPolicy(req, input, expectedVersion) {
  const normalized = normalizeMfaBombingPolicy(input);
  const result = await repo.updateMfaBombingPolicy(req, normalized, expectedVersion);
  if (result?.conflict) {
    throw new TenantSettingsError(
      409,
      'This policy was updated by another admin. Reload settings and try again.',
      'POLICY_VERSION_CONFLICT'
    );
  }
  if (!result) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return { mfaBombingPolicy: result.policy, mfaBombingVersion: result.version };
}

export async function updateTrustedDevicePolicy(req, input, expectedVersion) {
  const normalized = normalizeTrustedDevicePolicy(input);
  const result = await repo.updateTrustedDevicePolicy(req, normalized, expectedVersion);
  if (result?.conflict) {
    throw new TenantSettingsError(
      409,
      'This policy was updated by another admin. Reload settings and try again.',
      'POLICY_VERSION_CONFLICT'
    );
  }
  if (!result) throw new TenantSettingsError(404, 'Tenant not found', 'TENANT_NOT_FOUND');
  return { trustedDevicePolicy: result.policy, trustedDeviceVersion: result.version };
}

const cleanSecurityAlert = (row) => ({
  id: row.id,
  tenantId: row.tenant_id,
  endUserId: row.end_user_id,
  endUserEmail: row.end_user_email || null,
  alertType: row.alert_type,
  severity: row.severity,
  status: row.status,
  details: row.details || {},
  acknowledgedBy: row.acknowledged_by || null,
  acknowledgedAt: row.acknowledged_at || null,
  createdAt: row.created_at,
});

export async function listSecurityAlerts(tenantId, query) {
  const result = await repo.listSecurityAlerts(tenantId, query);
  return {
    alerts: result.alerts.map(cleanSecurityAlert),
    pagination: {
      total: result.total,
      limit: query.limit,
      offset: query.offset,
      hasMore: query.offset + result.alerts.length < result.total,
    },
  };
}

export async function updateSecurityAlertStatus(req, { alertId, status }) {
  const updated = await repo.updateSecurityAlertStatus(req, { alertId, status });
  if (!updated) throw new TenantSettingsError(404, 'Security alert not found', 'ALERT_NOT_FOUND');
  return { alert: cleanSecurityAlert(updated) };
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
