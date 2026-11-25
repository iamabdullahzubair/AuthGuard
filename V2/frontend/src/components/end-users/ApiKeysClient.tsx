'use client';

import { FormEvent, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import {
  CircleAlert,
  Code2,
  Copy,
  KeyRound,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';

type ApiKey = {
  id: string;
  name: string;
  key_prefix: string;
  environment: string;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
};

export function ApiKeysClient({
  keys: initial,
  initialError,
}: {
  keys: ApiKey[];
  initialError: string;
}) {
  const [keys, setKeys] = useState(initial);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<(ApiKey & { secret: string }) | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<null | {
    kind: 'success' | 'error';
    text: string;
  }>(initialError ? { kind: 'error', text: initialError } : null);
  const [remove, setRemove] = useState<ApiKey | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);

    try {
      const data = await apiRequest<{ apiKey: ApiKey & { secret: string } }>(
        'api-keys',
        {
          method: 'POST',
          body: JSON.stringify({
            name: form.get('name'),
            environment: form.get('environment'),
          }),
        },
      );
      setKeys((v) => [data.apiKey, ...v]);
      setNewKey(data.apiKey);
      setCreating(false);
      setNotice({
        kind: 'success',
        text: 'API key created. Copy the secret now; it is only displayed once.',
      });
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not create API key.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!remove) return;
    setBusy(true);

    try {
      await apiRequest(`api-keys/${encodeURIComponent(remove.id)}`, {
        method: 'DELETE',
      });
      setKeys((v) => v.filter((k) => k.id !== remove.id));
      setNotice({ kind: 'success', text: `${remove.name} has been revoked.` });
      setRemove(null);
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not revoke API key.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <Code2 size={14} /> Developer access
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">
            API keys
          </h1>
          <p className="mt-1.5 text-[12px] text-[#849088]">
            Issue and revoke tenant scoped credentials for end-user onboarding.
          </p>
        </div>
        <button
          onClick={() => setCreating(true)}
          className="btn-primary h-10 px-4 text-[11px]"
        >
          <Plus size={15} /> Create API key
        </button>
      </header>

      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-[11px] ${
            notice.kind === 'success'
              ? 'border-[#d3eadb] bg-[#f0faf3] text-[#286344]'
              : 'border-[#f0d2cb] bg-[#fff6f3] text-[#9b4b3c]'
          }`}
        >
          <CircleAlert size={15} />
          <span className="flex-1">{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      <section className="rounded-2xl border border-[#f0e5c6] bg-[#fffbf1] p-4">
        <div className="flex gap-3">
          <ShieldAlert size={17} className="mt-0.5 shrink-0 text-[#9a782d]" />
          <div>
            <h2 className="text-[11px] font-semibold text-[#73581e]">
              Treat API keys like passwords
            </h2>
            <p className="mt-1 text-[10px] leading-5 text-[#8a7138]">
              Keys grant access to onboarding and TOTP verification for this
              tenant. Store them in your server’s secret manager, send them in
              the <code className="font-semibold">X-API-Key</code> header, and
              revoke keys that are no longer used. The full value is shown only
              once.
            </p>
          </div>
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-[#edf1ee] px-5 py-4">
          <h2 className="text-[12px] font-semibold text-[#304037]">
            Tenant API credentials{' '}
            <span className="ml-1 rounded-full bg-[#f0f4f1] px-2 py-0.5 text-[9px] text-[#77867c]">
              {keys.length}
            </span>
          </h2>
          <p className="mt-1 text-[10px] text-[#98a39c]">
            Credentials are hashed at rest and cannot be recovered after
            creation.
          </p>
        </div>

        {keys.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <KeyRound size={22} className="mx-auto text-[#71917f]" />
            <div className="mt-3 text-[13px] font-semibold text-[#34453c]">
              No API keys yet
            </div>
            <p className="mt-1 text-[11px] text-[#8b9890]">
              Create a key to onboard end users from your application server.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left">
              <thead>
                <tr className="bg-[#fafcfa] text-[9px] font-bold uppercase tracking-[.12em] text-[#99a49d]">
                  <th className="px-5 py-3">Key</th>
                  <th className="px-4 py-3">Environment</th>
                  <th className="px-4 py-3">Last used</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eff2f0]">
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-5 py-3.5">
                      <div className="text-[11px] font-semibold text-[#34443b]">
                        {k.name}
                      </div>
                      <code className="mt-1 block text-[10px] text-[#8b9890]">
                        {k.key_prefix}••••••••••••
                      </code>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="status-pill bg-[#e9f6ed] text-[#347555]">
                        {k.environment}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#8e9a92]">
                      {k.last_used_at ? (
                        <ClientDateTime value={k.last_used_at} />
                      ) : (
                        <span>Never</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#8e9a92]">
                      <ClientDateTime value={k.created_at} />
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        onClick={() => setRemove(k)}
                        aria-label={`Revoke ${k.name}`}
                        className="rounded-lg p-2 text-[#9b817b] hover:bg-[#fff2ef] hover:text-[#bd5543]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card p-5">
        <h2 className="text-[12px] font-semibold text-[#304037]">
          Onboard an end user
        </h2>
        <p className="mt-1 text-[10px] text-[#87938b]">
          Create an end user and a TOTP enrollment with this tenant key.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-[#18382e] p-4 text-[10px] leading-5 text-[#d7eadf]">
          {`curl -X POST "$AUTHGUARD_API/api/v2/integration/users" \\\n  -H "X-API-Key: $AUTHGUARD_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"email":"user@example.com","externalId":"customer-user-123"}'`}
        </pre>
        <p className="mt-3 text-[10px] leading-5 text-[#87938b]">
          The response contains the enrollment ID, provisioning URI and setup
          secret once. Ask the end user to add it to an authenticator app, then
          submit a current code to{' '}
          <code>/api/v2/integration/users/:userId/totp/verify</code> as part of
          your sign-in flow.
        </p>
      </section>

      {creating && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#11241c]/45 p-4 backdrop-blur-[3px]">
          <section
            role="dialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[430px] rounded-[22px] bg-white p-6"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[18px] font-semibold text-[#203229]">
                Create tenant API key
              </h2>
              <button onClick={() => setCreating(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={create} className="mt-5 space-y-4">
              <div>
                <label htmlFor="key-name" className="label">
                  Key name
                </label>
                <input
                  id="key-name"
                  name="name"
                  className="field text-[12px]"
                  placeholder="Production onboarding"
                  minLength={2}
                  maxLength={80}
                  required
                />
              </div>
              <div>
                <label htmlFor="key-environment" className="label">
                  Environment
                </label>
                <select
                  id="key-environment"
                  name="environment"
                  className="field h-10 text-[12px]"
                  defaultValue="live"
                >
                  <option value="live">Live</option>
                  <option value="test">Test</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 border-t border-[#edf1ee] pt-4">
                <button
                  type="button"
                  className="btn-secondary h-9 px-4 text-[11px]"
                  onClick={() => setCreating(false)}
                >
                  Cancel
                </button>
                <button
                  className="btn-primary h-9 px-4 text-[11px]"
                  disabled={busy}
                >
                  {busy ? 'Creating…' : 'Create key'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {newKey && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#11241c]/50 p-4 backdrop-blur-[3px]">
          <section
            role="alertdialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[500px] rounded-[22px] bg-white p-6"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fff5dd] text-[#94722a]">
              <KeyRound size={18} />
            </div>
            <h2 className="mt-4 text-[18px] font-semibold text-[#24352c]">
              Copy your API key
            </h2>
            <p className="mt-2 text-[11px] leading-5 text-[#79867e]">
              This is the only time the full key will be shown. Store it in a
              secure environment variable before closing.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#e3eae5] bg-[#fafcfa] p-3">
              <code className="min-w-0 flex-1 break-all text-[10px] text-[#304037]">
                {newKey.secret}
              </code>
              <button
                onClick={() => navigator.clipboard.writeText(newKey.secret)}
                aria-label="Copy API key"
                className="rounded-lg p-2 text-[#668273] hover:bg-white"
              >
                <Copy size={14} />
              </button>
            </div>
            <button
              onClick={() => setNewKey(null)}
              className="btn-primary mt-5 h-10 w-full justify-center text-[11px]"
            >
              I have saved the key
            </button>
          </section>
        </div>
      )}

      {remove && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#11241c]/45 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[400px] rounded-[22px] bg-white p-6"
          >
            <h2 className="text-[17px] font-semibold text-[#24352c]">
              Revoke this API key?
            </h2>
            <p className="mt-2 text-[11px] leading-5 text-[#79867e]">
              Requests using <strong>{remove.name}</strong> will stop working
              immediately.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                className="btn-secondary h-9 px-4 text-[11px]"
                onClick={() => setRemove(null)}
              >
                Cancel
              </button>
              <button
                className="h-9 rounded-[10px] bg-[#b94e3c] px-4 text-[11px] font-semibold text-white"
                disabled={busy}
                onClick={revoke}
              >
                Revoke key
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

import { FormEvent, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import {
  CircleAlert,
  Code2,
  Copy,
  KeyRound,
  Plus,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';

type ApiKey = {
  id: string;
  name: string;
  key_prefix: string;
  environment: string;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
};

export function ApiKeysClient({
  keys: initial,
  initialError,
}: {
  keys: ApiKey[];
  initialError: string;
}) {
  const [keys, setKeys] = useState(initial);
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<(ApiKey & { secret: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<null | { kind: 'success' | 'error'; text: string }>(
    initialError ? { kind: 'error', text: initialError } : null
  );
  const [remove, setRemove] = useState<ApiKey | null>(null);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);

    try {
      const data = await apiRequest<{ apiKey: ApiKey & { secret: string } }>('api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: form.get('name'),
          environment: form.get('environment'),
        }),
      });
      setKeys((v) => [data.apiKey, ...v]);
      setNewKey(data.apiKey);
      setCreating(false);
      setNotice({
        kind: 'success',
        text: 'API key created. Copy the secret now; it is only displayed once.',
      });
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not create API key.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!remove) return;
    setBusy(true);

    try {
      await apiRequest(`api-keys/${encodeURIComponent(remove.id)}`, {
        method: 'DELETE',
      });
      setKeys((v) => v.filter((k) => k.id !== remove.id));
      setNotice({ kind: 'success', text: `${remove.name} has been revoked.` });
      setRemove(null);
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not revoke API key.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <Code2 size={14} /> Developer access
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">
            API keys
          </h1>
          <p className="mt-1.5 text-[12px] text-[#849088]">
            Issue and revoke tenant scoped credentials for end-user onboarding.
          </p>
        </div>
        <button
          onClick={() => setCreating(true)}
          className="btn-primary h-10 px-4 text-[11px]"
        >
          <Plus size={15} /> Create API key
        </button>
      </header>

      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-[11px] ${
            notice.kind === 'success'
              ? 'border-[#d3eadb] bg-[#f0faf3] text-[#286344]'
              : 'border-[#f0d2cb] bg-[#fff6f3] text-[#9b4b3c]'
          }`}
        >
          <CircleAlert size={15} />
          <span className="flex-1">{notice.text}</span>
          <button onClick={() => setNotice(null)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      )}

      <section className="rounded-2xl border border-[#f0e5c6] bg-[#fffbf1] p-4">
        <div className="flex gap-3">
          <ShieldAlert size={17} className="mt-0.5 shrink-0 text-[#9a782d]" />
          <div>
            <h2 className="text-[11px] font-semibold text-[#73581e]">
              Treat API keys like passwords
            </h2>
            <p className="mt-1 text-[10px] leading-5 text-[#8a7138]">
              Keys grant access to onboarding and TOTP verification for this tenant. Store
              them in your server’s secret manager, send them in the{' '}
              <code className="font-semibold">X-API-Key</code> header, and revoke keys that
              are no longer used. The full value is shown only once.
            </p>
          </div>
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-[#edf1ee] px-5 py-4">
          <h2 className="text-[12px] font-semibold text-[#304037]">
            Tenant API credentials{' '}
            <span className="ml-1 rounded-full bg-[#f0f4f1] px-2 py-0.5 text-[9px] text-[#77867c]">
              {keys.length}
            </span>
          </h2>
          <p className="mt-1 text-[10px] text-[#98a39c]">
            Credentials are hashed at rest and cannot be recovered after creation.
          </p>
        </div>

        {keys.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <KeyRound size={22} className="mx-auto text-[#71917f]" />
            <div className="mt-3 text-[13px] font-semibold text-[#34453c]">
              No API keys yet
            </div>
            <p className="mt-1 text-[11px] text-[#8b9890]">
              Create a key to onboard end users from your application server.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left">
              <thead>
                <tr className="bg-[#fafcfa] text-[9px] font-bold uppercase tracking-[.12em] text-[#99a49d]">
                  <th className="px-5 py-3">Key</th>
                  <th className="px-4 py-3">Environment</th>
                  <th className="px-4 py-3">Last used</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eff2f0]">
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-5 py-3.5">
                      <div className="text-[11px] font-semibold text-[#34443b]">
                        {k.name}
                      </div>
                      <code className="mt-1 block text-[10px] text-[#8b9890]">
                        {k.key_prefix}••••••••••••
                      </code>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="status-pill bg-[#e9f6ed] text-[#347555]">
                        {k.environment}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#8e9a92]">
                      {k.last_used_at ? (
                        <ClientDateTime value={k.last_used_at} />
                      ) : (
                        <span>Never</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#8e9a92]">
                      <ClientDateTime value={k.created_at} />
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        onClick={() => setRemove(k)}
                        aria-label={`Revoke ${k.name}`}
                        className="rounded-lg p-2 text-[#9b817b] hover:bg-[#fff2ef] hover:text-[#bd5543]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card p-5">
        <h2 className="text-[12px] font-semibold text-[#304037]">Onboard an end user</h2>
        <p className="mt-1 text-[10px] text-[#87938b]">
          Create an end user and a TOTP enrollment with this tenant key.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-[#18382e] p-4 text-[10px] leading-5 text-[#d7eadf]">
          {`curl -X POST "$AUTHGUARD_API/api/v2/integration/users" \\\n  -H "X-API-Key: $AUTHGUARD_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"email":"user@example.com","externalId":"customer-user-123"}'`}
        </pre>
        <p className="mt-3 text-[10px] leading-5 text-[#87938b]">
          The response contains the enrollment ID, provisioning URI and setup secret once.
          Ask the end user to add it to an authenticator app, then submit a current code to{' '}
          <code>/api/v2/integration/users/:userId/totp/verify</code> as part of your sign-in flow.
        </p>
      </section>

      {creating && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#11241c]/45 p-4 backdrop-blur-[3px]">
          <section
            role="dialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[430px] rounded-[22px] bg-white p-6"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[18px] font-semibold text-[#203229]">
                Create tenant API key
              </h2>
              <button onClick={() => setCreating(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={create} className="mt-5 space-y-4">
              <div>
                <label htmlFor="key-name" className="label">
                  Key name
                </label>
                <input
                  id="key-name"
                  name="name"
                  className="field text-[12px]"
                  placeholder="Production onboarding"
                  minLength={2}
                  maxLength={80}
                  required
                />
              </div>
              <div>
                <label htmlFor="key-environment" className="label">
                  Environment
                </label>
                <select
                  id="key-environment"
                  name="environment"
                  className="field h-10 text-[12px]"
                  defaultValue="live"
                >
                  <option value="live">Live</option>
                  <option value="test">Test</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 border-t border-[#edf1ee] pt-4">
                <button
                  type="button"
                  className="btn-secondary h-9 px-4 text-[11px]"
                  onClick={() => setCreating(false)}
                >
                  Cancel
                </button>
                <button className="btn-primary h-9 px-4 text-[11px]" disabled={busy}>
                  {busy ? 'Creating…' : 'Create key'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {newKey && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#11241c]/50 p-4 backdrop-blur-[3px]">
          <section
            role="alertdialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[500px] rounded-[22px] bg-white p-6"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fff5dd] text-[#94722a]">
              <KeyRound size={18} />
            </div>
            <h2 className="mt-4 text-[18px] font-semibold text-[#24352c]">
              Copy your API key
            </h2>
            <p className="mt-2 text-[11px] leading-5 text-[#79867e]">
              This is the only time the full key will be shown. Store it in a secure
              environment variable before closing.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#e3eae5] bg-[#fafcfa] p-3">
              <code className="min-w-0 flex-1 break-all text-[10px] text-[#304037]">
                {newKey.secret}
              </code>
              <button
                onClick={() => navigator.clipboard.writeText(newKey.secret)}
                aria-label="Copy API key"
                className="rounded-lg p-2 text-[#668273] hover:bg-white"
              >
                <Copy size={14} />
              </button>
            </div>
            <button
              onClick={() => setNewKey(null)}
              className="btn-primary mt-5 h-10 w-full justify-center text-[11px]"
            >
              I have saved the key
            </button>
          </section>
        </div>
      )}

      {remove && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[#11241c]/45 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[400px] rounded-[22px] bg-white p-6"
          >
            <h2 className="text-[17px] font-semibold text-[#24352c]">
              Revoke this API key?
            </h2>
            <p className="mt-2 text-[11px] leading-5 text-[#79867e]">
              Requests using <strong>{remove.name}</strong> will stop working immediately.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                className="btn-secondary h-9 px-4 text-[11px]"
                onClick={() => setRemove(null)}
              >
                Cancel
              </button>
              <button
                className="h-9 rounded-[10px] bg-[#b94e3c] px-4 text-[11px] font-semibold text-white"
                disabled={busy}
                onClick={revoke}
              >
                Revoke key
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
