'use client';

import { FormEvent, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SelectField } from '@/components/ui/SelectField';
import {
  CircleAlert,
  Code2,
  Copy,
  KeyRound,
  Plus,
  Search,
  ShieldAlert,
  RotateCw,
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
  revoked_at: string | null;
  scopes: string[];
  expires_at: string | null;
  is_expired: boolean;
};

const apiScopes = [
  ['users:read', 'Look up user and enrollment status'],
  ['users:write', 'Create users and start enrollment'],
  ['users:manage', 'Disable, delete, reset factors, revoke devices'],
  ['mfa:verify', 'Verify enrollment and TOTP codes'],
  ['push:request', 'Create and poll push login challenges'],
] as const;
const recommendedScopes = ['users:read', 'users:write', 'mfa:verify'];

export function ApiKeysClient({
  keys: initial,
  initialError,
}: {
  keys: ApiKey[];
  initialError: string;
}) {
  const [keys, setKeys] = useState(initial);
  const [clientNow, setClientNow] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [environment, setEnvironment] = useState<'live' | 'test'>('live');
  const [scopes, setScopes] = useState<string[]>(recommendedScopes);
  const [expiresInDays, setExpiresInDays] = useState('365');
  const [newKey, setNewKey] = useState<(ApiKey & { secret: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<null | {
    kind: 'success' | 'error';
    text: string;
  }>(initialError ? { kind: 'error', text: initialError } : null);
  const [remove, setRemove] = useState<ApiKey | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ApiKey | null>(null);
  const [gracePeriodHours, setGracePeriodHours] = useState('24');
  const [rotationExpiresInDays, setRotationExpiresInDays] = useState('365');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'revoked' | 'expired'>('all');
  const [environmentFilter, setEnvironmentFilter] = useState<'all' | 'live' | 'test'>('all');
  useEffect(() => {
    const update = () => setClientNow(Date.now());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, []);
  const isExpired = (key: ApiKey) =>
    clientNow === null
      ? key.is_expired
      : Boolean(key.expires_at && new Date(key.expires_at).getTime() <= clientNow);
  const isUsable = (key: ApiKey) => key.is_active && !key.revoked_at && !isExpired(key);
  const filteredKeys = keys.filter((key) => {
    const matchesSearch = `${key.name} ${key.key_prefix}`
      .toLowerCase()
      .includes(search.toLowerCase());
    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'active' && isUsable(key)) ||
      (statusFilter === 'revoked' && (!key.is_active || Boolean(key.revoked_at))) ||
      (statusFilter === 'expired' && isExpired(key));
    const matchesEnvironment = environmentFilter === 'all' || key.environment === environmentFilter;
    return matchesSearch && matchesStatus && matchesEnvironment;
  });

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
          scopes,
          expiresInDays: Number(expiresInDays),
        }),
      });
      setKeys((v) => [data.apiKey, ...v]);
      setNewKey(data.apiKey);
      setCreating(false);
      setEnvironment('live');
      setScopes(recommendedScopes);
      setExpiresInDays('365');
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

  async function rotate() {
    if (!rotateTarget) return;
    setBusy(true);
    setNotice(null);
    try {
      const data = await apiRequest<{
        apiKey: ApiKey & { secret: string };
        previousKey: ApiKey;
      }>(`api-keys/${encodeURIComponent(rotateTarget.id)}/rotate`, {
        method: 'POST',
        body: JSON.stringify({
          gracePeriodHours: Number(gracePeriodHours),
          expiresInDays: Number(rotationExpiresInDays),
        }),
      });
      setKeys((current) => [
        data.apiKey,
        ...current.map((key) => (key.id === data.previousKey.id ? data.previousKey : key)),
      ]);
      setNewKey(data.apiKey);
      setRotateTarget(null);
      setNotice({
        kind: 'success',
        text: 'Replacement key created. Copy it now; the previous key has a limited grace period.',
      });
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not rotate API key.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!remove) return;
    setBusy(true);
    setNotice(null);

    try {
      if (isUsable(remove)) {
        const result = await apiRequest<{ key: ApiKey }>(
          `api-keys/${encodeURIComponent(remove.id)}`,
          { method: 'DELETE' }
        );
        setKeys((v) => v.map((key) => (key.id === remove.id ? result.key : key)));
        setNotice({
          kind: 'success',
          text: `${remove.name} has been revoked and added to history.`,
        });
      } else {
        await apiRequest(`api-keys/${encodeURIComponent(remove.id)}/permanent`, {
          method: 'DELETE',
        });
        setKeys((v) => v.filter((key) => key.id !== remove.id));
        setNotice({
          kind: 'success',
          text: `${remove.name} was permanently removed from key history.`,
        });
      }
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
          <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.14em] text-iris">
            <Code2 size={14} /> Developer access
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-ink">API keys</h1>
          <p className="mt-1.5 text-[12px] text-muted">
            Issue and revoke tenant scoped credentials for end-user onboarding.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/dashboard/api-reference" className="btn-secondary h-10 px-4 text-[12px]">
            <Code2 size={14} /> API reference
          </a>
          <button onClick={() => setCreating(true)} className="btn-primary h-10 px-4 text-[12px]">
            <Plus size={15} /> Create API key
          </button>
        </div>
      </header>

      {notice && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-4 py-3 text-[12px] ${
            notice.kind === 'success'
              ? 'border-[#d3eadb] bg-[#f0faf3] text-iris'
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
            <h2 className="text-[12px] font-semibold text-[#73581e]">
              Treat API keys like passwords
            </h2>
            <p className="mt-1 text-[11px] leading-5 text-[#8a7138]">
              Keys grant only their selected permissions for this tenant. Store them in your
              server’s secret manager, send them in the{' '}
              <code className="font-semibold">X-API-Key</code> header, and revoke keys that are no
              longer used. The full value is shown only once.
            </p>
          </div>
        </div>
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-line px-5 py-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-[12px] font-semibold text-ink">
                Tenant API credentials{' '}
                <span className="ml-1 rounded-full bg-[#f0f4f1] px-2 py-0.5 text-[10px] text-[#77867c]">
                  {filteredKeys.length} / {keys.length}
                </span>
              </h2>
              <p className="mt-1 text-[11px] text-muted">
                Active credentials and revoked-key history. Secrets are hashed and cannot be
                recovered.
              </p>
            </div>
          </div>
          <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(220px,1fr)_150px_150px]">
            <label className="relative block">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#93a098]"
              />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name or key prefix"
                aria-label="Search API keys"
                className="field h-9 w-full pl-9 text-[12px]"
              />
            </label>
            <SelectField
              value={statusFilter}
              onChange={(value) => setStatusFilter(value as typeof statusFilter)}
              aria-label="Filter by key status"
              className="h-9 text-[12px]"
              options={[
                { value: 'all', label: 'All statuses' },
                { value: 'active', label: 'Active' },
                { value: 'revoked', label: 'Revoked history' },
                { value: 'expired', label: 'Expired' },
              ]}
            />
            <SelectField
              value={environmentFilter}
              onChange={(value) => setEnvironmentFilter(value as typeof environmentFilter)}
              aria-label="Filter by environment"
              className="h-9 text-[12px]"
              options={[
                { value: 'all', label: 'All environments' },
                { value: 'live', label: 'Live' },
                { value: 'test', label: 'Test' },
              ]}
            />
          </div>
        </div>

        {keys.length === 0 ? (
          <div className="px-5 py-14 text-center">
            <KeyRound size={22} className="mx-auto text-[#71917f]" />
            <div className="mt-3 text-[13px] font-semibold text-[#34453c]">No API keys yet</div>
            <p className="mt-1 text-[12px] text-muted">
              Create a key to onboard end users from your application server.
            </p>
          </div>
        ) : filteredKeys.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <Search size={20} className="mx-auto text-muted" />
            <p className="mt-3 text-[12px] font-semibold text-[#34453c]">No matching API keys</p>
            <p className="mt-1 text-[11px] text-muted">
              Change or clear the filters to see other keys.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1060px] text-left">
              <thead>
                <tr className="bg-mist text-[10px] font-bold uppercase tracking-[.12em] text-muted">
                  <th className="px-5 py-3">Key</th>
                  <th className="px-4 py-3">Environment</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Permissions</th>
                  <th className="px-4 py-3">Expires</th>
                  <th className="px-4 py-3">Last used</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredKeys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-5 py-3.5">
                      <div className="text-[12px] font-semibold text-ink">{k.name}</div>
                      <code className="mt-1 block text-[11px] text-muted">
                        {k.key_prefix}••••••••••••
                      </code>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="status-pill bg-wash text-iris">
                        {k.environment}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`status-pill ${isUsable(k) ? 'bg-wash text-iris' : 'bg-[#fff1e9] text-[#a45b39]'}`}
                      >
                        {isUsable(k) ? 'Active' : isExpired(k) ? 'Expired' : 'Revoked'}
                      </span>
                      {k.revoked_at && (
                        <div className="mt-1 text-[10px] text-[#9a8a7d]">
                          Revoked <ClientDateTime value={k.revoked_at} />
                        </div>
                      )}
                    </td>
                    <td className="max-w-[210px] px-4 py-3.5">
                      <div className="flex flex-wrap gap-1">
                        {k.scopes.map((scope) => (
                          <span
                            key={scope}
                            className="rounded-md bg-[#f1f5f2] px-1.5 py-1 font-mono text-[9px] text-[#607268]"
                          >
                            {scope}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-[11px] text-muted">
                      {k.expires_at ? <ClientDateTime value={k.expires_at} /> : 'No expiry'}
                    </td>
                    <td className="px-4 py-3.5 text-[11px] text-muted">
                      {k.last_used_at ? (
                        <ClientDateTime value={k.last_used_at} />
                      ) : (
                        <span>Never</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-[11px] text-muted">
                      <ClientDateTime value={k.created_at} />
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="flex justify-end gap-1">
                        {isUsable(k) && (
                          <button
                            onClick={() => {
                              setNotice(null);
                              setRotateTarget(k);
                            }}
                            aria-label={`Rotate ${k.name}`}
                            title="Rotate key"
                            className="rounded-lg p-2 text-[#668273] hover:bg-[#eef6f0] hover:text-iris"
                          >
                            <RotateCw size={14} />
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setNotice(null);
                            setRemove(k);
                          }}
                          aria-label={
                            isUsable(k)
                              ? `Revoke ${k.name}`
                              : `Permanently delete ${k.name} history`
                          }
                          title={isUsable(k) ? 'Revoke key' : 'Permanently delete history'}
                          className="rounded-lg p-2 text-[#9b817b] hover:bg-[#fff2ef] hover:text-[#bd5543]"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card p-5">
        <h2 className="text-[12px] font-semibold text-ink">Onboard an end user</h2>
        <p className="mt-1 text-[11px] text-muted">
          Create an end user and a TOTP enrollment with this tenant key.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-midnight p-4 text-[11px] leading-5 text-[#d7eadf]">
          {`curl -X POST "$AUTHGUARD_API/api/v2/integration/users" \\\n  -H "X-API-Key: $AUTHGUARD_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"email":"user@example.com","externalId":"customer-user-123"}'`}
        </pre>
        <p className="mt-3 text-[11px] leading-5 text-muted">
          The response contains the enrollment ID, provisioning URI and setup secret once. Ask the
          end user to add it to an authenticator app, then submit a current code to{' '}
          <code>/api/v2/integration/users/:userId/totp/verify</code> as part of your sign-in flow.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="text-[12px] font-semibold text-ink">
          Approve sign-ins with AuthGuard Mobile
        </h2>
        <p className="mt-1 text-[11px] leading-5 text-muted">
          After the user has enrolled an authenticator and paired an AuthGuard mobile device, create a
          short-lived push challenge from your sign-in backend. Keep the returned challenge token
          server-side and poll with your tenant API key until the status is approved, denied or
          expired.
        </p>
        <pre className="mt-4 overflow-x-auto rounded-xl bg-midnight p-4 text-[11px] leading-5 text-[#d7eadf]">
          {`curl -X POST "$AUTHGUARD_API/api/v2/integration/users/$USER_ID/push-login-challenges" \\\n  -H "X-API-Key: $AUTHGUARD_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{}'`}
        </pre>
        <p className="mt-3 text-[11px] leading-5 text-muted">
          Display <code>challengeNumber</code> on the sign-in screen. The response includes the effective <code>verificationMode</code> and <code>overridden</code> flag. Pass <code>{'{"verificationMode":"number_entry"}'}</code> to require typed entry, or send an empty object for the workspace default. In <code>number_choice</code> the app gets three choices. In <code>number_entry</code> it gets no choices. A blocked downgrade returns 403 (PUSH_VERIFICATION_DOWNGRADE_DENIED). If no compatible device is available, 409 (PUSH_APP_UPDATE_REQUIRED) means the user must update and open the app. A wrong number denies the request. The app sends a signed-device response at{' '}
          <code>POST /api/v2/end-users/push-login/respond</code>. It signs the exact UTF-8 string{' '}
          <code>
            AuthGuard-Push-Login\nv1\n&lt;challenge_id&gt;\n&lt;nonce&gt;\n&lt;approved|denied&gt;\n&lt;chosen_number&gt;\n&lt;device_id&gt;
          </code>{' '}
          with its paired P-256 private key using ECDSA/SHA-256, then submits the decision, chosen
          number and base64url signature. Poll with{' '}
          <code>POST /api/v2/integration/push-login-challenges/:challengeId/poll</code> and{' '}
          <code>{'{"challenge_token":"..."}'}</code>. Challenges expire after one minute.
        </p>
      </section>

      {creating && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-midnight/45 p-4 backdrop-blur-[3px]">
          <section
            role="dialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[430px] rounded-[22px] bg-white p-6"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-[18px] font-semibold text-ink">Create tenant API key</h2>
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
                <span className="label">Environment</span>
                <SelectField
                  ariaLabel="Environment"
                  name="environment"
                  value={environment}
                  onChange={(value) => setEnvironment(value as 'live' | 'test')}
                  className="h-10 text-[12px]"
                  options={[
                    { value: 'live', label: 'Live', hint: 'Production' },
                    { value: 'test', label: 'Test', hint: 'Label only' },
                  ]}
                />
              </div>
              <div>
                <span className="label">Permissions</span>
                <div className="mt-2 space-y-2 rounded-xl border border-line bg-mist p-3">
                  {apiScopes.map(([scope, description]) => (
                    <label
                      key={scope}
                      className="flex items-start gap-2 text-[11px] text-[#607268]"
                    >
                      <input
                        type="checkbox"
                        checked={scopes.includes(scope)}
                        onChange={(event) =>
                          setScopes((current) =>
                            event.target.checked
                              ? [...current, scope]
                              : current.filter((value) => value !== scope)
                          )
                        }
                        className="mt-0.5"
                      />
                      <span>
                        <code className="font-mono font-semibold text-ink">{scope}</code>
                        <span className="ml-2 text-muted">{description}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <span className="label">Key expiry</span>
                <SelectField
                  ariaLabel="Key expiry"
                  value={expiresInDays}
                  onChange={setExpiresInDays}
                  className="mt-1.5 h-10 text-[12px]"
                  options={[
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                    { value: '180', label: '180 days' },
                    { value: '365', label: '1 year', hint: 'Recommended' },
                  ]}
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-line pt-4">
                <button
                  type="button"
                  className="btn-secondary h-9 px-4 text-[12px]"
                  onClick={() => setCreating(false)}
                >
                  Cancel
                </button>
                <button
                  className="btn-primary h-9 px-4 text-[12px]"
                  disabled={busy || !scopes.length}
                >
                  {busy ? 'Creating…' : 'Create key'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {rotateTarget && (
        <div className="fixed inset-0 z-[65] flex items-center justify-center bg-midnight/45 p-4 backdrop-blur-[3px]">
          <section
            role="dialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[440px] rounded-[22px] bg-white p-6"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[18px] font-semibold text-ink">Rotate API key</h2>
                <p className="mt-1 text-[11px] text-muted">
                  {rotateTarget.name} · replacement keeps the same permissions
                </p>
              </div>
              <button onClick={() => setRotateTarget(null)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <div className="mt-5 space-y-4">
              <div>
                <span className="label">Previous key grace period</span>
                <SelectField
                  ariaLabel="Previous key grace period"
                  value={gracePeriodHours}
                  onChange={setGracePeriodHours}
                  className="mt-1.5 h-10 text-[12px]"
                  options={[
                    { value: '0', label: 'Revoke immediately' },
                    { value: '1', label: '1 hour' },
                    { value: '24', label: '24 hours', hint: 'Recommended' },
                    { value: '72', label: '72 hours' },
                    { value: '168', label: '7 days' },
                  ]}
                />
                <p className="mt-1 text-[10px] leading-4 text-muted">
                  The old key stops working at the earlier of this grace period or its existing
                  expiry.
                </p>
              </div>
              <div>
                <span className="label">Replacement key expiry</span>
                <SelectField
                  ariaLabel="Replacement key expiry"
                  value={rotationExpiresInDays}
                  onChange={setRotationExpiresInDays}
                  className="mt-1.5 h-10 text-[12px]"
                  options={[
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                    { value: '180', label: '180 days' },
                    { value: '365', label: '1 year' },
                  ]}
                />
              </div>
              <div className="flex justify-end gap-2 border-t border-line pt-4">
                <button
                  className="btn-secondary h-9 px-4 text-[12px]"
                  onClick={() => setRotateTarget(null)}
                >
                  Cancel
                </button>
                <button
                  className="btn-primary h-9 px-4 text-[12px]"
                  onClick={rotate}
                  disabled={busy}
                >
                  {busy ? 'Rotating…' : 'Create replacement key'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {newKey && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-midnight/50 p-4 backdrop-blur-[3px]">
          <section
            role="alertdialog"
            aria-modal="true"
            className="surface-shadow w-full max-w-[500px] rounded-[22px] bg-white p-6"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#fff5dd] text-[#94722a]">
              <KeyRound size={18} />
            </div>
            <h2 className="mt-4 text-[18px] font-semibold text-[#24352c]">Copy your API key</h2>
            <p className="mt-2 text-[12px] leading-5 text-[#79867e]">
              This is the only time the full key will be shown. Store it in a secure environment
              variable before closing.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#e3eae5] bg-mist p-3">
              <code className="min-w-0 flex-1 break-all text-[11px] text-ink">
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
              className="btn-primary mt-5 h-10 w-full justify-center text-[12px]"
            >
              I have saved the key
            </button>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(remove)}
        title={
          remove && isUsable(remove) ? 'Revoke this API key?' : 'Delete key history permanently?'
        }
        description={
          remove && isUsable(remove)
            ? `Requests using ${remove.name} will stop working immediately. The revoked key will remain in history.`
            : remove
              ? `This permanently removes ${remove.name} from key history. Only revoked or expired keys can be deleted. The audit record of this deletion is retained.`
              : ''
        }
        confirmLabel={remove && isUsable(remove) ? 'Revoke key' : 'Delete history'}
        loading={busy}
        error={notice?.kind === 'error' ? notice.text : null}
        onCancel={() => setRemove(null)}
        onConfirm={revoke}
      />
    </div>
  );
}
