'use client';

import { FormEvent, useState } from 'react';
import { Check, Paintbrush, ShieldCheck } from 'lucide-react';
import { apiRequest } from '@/lib/api';

type TenantSettings = {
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
        <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
          <Paintbrush size={14} /> Workspace settings
        </div>
        <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">
          Branding and sign-in
        </h1>
        <p className="mt-1.5 text-[12px] text-[#849088]">
          Set the name and colors shown when users enroll an AuthGuard factor.
        </p>
      </header>

      {notice && (
        <div
          role="status"
          className="rounded-xl border border-[#dce9e0] bg-white px-4 py-3 text-[11px] text-[#426552]"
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
          <p className="mt-1.5 text-[10px] text-[#8b9890]">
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
              className="h-10 w-12 rounded-lg border border-[#dce5df] bg-white p-1"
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
            <div className="text-[10px] font-semibold text-[#405247]">
              Number matching is enabled
            </div>
            <p className="mt-1 text-[9px] leading-4 text-[#849188]">
              Every push approval compares the same three-choice challenge shown on the sign-in
              screen and the mobile app.
            </p>
          </div>
        </div>
        <div className="flex justify-end border-t border-[#edf1ee] pt-4">
          <button className="btn-primary h-9 px-4 text-[10px]" disabled={busy || !tenant}>
            <Check size={13} /> {busy ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      </form>
    </div>
  );
}
