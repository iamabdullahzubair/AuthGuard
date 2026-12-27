'use client';

import { FormEvent, useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { SelectField } from '@/components/ui/SelectField';
import {
  AlertTriangle,
  Check,
  CircleAlert,
  Code2,
  Copy,
  Globe,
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
  ip_allowlist?: string[];
  ipAllowlist?: string[];
  expiryStatus?: 'never' | 'active' | 'expiring_soon' | 'expired';
  daysUntilExpiry?: number | null;
  expiry_warning_sent_at?: string | null;
};

const EXPIRY_WARNING_DAYS = 7;

function parseIpAllowlistInput(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getKeyAllowlist(key: ApiKey): string[] {
  return key.ipAllowlist ?? key.ip_allowlist ?? [];
}

function getKeyExpiryMeta(key: ApiKey, nowMs: number | null) {
  if (!key.expires_at) {
    return { status: 'never' as const, daysRemaining: null as number | null };
  }
  if (nowMs === null) {
    if (key.expiryStatus) {
      return { status: key.expiryStatus, daysRemaining: key.daysUntilExpiry ?? null };
    }
    return {
      status: key.is_expired ? ('expired' as const) : ('active' as const),
      daysRemaining: key.daysUntilExpiry ?? null,
    };
  }
  const msRemaining = new Date(key.expires_at).getTime() - nowMs;
  if (msRemaining <= 0) {
    return { status: 'expired' as const, daysRemaining: 0 };
  }
  const daysRemaining = Math.ceil(msRemaining / (24 * 60 * 60 * 1000));
  if (daysRemaining <= EXPIRY_WARNING_DAYS) {
    return { status: 'expiring_soon' as const, daysRemaining };
  }
  return { status: 'active' as const, daysRemaining };
}

const apiScopes = [
  ['users:read', 'Look up user and enrollment status'],
  ['users:write', 'Create users and start enrollment'],
  ['users:manage', 'Disable, delete, reset factors, revoke devices'],
  ['mfa:verify', 'Verify enrollment and TOTP codes'],
  ['recovery:verify', 'Verify one-time recovery (backup) codes'],
  ['trusted_devices:manage', 'Issue, verify, and revoke trusted ("Remember me") devices'],
  ['passkeys:manage', 'Register and authenticate WebAuthn passkeys'],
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
  const [ipAllowlistInput, setIpAllowlistInput] = useState('');
  const [editAllowlistTarget, setEditAllowlistTarget] = useState<ApiKey | null>(null);
  const [editAllowlistInput, setEditAllowlistInput] = useState('');
  const [newKey, setNewKey] = useState<(ApiKey & { secret: string }) | null>(null);
  const [copied, setCopied] = useState(false);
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
  const expiringSoonKeys = keys
    .filter((key) => isUsable(key))
    .map((key) => ({ key, meta: getKeyExpiryMeta(key, clientNow) }))
    .filter(({ meta }) => meta.status === 'expiring_soon')
    .sort((a, b) => (a.meta.daysRemaining ?? 99) - (b.meta.daysRemaining ?? 99));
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
          ipAllowlist: parseIpAllowlistInput(ipAllowlistInput),
        }),
      });
      setKeys((v) => [data.apiKey, ...v]);
      setNewKey(data.apiKey);
      setCreating(false);
      setEnvironment('live');
      setScopes(recommendedScopes);
      setExpiresInDays('365');
      setIpAllowlistInput('');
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

  async function saveAllowlist(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editAllowlistTarget) return;
    setBusy(true);
    setNotice(null);
    try {
      const ipAllowlist = parseIpAllowlistInput(editAllowlistInput);
      const data = await apiRequest<{ key: ApiKey }>(
        `api-keys/${encodeURIComponent(editAllowlistTarget.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ ipAllowlist }),
        }
      );
      setKeys((current) =>
        current.map((key) => (key.id === editAllowlistTarget.id ? data.key : key))
      );
      setEditAllowlistTarget(null);
      setEditAllowlistInput('');
      setNotice({
        kind: 'success',
        text: ipAllowlist.length
          ? `IP allowlist updated (${ipAllowlist.length} ${ipAllowlist.length === 1 ? 'entry' : 'entries'}).`
          : 'IP allowlist cleared. This key can now be used from any IP address.',
      });
    } catch (e) {
      setNotice({
        kind: 'error',
        text: e instanceof Error ? e.message : 'Could not update IP allowlist.',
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

      {expiringSoonKeys.length > 0 && (
        <section
          role="alert"
          className="rounded-2xl border border-[#f2d0a7] bg-[#fff7ed] p-4"
        >
          <div className="flex gap-3">
            <AlertTriangle size={17} className="mt-0.5 shrink-0 text-[#b45309]" />
            <div className="min-w-0">
              <h2 className="text-[12px] font-semibold text-[#92400e]">
                {expiringSoonKeys.length === 1
                  ? '1 API key is expiring soon'
                  : `${expiringSoonKeys.length} API keys are expiring soon`}
              </h2>
              <p className="mt-1 text-[11px] leading-5 text-[#9a5b13]">
                Rotate expiring keys before they stop working:{' '}
                {expiringSoonKeys.map(({ key, meta }, index) => (
                  <span key={key.id}>
                    {index > 0 ? ', ' : ''}
                    <strong className="font-semibold text-[#78350f]">{key.name}</strong> (
                    {meta.daysRemaining === 1 ? '1 day' : `${meta.daysRemaining} days`} remaining)
                  </span>
                ))}
                .
              </p>
            </div>
          </div>
        </section>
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
                  <th className="px-4 py-3">IP allowlist</th>
                  <th className="px-4 py-3">Expires</th>
                  <th className="px-4 py-3">Last used</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredKeys.map((k) => {
                  const expiryMeta = getKeyExpiryMeta(k, clientNow);
                  const allowlist = getKeyAllowlist(k);
                  return (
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
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`status-pill ${
                            isUsable(k)
                              ? 'bg-wash text-iris'
                              : 'bg-[#fff1e9] text-[#a45b39]'
                          }`}
                        >
                          {isUsable(k) ? 'Active' : isExpired(k) ? 'Expired' : 'Revoked'}
                        </span>
                        {isUsable(k) && expiryMeta.status === 'expiring_soon' && (
                          <span className="status-pill bg-[#fff3e0] text-[#b45309]">
                            Expiring soon
                          </span>
                        )}
                      </div>
                      {k.revoked_at && (
                        <div className="mt-1 text-[10px] text-[#9a8a7d]">
                          Revoked <ClientDateTime value={k.revoked_at} />
                        </div>
                      )}
                      {isUsable(k) &&
                        expiryMeta.status === 'expiring_soon' &&
                        expiryMeta.daysRemaining !== null && (
                          <div className="mt-1 text-[10px] text-[#b45309]">
                            {expiryMeta.daysRemaining === 1
                              ? 'Expires in 1 day'
                              : `Expires in ${expiryMeta.daysRemaining} days`}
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
                    <td className="px-4 py-3.5">
                      <span
                        title={
                          allowlist.length > 0
                            ? allowlist.join(', ')
                            : 'Allowed from any IP address'
                        }
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium ${
                          allowlist.length > 0
                            ? 'bg-[#eef6f0] text-iris'
                            : 'bg-[#f1f5f2] text-[#607268]'
                        }`}
                      >
                        <Globe size={11} />
                        {allowlist.length > 0
                          ? `${allowlist.length} ${allowlist.length === 1 ? 'IP/CIDR' : 'IPs/CIDRs'}`
                          : 'Any IP'}
                      </span>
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
                          <>
                            <button
                              onClick={() => {
                                setNotice(null);
                                setEditAllowlistTarget(k);
                                setEditAllowlistInput(allowlist.join('\n'));
                              }}
                              aria-label={`Edit IP allowlist for ${k.name}`}
                              title="Edit IP allowlist"
                              className="rounded-lg p-2 text-[#668273] hover:bg-[#eef6f0] hover:text-iris"
                            >
                              <Globe size={14} />
                            </button>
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
                          </>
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
                  );
                })}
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
        <Modal
          open
          size="lg"
          icon={<KeyRound size={18} />}
          title="Create tenant API key"
          subtitle="Issue a scoped credential for your backend integration."
          onClose={() => setCreating(false)}
        >
          <form onSubmit={create} className="space-y-5">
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
            <div className="grid gap-4 sm:grid-cols-2">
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
                <span className="label">Key expiry</span>
                <SelectField
                  ariaLabel="Key expiry"
                  value={expiresInDays}
                  onChange={setExpiresInDays}
                  className="h-10 text-[12px]"
                  options={[
                    { value: '30', label: '30 days' },
                    { value: '90', label: '90 days' },
                    { value: '180', label: '180 days' },
                    { value: '365', label: '1 year', hint: 'Recommended' },
                  ]}
                />
              </div>
            </div>
            <div>
              <span className="label">Permissions</span>
              <div className="mt-2 space-y-2 rounded-xl border border-line bg-mist p-3.5">
                {apiScopes.map(([scope, description]) => (
                  <label
                    key={scope}
                    className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-[11px] text-[#607268] transition hover:bg-white/70"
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
                    <span className="min-w-0">
                      <code className="font-mono font-semibold text-ink">{scope}</code>
                      <span className="ml-2 text-muted">{description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label htmlFor="key-ip-allowlist" className="label">
                IP / CIDR allowlist <span className="font-normal text-muted">(optional)</span>
              </label>
              <textarea
                id="key-ip-allowlist"
                value={ipAllowlistInput}
                onChange={(event) => setIpAllowlistInput(event.target.value)}
                rows={3}
                placeholder={'203.0.113.10\n10.0.0.0/24\n2001:db8::/32'}
                className="field mt-1 w-full py-2 font-mono text-[11px]"
              />
              <p className="mt-1 text-[10px] leading-4 text-muted">
                Comma or newline separated IPv4/IPv6 addresses or CIDR ranges (max 50). Leave
                empty to allow requests from any IP address.
              </p>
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
        </Modal>
      )}

      {editAllowlistTarget && (
        <Modal
          open
          size="md"
          zIndexClass="z-[65]"
          icon={<Globe size={18} />}
          title="Edit IP allowlist"
          subtitle={`${editAllowlistTarget.name} · restrict key usage by source IP`}
          onClose={() => {
            setEditAllowlistTarget(null);
            setEditAllowlistInput('');
          }}
        >
          <form onSubmit={saveAllowlist} className="space-y-4">
            <div>
              <label htmlFor="edit-ip-allowlist" className="label">
                Allowed IP addresses / CIDR ranges
              </label>
              <textarea
                id="edit-ip-allowlist"
                value={editAllowlistInput}
                onChange={(event) => setEditAllowlistInput(event.target.value)}
                rows={5}
                placeholder={'203.0.113.10\n10.0.0.0/24\n2001:db8::/32'}
                className="field mt-1 w-full py-2 font-mono text-[11px]"
              />
              <p className="mt-1.5 text-[10px] leading-4 text-muted">
                Comma or newline separated (max 50 entries). Leave empty to allow requests from
                any IP address.
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                className="btn-secondary h-9 px-4 text-[12px]"
                onClick={() => {
                  setEditAllowlistTarget(null);
                  setEditAllowlistInput('');
                }}
              >
                Cancel
              </button>
              <button className="btn-primary h-9 px-4 text-[12px]" disabled={busy}>
                {busy ? 'Saving…' : 'Save allowlist'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {rotateTarget && (
        <Modal
          open
          title="Rotate API key"
          subtitle={`${rotateTarget.name} · replacement keeps the same permissions`}
          size="sm"
          zIndexClass="z-[65]"
          onClose={() => setRotateTarget(null)}
        >
            <div className="space-y-4">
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
              <p className="rounded-xl border border-line bg-mist px-3 py-2.5 text-[11px] leading-4 text-muted">
                The replacement key preserves this key&apos;s IP allowlist
                {(() => {
                  const list = getKeyAllowlist(rotateTarget);
                  return list.length > 0
                    ? ` (${list.length} ${list.length === 1 ? 'entry' : 'entries'}).`
                    : ' (currently allowed from any IP).';
                })()}
              </p>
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
        </Modal>
      )}

      {newKey && (
        <Modal
          open
          role="alertdialog"
          size="md"
          zIndexClass="z-[70]"
          icon={<KeyRound size={18} />}
          iconTone="bg-[#fff5dd] text-[#94722a]"
          title="Copy your API key"
          subtitle="This is the only time the full key will be shown. Store it in a secure environment variable before closing."
          closeOnBackdrop={false}
          showCloseButton={false}
          onClose={() => {
            setCopied(false);
            setNewKey(null);
          }}
        >
          <div className="flex items-center gap-2 rounded-xl border border-[#e3eae5] bg-mist p-3">
            <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-ink">
              {newKey.secret}
            </code>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(newKey.secret);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                } catch {
                  setCopied(false);
                }
              }}
              aria-label={copied ? 'API key copied' : 'Copy API key'}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                copied
                  ? 'border-[#b9e0c6] bg-[#eef9f1] text-[#21633a]'
                  : 'border-line bg-white text-[#53685d] hover:border-[#cfdcd3] hover:text-ink'
              }`}
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setCopied(false);
              setNewKey(null);
            }}
            className="btn-primary mt-5 h-10 w-full justify-center text-[12px]"
          >
            I have saved the key
          </button>
        </Modal>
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
