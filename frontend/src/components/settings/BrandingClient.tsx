'use client';

import { FormEvent, useState } from 'react';
import { Check, KeyRound, Paintbrush, ShieldAlert, ShieldCheck, Smartphone } from 'lucide-react';
import { SelectField } from '@/components/ui/SelectField';
import { ApiError, apiRequest } from '@/lib/api';

export type AuthenticationPolicy = {
  allowExternalAuthenticator: boolean;
  allowAuthGuardMobile: boolean;
  allowPushLogin: boolean;
};

function PolicyForm({
  initial,
  onSaved,
}: {
  initial: AuthenticationPolicy;
  onSaved: (enabled: boolean) => void;
}) {
  const [policy, setPolicy] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const mode = !policy.allowAuthGuardMobile
    ? 'external'
    : policy.allowExternalAuthenticator
      ? 'both'
      : 'mobile';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await apiRequest('tenant/authentication-policy', {
        method: 'PATCH',
        body: JSON.stringify(policy),
      });
      onSaved(policy.allowPushLogin);
      setMessage({ kind: 'success', text: 'Authentication policy saved.' });
    } catch (error) {
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not save policy.',
      });
    } finally {
      setSaving(false);
    }
  }
  return (
    <form onSubmit={submit} className="card space-y-4 p-5 sm:p-7">
      <h2 className="flex items-center gap-2 font-semibold text-ink">
        <ShieldCheck size={17} />
        Authentication policy
      </h2>
      <div className="space-y-2">
        <span className="label mb-0">Allowed enrollment methods</span>
        <SelectField
          ariaLabel="Allowed enrollment methods"
          value={mode}
          disabled={saving}
          className="h-10 text-[12px]"
          onChange={(choice) => {
            setMessage(null);
            setPolicy({
              allowAuthGuardMobile: choice !== 'external',
              allowExternalAuthenticator: choice !== 'mobile',
              allowPushLogin: choice !== 'external' && policy.allowPushLogin,
            });
          }}
          options={[
            {
              value: 'both',
              label: 'AuthGuard Mobile and external authenticators',
              icon: <ShieldCheck size={13} />,
            },
            {
              value: 'mobile',
              label: 'AuthGuard Mobile only',
              icon: <Smartphone size={13} />,
            },
            {
              value: 'external',
              label: 'External authenticators only',
              icon: <KeyRound size={13} />,
            },
          ]}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          disabled={saving || mode === 'external'}
          checked={policy.allowPushLogin}
          onChange={(e) => {
            setMessage(null);
            setPolicy({ ...policy, allowPushLogin: e.target.checked });
          }}
        />
        Allow push login with AuthGuard Mobile
      </label>
      <p className="text-xs leading-5 text-muted">
        Changes apply immediately to existing users. Users with only blocked methods may lose
        access. Legacy shared codes require both methods. Enroll replacements before restricting
        access.
      </p>
      <div className="flex items-center justify-between gap-3">
        <span
          role="status"
          className={`text-xs font-medium ${message?.kind === 'error' ? 'text-[#a34d3b]' : 'text-iris'}`}
        >
          {message?.text}
        </span>
        <button disabled={saving} className="btn-primary h-9 px-4 text-xs">
          Save policy
        </button>
      </div>
    </form>
  );
}

export type AdaptiveMfaPolicy = {
  enabled: boolean;
  escalateOnNewIp: boolean;
  escalateOnNewCountry: boolean;
  escalateOnUnknownDevice: boolean;
  escalateOnRecentFailures: boolean;
  failureThreshold: number;
  failureWindowMinutes: number;
};

const DEFAULT_ADAPTIVE_MFA_POLICY: AdaptiveMfaPolicy = {
  enabled: false,
  escalateOnNewIp: true,
  escalateOnNewCountry: true,
  escalateOnUnknownDevice: true,
  escalateOnRecentFailures: true,
  failureThreshold: 3,
  failureWindowMinutes: 60,
};

export type MfaBombingPolicy = {
  enabled: boolean;
  threshold: number;
  windowMinutes: number;
  cooldownMinutes: number;
};

const DEFAULT_MFA_BOMBING_POLICY: MfaBombingPolicy = {
  enabled: true,
  threshold: 3,
  windowMinutes: 5,
  cooldownMinutes: 15,
};

export type TrustedDevicePolicy = {
  enabled: boolean;
  durationDays: number;
  maxDevicesPerUser: number;
};

const DEFAULT_TRUSTED_DEVICE_POLICY: TrustedDevicePolicy = {
  enabled: false,
  durationDays: 30,
  maxDevicesPerUser: 5,
};

export type TenantSettings = {
  authenticationPolicy: AuthenticationPolicy;
  adaptiveMfaPolicy?: AdaptiveMfaPolicy;
  adaptiveMfaVersion?: number;
  mfaBombingPolicy?: MfaBombingPolicy;
  mfaBombingVersion?: number;
  trustedDevicePolicy?: TrustedDevicePolicy;
  trustedDeviceVersion?: number;
  name: string;
  slug?: string;
  tenantSlug?: string | null;
  branding: { issuerName?: string; primaryColor?: string; logoUrl?: string };
  verificationMode: 'number_choice' | 'number_entry';
  allowPushModeDowngrade: boolean;
  pushPolicyVersion: number;
};

export function BrandingClient({
  tenant,
  initialError,
}: {
  tenant: TenantSettings | null;
  initialError: string;
}) {
  const [issuerName, setIssuerName] = useState(tenant?.branding?.issuerName || tenant?.name || '');
  const [primaryColor, setPrimaryColor] = useState(tenant?.branding?.primaryColor || '#3b82f6');
  const [logoUrl, setLogoUrl] = useState(tenant?.branding?.logoUrl || '');
  const tenantSlug = tenant?.tenantSlug || tenant?.slug || '';
  const safePreviewColor = /^#[0-9a-fA-F]{6}$/.test(primaryColor) ? primaryColor : '#3b82f6';
  const [pushEnabled, setPushEnabled] = useState(
    Boolean(tenant?.authenticationPolicy.allowPushLogin)
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(initialError);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice('');
    try {
      await apiRequest('tenant/branding', {
        method: 'PATCH',
        body: JSON.stringify({
          issuerName,
          primaryColor,
          logoUrl,
        }),
      });
      setNotice('Workspace branding saved.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save workspace branding.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[780px] space-y-6">
      <header>
        <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.14em] text-iris">
          <Paintbrush size={14} /> Workspace settings
        </div>
        <h1 className="text-[27px] font-semibold tracking-[-.05em] text-ink">
          Branding and sign-in
        </h1>
        <p className="mt-1.5 text-[12px] text-muted">
          Manage sign-in methods, push verification and enrollment branding.
        </p>
      </header>

      {tenant?.authenticationPolicy && (
        <PolicyForm initial={tenant.authenticationPolicy} onSaved={setPushEnabled} />
      )}
      {tenant && <PushVerification tenant={tenant} enabled={pushEnabled} />}
      {tenant && (
        <AdaptiveMfaForm
          initial={tenant.adaptiveMfaPolicy || DEFAULT_ADAPTIVE_MFA_POLICY}
          initialVersion={tenant.adaptiveMfaVersion}
          pushEnabled={pushEnabled}
        />
      )}
      {tenant && (
        <MfaBombingForm
          initial={tenant.mfaBombingPolicy || DEFAULT_MFA_BOMBING_POLICY}
          initialVersion={tenant.mfaBombingVersion}
          pushEnabled={pushEnabled}
        />
      )}
      {tenant && (
        <TrustedDevicesForm
          initial={tenant.trustedDevicePolicy || DEFAULT_TRUSTED_DEVICE_POLICY}
          initialVersion={tenant.trustedDeviceVersion}
        />
      )}
      {notice && (
        <div
          role="status"
          className="rounded-xl border border-line bg-wash px-4 py-3 text-[12px] text-ink"
        >
          {notice}
        </div>
      )}

      <form onSubmit={save} className="card space-y-5 p-5 sm:p-7">
        <div>
          <label htmlFor="issuer-name" className="label">
            Authenticator issuer name
          </label>
          <input
            id="issuer-name"
            className="field mt-2 h-10 text-[12px]"
            value={issuerName}
            minLength={2}
            maxLength={80}
            onChange={(event) => setIssuerName(event.target.value)}
            required
          />
          <p className="mt-1.5 text-[11px] text-muted">
            Shown as the account issuer in authenticator apps.
          </p>
        </div>
        <div>
          <label htmlFor="primary-color" className="label">
            Primary color
          </label>
          <div className="mt-2 flex gap-2">
            <input
              id="primary-color"
              type="color"
              className="h-10 w-12 rounded-lg border border-line bg-white p-1"
              value={primaryColor}
              onChange={(event) => setPrimaryColor(event.target.value)}
            />
            <input
              className="field h-10 max-w-[180px] font-mono text-[12px] uppercase"
              value={primaryColor}
              pattern="#[0-9a-fA-F]{6}"
              maxLength={7}
              onChange={(event) => setPrimaryColor(event.target.value)}
              required
            />
          </div>
        </div>
        <div>
          <label htmlFor="logo-url" className="label">
            Logo URL <span className="font-normal text-[#9aa49e]">(optional)</span>
          </label>
          <input
            id="logo-url"
            type="url"
            className="field mt-2 h-10 text-[12px]"
            placeholder="https://example.com/logo.png"
            value={logoUrl}
            onChange={(event) => setLogoUrl(event.target.value)}
          />
        </div>
        {tenant && (
          <div className="rounded-xl border border-line bg-mist p-4">
            <div className="mb-2 text-[10px] font-bold uppercase tracking-[.12em] text-muted">
              Mobile app preview
            </div>
            <div
              className="flex items-center gap-3 rounded-xl border bg-white px-3.5 py-3"
              style={{ borderColor: `${safePreviewColor}66` }}
            >
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                style={{ backgroundColor: `${safePreviewColor}22`, color: safePreviewColor }}
              >
                <Smartphone size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold text-ink">
                  {issuerName.trim() || tenant.name || 'AuthGuard'}
                </div>
                {tenantSlug && (
                  <div
                    className="truncate font-mono text-[11px] font-semibold"
                    style={{ color: safePreviewColor }}
                  >
                    @{tenantSlug}
                  </div>
                )}
                <div className="truncate text-[11px] text-muted">user@example.com</div>
              </div>
              <span className="font-mono text-[11px] uppercase text-muted">
                {safePreviewColor}
              </span>
            </div>
          </div>
        )}
        <div className="flex justify-end border-t border-line pt-4">
          <button className="btn-primary h-9 px-4 text-[11px]" disabled={busy || !tenant}>
            <Check size={13} /> {busy ? 'Saving…' : 'Save branding'}
          </button>
        </div>
      </form>
    </div>
  );
}

const modes = [
  {
    value: 'number_choice',
    title: 'Number choice',
    description: 'Pick the matching number from three choices.',
    preview: ['24', '57', '83'],
  },
  {
    value: 'number_entry',
    title: 'Number entry',
    description: 'Type the two digits shown on the sign-in screen.',
    preview: ['_', '_'],
  },
] as const;

function PushVerification({ tenant, enabled }: { tenant: TenantSettings; enabled: boolean }) {
  const [saved, setSaved] = useState({
    verificationMode: tenant.verificationMode,
    allowPushModeDowngrade: tenant.allowPushModeDowngrade,
    version: tenant.pushPolicyVersion,
  });
  const [mode, setMode] = useState(saved.verificationMode);
  const [allow, setAllow] = useState(mode === 'number_entry' && saved.allowPushModeDowngrade);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const unavailable = !Number.isInteger(saved.version) || conflict;
  const changed = mode !== saved.verificationMode || allow !== saved.allowPushModeDowngrade;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || saving || unavailable || !changed) return;
    setSaving(true);
    setNotice('');
    try {
      const data = await apiRequest<typeof saved>('tenant/push-verification', {
        method: 'PATCH',
        body: JSON.stringify({
          verificationMode: mode,
          allowPushModeDowngrade: allow,
          version: saved.version,
        }),
      });
      setSaved(data);
      setNotice('Push verification saved.');
    } catch (error) {
      setConflict(error instanceof ApiError && error.status === 409);
      setNotice(error instanceof Error ? error.message : 'Could not save push verification.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="card space-y-4 p-5 sm:p-7" onSubmit={save}>
      <fieldset disabled={!enabled || unavailable || saving} className="min-w-0 space-y-3">
        <legend className="flex items-center gap-2 font-semibold text-ink">
          <Smartphone size={17} />
          Push verification
        </legend>
        {!enabled && (
          <p className="text-xs text-muted">
            Enable push login and save the authentication policy above to edit these settings.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {modes.map(({ value, title, description, preview }) => (
            <label
              key={value}
              className={`block rounded-xl border p-4 focus-within:ring-2 focus-within:ring-iris ${mode === value ? 'border-iris bg-wash' : 'border-line'} ${!enabled || unavailable || saving ? 'opacity-60' : 'cursor-pointer'}`}
            >
              <span className="flex items-center gap-2 text-sm font-semibold">
                <input
                  type="radio"
                  name="verification"
                  value={value}
                  checked={mode === value}
                  onChange={() => {
                    setMode(value);
                    setAllow(false);
                    setNotice('');
                  }}
                />
                {title}
              </span>
              <span aria-hidden="true" className="my-3 flex gap-2">
                {preview.map((digit, i) => (
                  <span
                    key={i}
                    className="rounded-lg border border-line bg-white px-3 py-2 font-mono text-sm"
                  >
                    {digit}
                  </span>
                ))}
              </span>
              <span className="text-xs leading-5 text-muted">{description}</span>
            </label>
          ))}
        </div>
        {mode === 'number_entry' ? (
          <>
            <p className="text-xs leading-5 text-muted">
              Users must update and open AuthGuard Mobile before their first typed approval.
              Requests fail if no paired device supports entry.
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input
                className="mt-1"
                type="checkbox"
                checked={allow}
                onChange={(event) => {
                  setAllow(event.target.checked);
                  setNotice('');
                }}
              />
              Allow API clients to request number choice
            </label>
            {allow && (
              <p role="alert" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                API clients can now request a less restrictive approval method for individual
                sign-ins.
              </p>
            )}
          </>
        ) : (
          <p className="text-xs text-muted">
            API clients can request number entry for individual sign-ins.
          </p>
        )}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span role="status" className="text-xs">
          {notice || (unavailable ? 'Reload to get the latest verification settings.' : '')}
          {unavailable && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          )}
        </span>
        <button
          className="btn-primary h-9 px-4 text-xs"
          disabled={!enabled || saving || unavailable || !changed}
        >
          {saving ? 'Saving...' : 'Save verification'}
        </button>
      </div>
    </form>
  );
}

function AdaptiveMfaForm({
  initial,
  initialVersion,
  pushEnabled,
}: {
  initial: AdaptiveMfaPolicy;
  initialVersion?: number;
  pushEnabled: boolean;
}) {
  const [saved, setSaved] = useState<AdaptiveMfaPolicy>({
    ...DEFAULT_ADAPTIVE_MFA_POLICY,
    ...initial,
  });
  const [version, setVersion] = useState<number | undefined>(initialVersion);
  const [conflict, setConflict] = useState(false);
  const [policy, setPolicy] = useState<AdaptiveMfaPolicy>(saved);
  const [failureThresholdInput, setFailureThresholdInput] = useState(
    String(saved.failureThreshold)
  );
  const [failureWindowInput, setFailureWindowInput] = useState(
    String(saved.failureWindowMinutes)
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  function clampInt(raw: string, min: number, max: number, fallback: number): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  const parsedThreshold = clampInt(failureThresholdInput, 1, 20, saved.failureThreshold);
  const parsedWindow = clampInt(failureWindowInput, 5, 1440, saved.failureWindowMinutes);

  const changed =
    policy.enabled !== saved.enabled ||
    policy.escalateOnNewIp !== saved.escalateOnNewIp ||
    policy.escalateOnNewCountry !== saved.escalateOnNewCountry ||
    policy.escalateOnUnknownDevice !== saved.escalateOnUnknownDevice ||
    policy.escalateOnRecentFailures !== saved.escalateOnRecentFailures ||
    parsedThreshold !== saved.failureThreshold ||
    parsedWindow !== saved.failureWindowMinutes;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !changed || conflict) return;
    const payload: AdaptiveMfaPolicy & { expectedVersion?: number } = {
      ...policy,
      failureThreshold: parsedThreshold,
      failureWindowMinutes: parsedWindow,
      ...(typeof version === 'number' && Number.isInteger(version) && version > 0
        ? { expectedVersion: version }
        : {}),
    };
    setFailureThresholdInput(String(payload.failureThreshold));
    setFailureWindowInput(String(payload.failureWindowMinutes));
    setSaving(true);
    setMessage(null);
    try {
      const data = await apiRequest<{
        adaptiveMfaPolicy: AdaptiveMfaPolicy;
        adaptiveMfaVersion?: number;
      }>('tenant/adaptive-mfa', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setSaved(data.adaptiveMfaPolicy);
      setPolicy(data.adaptiveMfaPolicy);
      if (typeof data.adaptiveMfaVersion === 'number') {
        setVersion(data.adaptiveMfaVersion);
      }
      setFailureThresholdInput(String(data.adaptiveMfaPolicy.failureThreshold));
      setFailureWindowInput(String(data.adaptiveMfaPolicy.failureWindowMinutes));
      setMessage({ kind: 'success', text: 'Adaptive MFA policy saved.' });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'POLICY_VERSION_CONFLICT'
      ) {
        setConflict(true);
      }
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not save adaptive MFA policy.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card space-y-4 p-5 sm:p-7" onSubmit={save}>
      <fieldset disabled={saving || conflict} className="min-w-0 space-y-4">
        <legend className="flex items-center gap-2 font-semibold text-ink">
          <ShieldAlert size={17} />
          Adaptive risk-based MFA
        </legend>
        <p className="text-xs leading-5 text-muted">
          Automatically escalate push verification from number choice to typed number entry when a
          sign-in looks risky. Never downgrades typed entry and never affects dashboard test pushes.
        </p>
        {!pushEnabled && (
          <p className="rounded-lg border border-line bg-mist px-3 py-2 text-xs text-muted">
            Push login is currently disabled. These rules take effect once push login is enabled.
          </p>
        )}
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(event) => {
              setPolicy({ ...policy, enabled: event.target.checked });
              setMessage(null);
            }}
          />
          Enable adaptive risk-based escalation
        </label>

        <div
          className={`space-y-3 rounded-xl border border-line bg-mist/60 p-4 ${policy.enabled ? '' : 'opacity-60'}`}
        >
          <div className="text-[11px] font-bold uppercase tracking-[.1em] text-muted">
            Escalation signals
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                disabled={!policy.enabled || saving}
                checked={policy.escalateOnNewIp}
                onChange={(event) => {
                  setPolicy({ ...policy, escalateOnNewIp: event.target.checked });
                  setMessage(null);
                }}
              />
              New IP address
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                disabled={!policy.enabled || saving}
                checked={policy.escalateOnNewCountry}
                onChange={(event) => {
                  setPolicy({ ...policy, escalateOnNewCountry: event.target.checked });
                  setMessage(null);
                }}
              />
              New country
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                disabled={!policy.enabled || saving}
                checked={policy.escalateOnUnknownDevice}
                onChange={(event) => {
                  setPolicy({ ...policy, escalateOnUnknownDevice: event.target.checked });
                  setMessage(null);
                }}
              />
              Unknown device
            </label>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                disabled={!policy.enabled || saving}
                checked={policy.escalateOnRecentFailures}
                onChange={(event) => {
                  setPolicy({ ...policy, escalateOnRecentFailures: event.target.checked });
                  setMessage(null);
                }}
              />
              Recent failed attempts
            </label>
          </div>

          <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
            <div>
              <label htmlFor="adaptive-failure-threshold" className="label">
                Failure threshold
              </label>
              <input
                id="adaptive-failure-threshold"
                type="number"
                min={1}
                max={20}
                disabled={!policy.enabled || !policy.escalateOnRecentFailures || saving}
                className="field mt-1.5 h-9 text-[12px]"
                value={failureThresholdInput}
                onChange={(event) => {
                  setFailureThresholdInput(event.target.value);
                  setMessage(null);
                }}
                onBlur={() => {
                  const clamped = clampInt(failureThresholdInput, 1, 20, saved.failureThreshold);
                  setFailureThresholdInput(String(clamped));
                  setPolicy((prev) => ({ ...prev, failureThreshold: clamped }));
                }}
              />
              <p className="mt-1 text-[11px] text-muted">Denied or expired attempts (1–20).</p>
            </div>
            <div>
              <label htmlFor="adaptive-failure-window" className="label">
                Failure window (minutes)
              </label>
              <input
                id="adaptive-failure-window"
                type="number"
                min={5}
                max={1440}
                disabled={!policy.enabled || !policy.escalateOnRecentFailures || saving}
                className="field mt-1.5 h-9 text-[12px]"
                value={failureWindowInput}
                onChange={(event) => {
                  setFailureWindowInput(event.target.value);
                  setMessage(null);
                }}
                onBlur={() => {
                  const clamped = clampInt(failureWindowInput, 5, 1440, saved.failureWindowMinutes);
                  setFailureWindowInput(String(clamped));
                  setPolicy((prev) => ({ ...prev, failureWindowMinutes: clamped }));
                }}
              />
              <p className="mt-1 text-[11px] text-muted">Lookback window (5–1440 minutes).</p>
            </div>
          </div>
        </div>
      </fieldset>

      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            This policy was updated by another admin. Reload settings to review the latest version
            before saving.
          </span>
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span
          role="status"
          className={`text-xs font-medium ${message?.kind === 'error' ? 'text-[#a34d3b]' : 'text-iris'}`}
        >
          {message?.text}
        </span>
        <button className="btn-primary h-9 px-4 text-xs" disabled={saving || conflict || !changed}>
          {saving ? 'Saving...' : 'Save adaptive MFA'}
        </button>
      </div>
    </form>
  );
}

function MfaBombingForm({
  initial,
  initialVersion,
  pushEnabled,
}: {
  initial: MfaBombingPolicy;
  initialVersion?: number;
  pushEnabled: boolean;
}) {
  const [saved, setSaved] = useState<MfaBombingPolicy>({
    ...DEFAULT_MFA_BOMBING_POLICY,
    ...initial,
  });
  const [version, setVersion] = useState<number | undefined>(initialVersion);
  const [conflict, setConflict] = useState(false);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [thresholdInput, setThresholdInput] = useState(String(saved.threshold));
  const [windowInput, setWindowInput] = useState(String(saved.windowMinutes));
  const [cooldownInput, setCooldownInput] = useState(String(saved.cooldownMinutes));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  function clampInt(raw: string, min: number, max: number, fallback: number): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  const parsedThreshold = clampInt(thresholdInput, 2, 20, saved.threshold);
  const parsedWindow = clampInt(windowInput, 1, 60, saved.windowMinutes);
  const parsedCooldown = clampInt(cooldownInput, 1, 1440, saved.cooldownMinutes);

  const changed =
    enabled !== saved.enabled ||
    parsedThreshold !== saved.threshold ||
    parsedWindow !== saved.windowMinutes ||
    parsedCooldown !== saved.cooldownMinutes;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !changed || conflict) return;
    const payload: MfaBombingPolicy & { expectedVersion?: number } = {
      enabled,
      threshold: parsedThreshold,
      windowMinutes: parsedWindow,
      cooldownMinutes: parsedCooldown,
      ...(typeof version === 'number' && Number.isInteger(version) && version > 0
        ? { expectedVersion: version }
        : {}),
    };
    setThresholdInput(String(payload.threshold));
    setWindowInput(String(payload.windowMinutes));
    setCooldownInput(String(payload.cooldownMinutes));
    setSaving(true);
    setMessage(null);
    try {
      const data = await apiRequest<{
        mfaBombingPolicy: MfaBombingPolicy;
        mfaBombingVersion?: number;
      }>('tenant/mfa-bombing', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setSaved(data.mfaBombingPolicy);
      if (typeof data.mfaBombingVersion === 'number') {
        setVersion(data.mfaBombingVersion);
      }
      setEnabled(data.mfaBombingPolicy.enabled);
      setThresholdInput(String(data.mfaBombingPolicy.threshold));
      setWindowInput(String(data.mfaBombingPolicy.windowMinutes));
      setCooldownInput(String(data.mfaBombingPolicy.cooldownMinutes));
      setMessage({ kind: 'success', text: 'MFA bombing protection saved.' });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'POLICY_VERSION_CONFLICT'
      ) {
        setConflict(true);
      }
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not save MFA bombing protection.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card space-y-4 p-5 sm:p-7" onSubmit={save}>
      <fieldset disabled={saving || conflict} className="min-w-0 space-y-4">
        <legend className="flex items-center gap-2 font-semibold text-ink">
          <ShieldAlert size={17} />
          MFA bombing protection
        </legend>
        <p className="text-xs leading-5 text-muted">
          Automatically pause new push login challenges for a user, raise a security alert, and
          emit a <code className="font-mono text-[11px]">security.mfa_bombing_detected</code>{' '}
          webhook after repeated denied or unanswered login pushes. Test pushes are never counted.
        </p>
        {!pushEnabled && (
          <p className="rounded-lg border border-line bg-mist px-3 py-2 text-xs text-muted">
            Push login is currently disabled. These limits apply once push login is enabled.
          </p>
        )}
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setMessage(null);
            }}
          />
          Enable automatic push cooldown and anomaly alerts
        </label>

        <div
          className={`grid gap-3 rounded-xl border border-line bg-mist/60 p-4 sm:grid-cols-3 ${enabled ? '' : 'opacity-60'}`}
        >
          <div>
            <label htmlFor="bombing-threshold" className="label">
              Alert threshold
            </label>
            <input
              id="bombing-threshold"
              type="number"
              min={2}
              max={20}
              disabled={!enabled || saving}
              className="field mt-1.5 h-9 text-[12px]"
              value={thresholdInput}
              onChange={(event) => {
                setThresholdInput(event.target.value);
                setMessage(null);
              }}
              onBlur={() => setThresholdInput(String(parsedThreshold))}
            />
            <p className="mt-1 text-[11px] text-muted">Denied/expired pushes (2–20).</p>
          </div>
          <div>
            <label htmlFor="bombing-window" className="label">
              Window (minutes)
            </label>
            <input
              id="bombing-window"
              type="number"
              min={1}
              max={60}
              disabled={!enabled || saving}
              className="field mt-1.5 h-9 text-[12px]"
              value={windowInput}
              onChange={(event) => {
                setWindowInput(event.target.value);
                setMessage(null);
              }}
              onBlur={() => setWindowInput(String(parsedWindow))}
            />
            <p className="mt-1 text-[11px] text-muted">Lookback window (1–60).</p>
          </div>
          <div>
            <label htmlFor="bombing-cooldown" className="label">
              Cooldown (minutes)
            </label>
            <input
              id="bombing-cooldown"
              type="number"
              min={1}
              max={1440}
              disabled={!enabled || saving}
              className="field mt-1.5 h-9 text-[12px]"
              value={cooldownInput}
              onChange={(event) => {
                setCooldownInput(event.target.value);
                setMessage(null);
              }}
              onBlur={() => setCooldownInput(String(parsedCooldown))}
            />
            <p className="mt-1 text-[11px] text-muted">Pause duration (1–1440).</p>
          </div>
        </div>
      </fieldset>

      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            This policy was updated by another admin. Reload settings to review the latest version
            before saving.
          </span>
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span
          role="status"
          className={`text-xs font-medium ${message?.kind === 'error' ? 'text-[#a34d3b]' : 'text-iris'}`}
        >
          {message?.text}
        </span>
        <button className="btn-primary h-9 px-4 text-xs" disabled={saving || conflict || !changed}>
          {saving ? 'Saving...' : 'Save protection'}
        </button>
      </div>
    </form>
  );
}

function TrustedDevicesForm({
  initial,
  initialVersion,
}: {
  initial: TrustedDevicePolicy;
  initialVersion?: number;
}) {
  const [saved, setSaved] = useState<TrustedDevicePolicy>({
    ...DEFAULT_TRUSTED_DEVICE_POLICY,
    ...initial,
  });
  const [version, setVersion] = useState<number | undefined>(initialVersion);
  const [conflict, setConflict] = useState(false);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [durationInput, setDurationInput] = useState(String(saved.durationDays));
  const [maxDevicesInput, setMaxDevicesInput] = useState(String(saved.maxDevicesPerUser));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  function clampInt(raw: string, min: number, max: number, fallback: number): number {
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  const parsedDuration = clampInt(durationInput, 1, 90, saved.durationDays);
  const parsedMaxDevices = clampInt(maxDevicesInput, 1, 20, saved.maxDevicesPerUser);

  const changed =
    enabled !== saved.enabled ||
    parsedDuration !== saved.durationDays ||
    parsedMaxDevices !== saved.maxDevicesPerUser;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !changed || conflict) return;
    const payload: TrustedDevicePolicy & { expectedVersion?: number } = {
      enabled,
      durationDays: parsedDuration,
      maxDevicesPerUser: parsedMaxDevices,
      ...(typeof version === 'number' && Number.isInteger(version) && version > 0
        ? { expectedVersion: version }
        : {}),
    };
    setDurationInput(String(payload.durationDays));
    setMaxDevicesInput(String(payload.maxDevicesPerUser));
    setSaving(true);
    setMessage(null);
    try {
      const data = await apiRequest<{
        trustedDevicePolicy: TrustedDevicePolicy;
        trustedDeviceVersion?: number;
      }>('tenant/trusted-devices', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setSaved(data.trustedDevicePolicy);
      if (typeof data.trustedDeviceVersion === 'number') {
        setVersion(data.trustedDeviceVersion);
      }
      setEnabled(data.trustedDevicePolicy.enabled);
      setDurationInput(String(data.trustedDevicePolicy.durationDays));
      setMaxDevicesInput(String(data.trustedDevicePolicy.maxDevicesPerUser));
      setMessage({ kind: 'success', text: 'Trusted devices policy saved.' });
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'POLICY_VERSION_CONFLICT'
      ) {
        setConflict(true);
      }
      setMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not save trusted devices policy.',
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="card space-y-4 p-5 sm:p-7" onSubmit={save}>
      <fieldset disabled={saving || conflict} className="min-w-0 space-y-4">
        <legend className="flex items-center gap-2 font-semibold text-ink">
          <ShieldCheck size={17} />
          Trusted devices (&ldquo;Remember me&rdquo;)
        </legend>
        <p className="text-xs leading-5 text-muted">
          Let users remember trusted browsers or laptops to skip repeated push MFA challenges for a
          limited window. Tokens are stored only as SHA-256 hashes and can be revoked anytime.
        </p>
        <label className="flex items-center gap-2 text-sm font-medium text-ink">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setMessage(null);
            }}
          />
          Allow trusted devices for this workspace
        </label>

        <div
          className={`grid gap-3 rounded-xl border border-line bg-mist/60 p-4 sm:grid-cols-2 ${enabled ? '' : 'opacity-60'}`}
        >
          <div>
            <label htmlFor="trusted-device-duration" className="label">
              Trust duration (days)
            </label>
            <input
              id="trusted-device-duration"
              type="number"
              min={1}
              max={90}
              disabled={!enabled || saving}
              className="field mt-1.5 h-9 text-[12px]"
              value={durationInput}
              onChange={(event) => {
                setDurationInput(event.target.value);
                setMessage(null);
              }}
              onBlur={() => setDurationInput(String(parsedDuration))}
            />
            <p className="mt-1 text-[11px] text-muted">Days before MFA is required again (1–90).</p>
          </div>
          <div>
            <label htmlFor="trusted-device-max" className="label">
              Max devices per user
            </label>
            <input
              id="trusted-device-max"
              type="number"
              min={1}
              max={20}
              disabled={!enabled || saving}
              className="field mt-1.5 h-9 text-[12px]"
              value={maxDevicesInput}
              onChange={(event) => {
                setMaxDevicesInput(event.target.value);
                setMessage(null);
              }}
              onBlur={() => setMaxDevicesInput(String(parsedMaxDevices))}
            />
            <p className="mt-1 text-[11px] text-muted">
              Oldest device is revoked when exceeded (1–20).
            </p>
          </div>
        </div>
      </fieldset>

      {conflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>
            This policy was updated by another admin. Reload settings to review the latest version
            before saving.
          </span>
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <span
          role="status"
          className={`text-xs font-medium ${message?.kind === 'error' ? 'text-[#a34d3b]' : 'text-iris'}`}
        >
          {message?.text}
        </span>
        <button className="btn-primary h-9 px-4 text-xs" disabled={saving || conflict || !changed}>
          {saving ? 'Saving...' : 'Save trusted devices'}
        </button>
      </div>
    </form>
  );
}
