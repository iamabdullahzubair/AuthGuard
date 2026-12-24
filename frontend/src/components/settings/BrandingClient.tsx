'use client';

import { FormEvent, useState } from 'react';
import { Check, KeyRound, Paintbrush, ShieldCheck, Smartphone } from 'lucide-react';
import { SelectField } from '@/components/ui/SelectField';
import { apiRequest } from '@/lib/api';

export type AuthenticationPolicy = {
  allowExternalAuthenticator: boolean;
  allowAuthGuardMobile: boolean;
  allowPushLogin: boolean;
};

function PolicyForm({ initial }: { initial: AuthenticationPolicy }) {
  const [policy, setPolicy] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const mode = !policy.allowAuthGuardMobile ? 'external' : policy.allowExternalAuthenticator ? 'both' : 'mobile';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await apiRequest('tenant/authentication-policy', {method:'PATCH', body: JSON.stringify(policy)});
      setMessage({ kind: 'success', text: 'Authentication policy saved.' });
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Could not save policy.' });
    } finally {
      setSaving(false);
    }
  }
  return <form onSubmit={submit} className="card space-y-4 p-5 sm:p-7">
    <h2 className="flex items-center gap-2 font-semibold text-ink"><ShieldCheck size={17}/>Authentication policy</h2>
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
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={saving || mode==='external'} checked={policy.allowPushLogin} onChange={e=>{setMessage(null);setPolicy({...policy,allowPushLogin:e.target.checked})}}/>Allow push login with AuthGuard Mobile</label>
    <p className="text-xs leading-5 text-muted">Changes apply immediately to existing users. Users with only blocked methods may lose access. Legacy shared codes require both methods. Enroll replacements before restricting access.</p>
    <div className="flex items-center justify-between gap-3"><span role="status" className={`text-xs font-medium ${message?.kind === 'error' ? 'text-[#a34d3b]' : 'text-iris'}`}>{message?.text}</span><button disabled={saving} className="btn-primary h-9 px-4 text-xs">Save policy</button></div>
  </form>;
}

type TenantSettings = {
  authenticationPolicy: AuthenticationPolicy;
  name: string;
  branding: { issuerName?: string; primaryColor?: string; logoUrl?: string };
  verificationMode: 'number_choice';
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
          verificationMode: 'number_choice',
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
          Set the name and colors shown when users enroll an AuthGuard factor.
        </p>
      </header>

      {tenant?.authenticationPolicy && <PolicyForm initial={tenant.authenticationPolicy} />}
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
        <div className="flex items-start gap-3 rounded-xl border border-[#e7eee8] bg-[#f8fbf8] p-3.5">
          <span className="rounded-lg bg-[#e8f4eb] p-2 text-[#3d7755]">
            <ShieldCheck size={15} />
          </span>
          <div>
            <div className="text-[11px] font-semibold text-ink">
              Number matching is enabled
            </div>
            <p className="mt-1 text-[10px] leading-4 text-[#849188]">
              Every push approval compares the same three-choice challenge shown on the sign-in
              screen and the mobile app.
            </p>
          </div>
        </div>
        <div className="flex justify-end border-t border-line pt-4">
          <button className="btn-primary h-9 px-4 text-[11px]" disabled={busy || !tenant}>
            <Check size={13} /> {busy ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </form>
    </div>
  );
}
