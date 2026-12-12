import * as repo from './tours.repository.js';

const tourKeyPattern = /^(tenant|platform)\.[a-z0-9._-]{1,96}$/;

export class ToursError extends Error {
  constructor(status, message, code = 'TOUR_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function resolveScope({ member, tenant, isImpersonating, tourKey }) {
  if (!tourKeyPattern.test(tourKey))
    throw new ToursError(400, 'Invalid tour key', 'INVALID_TOUR_KEY');

  if (member.isSuperAdmin) {
    if (tenant || isImpersonating || !tourKey.startsWith('platform.'))
      throw new ToursError(
        403,
        'Platform tours are unavailable in an impersonated workspace',
        'INVALID_TOUR_SCOPE'
      );
    return null;
  }

  if (!tenant?.id || !tourKey.startsWith('tenant.'))
    throw new ToursError(403, 'Tenant tour access required', 'INVALID_TOUR_SCOPE');
  return tenant.id;
}

export async function getTourProgress({ member, tenant, isImpersonating, tourKey, version }) {
  const tenantId = resolveScope({ member, tenant, isImpersonating, tourKey });
  const row = await repo.getProgress({ memberId: member.id, tenantId, tourKey, version });
  return row ? serialize(row) : null;
}

export async function saveTourProgress({
  member,
  tenant,
  isImpersonating,
  tourKey,
  version,
  status,
  currentStep,
}) {
  const tenantId = resolveScope({ member, tenant, isImpersonating, tourKey });
  const row = await repo.saveProgress({
    memberId: member.id,
    tenantId,
    tourKey,
    version,
    status,
    currentStep,
  });
  return serialize(row);
}

function serialize(row) {
  return {
    status: row.status,
    currentStep: row.current_step,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    dismissedAt: row.dismissed_at,
    updatedAt: row.updated_at,
  };
}
