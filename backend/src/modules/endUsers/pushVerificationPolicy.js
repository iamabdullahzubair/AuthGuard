export const PUSH_VERIFICATION_MODES = ['number_choice', 'number_entry'];
export const DEFAULT_PUSH_VERIFICATION_MODE = 'number_choice';

/**
 * Resolves the effective push verification mode for a challenge.
 * Tightening (number_choice -> number_entry) is always allowed.
 * Downgrading (number_entry -> number_choice) requires tenant opt-in.
 */
export function resolvePushVerificationMode({
  tenantMode = DEFAULT_PUSH_VERIFICATION_MODE,
  allowDowngrade = false,
  requestedMode,
}) {
  if (
    !PUSH_VERIFICATION_MODES.includes(tenantMode) ||
    (requestedMode !== undefined && !PUSH_VERIFICATION_MODES.includes(requestedMode))
  ) {
    throw new RangeError('Invalid push verification mode');
  }
  const effectiveTenantMode = tenantMode;
  const mode = requestedMode ?? effectiveTenantMode;
  const overridden = requestedMode !== undefined && requestedMode !== effectiveTenantMode;

  if (effectiveTenantMode === 'number_entry' && mode === 'number_choice' && !allowDowngrade) {
    return {
      allowed: false,
      mode: effectiveTenantMode,
      overridden: true,
      tenantMode: effectiveTenantMode,
    };
  }

  return {
    allowed: true,
    mode,
    overridden,
    tenantMode: effectiveTenantMode,
  };
}
