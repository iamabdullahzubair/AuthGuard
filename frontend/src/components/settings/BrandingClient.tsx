'use client';

import { FormEvent, useState } from 'react';
import { Check, KeyRound, Paintbrush, ShieldCheck, Smartphone } from 'lucide-react';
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

export type TenantSettings = {
  authenticationPolicy: AuthenticationPolicy;
  name: string;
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
