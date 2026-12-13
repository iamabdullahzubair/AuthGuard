'use client';

import { useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  CircleAlert,
  Copy,
  ExternalLink,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { SelectField } from '@/components/ui/SelectField';

type Operation = {
  id: string;
  title: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  summary: string;
  auth: 'key' | 'device';
  body?: string;
  fields?: Array<'userId' | 'challengeId' | 'email' | 'deviceId'>;
  destructive?: boolean;
};

const operations: Operation[] = [
  {
    id: 'create',
    title: 'Create user + start enrollment',
    method: 'POST',
    path: '/users',
    summary:
      'Creates a tenant user and returns their one-time authenticator setup secret and provisioning URI.',
    auth: 'key',
    body: '{\n  "email": "user@example.com",\n  "externalId": "customer-user-123"\n}',
  },
  {
    id: 'status',
    title: 'Get user enrollment status',
    method: 'GET',
    path: '/users/status?email=…',
    summary: 'Look up one user by email, username, or externalId. Provide exactly one identifier.',
    auth: 'key',
    fields: ['email'],
  },
  {
    id: 'user-status-change',
    title: 'Enable or disable user',
    method: 'PATCH',
    path: '/users/:userId/status',
    summary:
      'Disable sign-in and revoke devices, pending enrollments, and challenges; or re-enable the user.',
    auth: 'key',
    fields: ['userId'],
    body: '{\n  "status": "disabled"\n}',
  },
  {
    id: 'user-devices',
    title: 'List paired devices',
    method: 'GET',
    path: '/users/:userId/devices',
    summary: 'Lists active and revoked device IDs so you can manage PWA access.',
    auth: 'key',
    fields: ['userId'],
  },
  {
    id: 'user-delete',
    title: 'Permanently delete user',
    method: 'DELETE',
    path: '/users/:userId',
    summary: 'Permanently removes the user and cascaded MFA/device records. Audit event remains.',
    auth: 'key',
    fields: ['userId'],
    destructive: true,
  },
  {
    id: 'factor-reset',
    title: 'Reset user MFA factor',
    method: 'POST',
    path: '/users/:userId/factor/reset',
    summary: 'Removes TOTP, revokes paired devices, and cancels pending enrollments/challenges.',
    auth: 'key',
    fields: ['userId'],
    destructive: true,
    body: '{}',
  },
  {
    id: 'revoke-device',
    title: 'Revoke a paired device',
    method: 'DELETE',
    path: '/users/:userId/devices/:deviceId',
    summary: 'Revokes one PWA device so it can no longer approve sign-in requests.',
    auth: 'key',
    fields: ['userId', 'deviceId'],
    destructive: true,
  },
  {
    id: 'enroll',
    title: 'Start / rotate enrollment',
    method: 'POST',
    path: '/users/:userId/enrollments',
    summary: 'Starts authenticator or AuthGuard PWA enrollment. Setup material is sensitive.',
    auth: 'key',
    fields: ['userId'],
    body: '{\n  "mode": "authenticator"\n}',
  },
  {
    id: 'enroll-verify',
    title: 'Verify enrollment',
    method: 'POST',
    path: '/users/:userId/enrollments/verify',
    summary: 'Activates enrollment after a valid six-digit TOTP proof.',
    auth: 'key',
    fields: ['userId'],
    body: '{\n  "enrollmentId": "<enrollment-id>",\n  "code": "123456"\n}',
  },
  {
    id: 'totp',
    title: 'Verify sign-in code',
    method: 'POST',
    path: '/users/:userId/totp/verify',
    summary: 'Verifies a current TOTP code during your application sign-in flow.',
    auth: 'key',
    fields: ['userId'],
    body: '{\n  "code": "123456"\n}',
  },
  {
    id: 'push-create',
    title: 'Create PWA push challenge',
    method: 'POST',
    path: '/users/:userId/push-login-challenges',
    summary: 'Sends a number-matching request to paired PWA devices. Expires after one minute.',
    auth: 'key',
    fields: ['userId'],
    body: '{}',
  },
  {
    id: 'push-poll',
    title: 'Poll push challenge',
    method: 'POST',
    path: '/push-login-challenges/:challengeId/poll',
    summary: 'Reads approval status using the short-lived challenge token.',
    auth: 'key',
    fields: ['challengeId'],
    body: '{\n  "challenge_token": "<challenge-token>"\n}',
  },
  {
    id: 'vapid',
    title: 'Get PWA push public key',
    method: 'GET',
    path: '/end-users/enrollments/vapid-public-key',
    summary: 'Returns the public VAPID key for browser push subscription.',
    auth: 'device',
  },
  {
    id: 'pwa-complete',
    title: 'Complete PWA pairing',
    method: 'POST',
    path: '/end-users/enrollments/complete',
    summary: 'PWA submits its push subscription, P-256 public key, pairing token, and TOTP proof.',
    auth: 'device',
    body: '{\n  "enroll_token": "<pairing-token>",\n  "push_subscription": { "endpoint": "https://push.example/subscription", "keys": { "p256dh": "<base64url>", "auth": "<base64url>" } },\n  "public_key": { "kty": "EC", "crv": "P-256", "x": "<base64url>", "y": "<base64url>" },\n  "device_name": "User phone",\n  "totp_code": "123456"\n}',
  },
  {
    id: 'push-details',
    title: 'Get PWA challenge details',
    method: 'GET',
    path: '/end-users/push-login/:challengeId',
    summary: 'PWA reads the challenge nonce and number choices before signing a decision.',
    auth: 'device',
    fields: ['challengeId'],
  },
  {
    id: 'push-respond',
    title: 'Submit signed PWA decision',
    method: 'POST',
    path: '/end-users/push-login/respond',
    summary:
      'PWA sends the decision, chosen number, and ECDSA signature from its paired device key.',
    auth: 'device',
    body: '{\n  "challenge_id": "<challenge-id>",\n  "device_id": "<device-id>",\n  "decision": "approved",\n  "chosen_number": 42,\n  "signature": "<base64url-signature>"\n}',
  },
];

const methodStyle = (method: string) =>
  method === 'GET'
    ? 'bg-[#e8f2ff] text-[#37618c]'
    : method === 'DELETE'
      ? 'bg-[#fff0ed] text-[#ad5144]'
      : method === 'PATCH'
        ? 'bg-[#fff7e7] text-[#99722d]'
        : 'bg-[#e9f6ed] text-[#347555]';

export function DeveloperPortalClient() {
  const [selectedId, setSelectedId] = useState(operations[0].id);
  const [apiKey, setApiKey] = useState('');
  const [userId, setUserId] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [lookupType, setLookupType] = useState<'email' | 'username' | 'externalId'>('email');
  const [lookupValue, setLookupValue] = useState('user@example.com');
  const [body, setBody] = useState(operations[0].body || '{}');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [confirmDestructive, setConfirmDestructive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ status: number; duration: number; text: string } | null>(
    null
  );
  const [error, setError] = useState('');
  const selected = operations.find((item) => item.id === selectedId) || operations[0];
  const path = useMemo(() => {
    let value = selected.path
      .replace(':userId', encodeURIComponent(userId || '<userId>'))
      .replace(':challengeId', encodeURIComponent(challengeId || '<challengeId>'))
      .replace(':deviceId', encodeURIComponent(deviceId || '<deviceId>'));
    if (selected.id === 'status')
      value = `/users/status?${lookupType}=${encodeURIComponent(lookupValue)}`;
    return value;
  }, [selected, userId, challengeId, deviceId, lookupType, lookupValue]);

  function choose(id: string) {
    const item = operations.find((operation) => operation.id === id) || operations[0];
    setSelectedId(id);
    setBody(item.body || '{}');
    setResult(null);
    setError('');
    setIdempotencyKey('');
    setConfirmDestructive(false);
  }

  async function send() {
    setError('');
    setResult(null);
    if (selected.auth === 'key' && !apiKey.trim())
      return setError('Enter a V2 tenant API key to run this request.');
    if (selected.fields?.includes('userId') && !userId.trim())
      return setError('Enter the end-user ID.');
    if (selected.fields?.includes('challengeId') && !challengeId.trim())
      return setError('Enter the challenge ID.');
    if (selected.fields?.includes('deviceId') && !deviceId.trim())
      return setError('Enter the paired device ID.');
    if (selected.destructive && !confirmDestructive)
      return setError(
        'Confirm that you understand this operation changes or deletes real user data.'
      );
    let jsonBody: unknown;
    if (selected.method === 'POST' || selected.method === 'PATCH') {
      try {
        jsonBody = JSON.parse(body);
      } catch {
        return setError('Request body must be valid JSON.');
      }
    }

    setBusy(true);
    const started = performance.now();
    try {
      const consolePath =
        selected.auth === 'key'
          ? path.replace(/^\//, '')
          : selected.id === 'vapid'
            ? 'pwa/vapid-public-key'
            : selected.id === 'pwa-complete'
              ? 'pwa/enrollments-complete'
              : selected.id === 'push-details'
                ? `pwa/push-login/${encodeURIComponent(challengeId)}`
                : 'pwa/push-respond';
      const response = await fetch(`/api/integration/${consolePath}`, {
        method: selected.method,
        headers: {
          ...(selected.auth === 'key' ? { 'X-API-Key': apiKey.trim() } : {}),
          ...(selected.auth === 'key' && idempotencyKey.trim()
            ? { 'Idempotency-Key': idempotencyKey.trim() }
            : {}),
          ...(selected.method === 'POST' || selected.method === 'PATCH'
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        ...(selected.method === 'POST' || selected.method === 'PATCH'
          ? { body: JSON.stringify(jsonBody) }
          : {}),
        cache: 'no-store',
      });
      const raw = await response.text();
      let text = raw;
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        /* show plain text responses as-is */
      }
      setResult({
        status: response.status,
        duration: Math.round(performance.now() - started),
        text,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <BookOpen size={14} /> Developer resources
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">
            API reference
          </h1>
          <p className="mt-1.5 max-w-2xl text-[12px] leading-5 text-[#849088]">
            Integrate tenant user onboarding, TOTP verification, AuthGuard PWA pairing, and push
            approvals.
          </p>
        </div>
        <a href="/dashboard/api-keys" className="btn-secondary h-9 px-3 text-[10px]">
          Manage API keys <ExternalLink size={13} />
        </a>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        {[
          [
            '1',
            'Create a tenant key',
            'Send X-API-Key from your server. Never expose the key in browser or mobile code.',
          ],
          [
            '2',
            'Enroll the user',
            'Create a user, securely deliver the one-time QR/setup URI, then verify setup.',
          ],
          [
            '3',
            'Protect sign-in',
            'Verify TOTP or request number-matching approval from a paired AuthGuard PWA.',
          ],
        ].map(([number, title, description]) => (
          <article key={number} className="card flex gap-3 p-4">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#eaf3ec] text-[11px] font-bold text-[#397451]">
              {number}
            </span>
            <div>
              <h2 className="text-[11px] font-semibold text-[#34443b]">{title}</h2>
              <p className="mt-1 text-[10px] leading-4 text-[#87938b]">{description}</p>
            </div>
          </article>
        ))}
      </section>

      <section className="card grid gap-4 p-5 lg:grid-cols-2">
        <div>
          <h2 className="text-[12px] font-semibold text-[#304037]">Scoped, expiring credentials</h2>
          <p className="mt-1 text-[10px] leading-5 text-[#87938b]">
            Create one key per integration and grant only what it needs: <code>users:read</code>,{' '}
            <code>users:write</code>, <code>users:manage</code>, <code>mfa:verify</code>, and{' '}
            <code>push:request</code>. Keys expire on the date chosen during creation.
          </p>
        </div>
        <div>
          <h2 className="text-[12px] font-semibold text-[#304037]">Safe retries</h2>
          <p className="mt-1 text-[10px] leading-5 text-[#87938b]">
            For POST/PATCH/DELETE integration requests, send an <code>Idempotency-Key</code>. A
            matching request replays the same response for 24 hours; reusing the key with a
            different body returns <code>409 IDEMPOTENCY_KEY_REUSED</code>. Setup responses are
            encrypted while cached.
          </p>
        </div>
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(390px,0.92fr)]">
        <section className="card overflow-hidden">
          <div className="border-b border-[#edf1ee] px-5 py-4">
            <h2 className="text-[13px] font-semibold text-[#304037]">API catalogue</h2>
            <p className="mt-1 text-[10px] text-[#87938b]">
              Tenant integration and PWA device endpoints supported by V2.
            </p>
          </div>
          <div className="divide-y divide-[#edf1ee]">
            {operations.map((operation) => (
              <button
                key={operation.id}
                type="button"
                onClick={() => choose(operation.id)}
                className={`block w-full px-5 py-3.5 text-left transition hover:bg-[#fafcfa] ${selectedId === operation.id ? 'bg-[#f3f8f4]' : 'bg-white'}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-1 font-mono text-[8px] font-bold ${methodStyle(operation.method)}`}
                  >
                    {operation.method}
                  </span>
                  <span className="text-[11px] font-semibold text-[#34443b]">
                    {operation.title}
                  </span>
                  <span
                    className={`ml-auto rounded-full px-2 py-1 text-[8px] ${operation.auth === 'key' ? 'bg-[#f2f4f3] text-[#6f7e75]' : 'bg-[#fff7e7] text-[#99722d]'}`}
                  >
                    {operation.auth === 'key' ? 'Tenant API key' : 'PWA device flow'}
                  </span>
                </div>
                <code className="mt-2 block break-all text-[9px] text-[#6b7b71]">
                  /api/v2{operation.path}
                </code>
                <p className="mt-1.5 text-[10px] leading-4 text-[#89968e]">{operation.summary}</p>
              </button>
            ))}
          </div>
        </section>

        <section className="card overflow-hidden xl:sticky xl:top-[88px]">
          <div className="flex items-start justify-between gap-3 border-b border-[#edf1ee] px-5 py-4">
            <div>
              <div className="flex items-center gap-2">
                <Activity size={15} className="text-[#438267]" />
                <h2 className="text-[13px] font-semibold text-[#304037]">Live API console</h2>
              </div>
              <p className="mt-1 text-[10px] text-[#87938b]">
                Sends a real request to V2 and displays its actual response.
              </p>
            </div>
            <span className="rounded-full bg-[#e9f6ed] px-2 py-1 text-[8px] font-bold uppercase tracking-wide text-[#347555]">
              Live
            </span>
          </div>
          <div className="space-y-4 p-5">
            <div>
              <label className="label">Endpoint</label>
              <SelectField
                ariaLabel="API endpoint"
                value={selectedId}
                onChange={choose}
                className="mt-1.5 h-10 text-[11px]"
                options={operations.map((operation) => ({
                  value: operation.id,
                  label: operation.title,
                  hint: operation.method,
                }))}
              />
            </div>
            {selected.auth === 'key' ? (
              <div>
                <label htmlFor="developer-api-key" className="label">
                  Tenant API key
                </label>
                <input
                  id="developer-api-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="agv2_live_… or agv2_test_…"
                  className="field mt-1.5 h-10 w-full font-mono text-[10px]"
                />
                <p className="mt-1 text-[9px] text-[#929d96]">
                  Used for this request only; never saved in browser storage.
                </p>
              </div>
            ) : (
              <div className="flex gap-2 rounded-xl border border-[#dce8df] bg-[#f5faf6] p-3 text-[10px] leading-4 text-[#587263]">
                <ShieldCheck size={15} className="mt-0.5 shrink-0" /> PWA endpoint: enrollment token
                or signed device request is used instead of a tenant API key.
              </div>
            )}
            {selected.fields?.includes('email') && (
              <div className="grid gap-2 sm:grid-cols-[130px_1fr]">
                <div>
                  <label className="label">Find by</label>
                  <SelectField
                    ariaLabel="Find user by"
                    value={lookupType}
                    onChange={(value) => setLookupType(value as typeof lookupType)}
                    className="mt-1.5 h-9 text-[10px]"
                    options={[
                      { value: 'email', label: 'Email' },
                      { value: 'username', label: 'Username' },
                      { value: 'externalId', label: 'External ID' },
                    ]}
                  />
                </div>
                <div>
                  <label htmlFor="lookup-value" className="label">
                    Identifier
                  </label>
                  <input
                    id="lookup-value"
                    className="field mt-1.5 h-9 w-full text-[11px]"
                    value={lookupValue}
                    onChange={(event) => setLookupValue(event.target.value)}
                  />
                </div>
              </div>
            )}
            {selected.fields?.includes('userId') && (
              <div>
                <label htmlFor="test-user-id" className="label">
                  End-user ID
                </label>
                <input
                  id="test-user-id"
                  className="field mt-1.5 h-9 w-full font-mono text-[10px]"
                  value={userId}
                  onChange={(event) => setUserId(event.target.value)}
                  placeholder="UUID from create/status response"
                />
              </div>
            )}
            {selected.fields?.includes('deviceId') && (
              <div>
                <label htmlFor="test-device-id" className="label">
                  Device ID
                </label>
                <input
                  id="test-device-id"
                  className="field mt-1.5 h-9 w-full font-mono text-[10px]"
                  value={deviceId}
                  onChange={(event) => setDeviceId(event.target.value)}
                  placeholder="UUID from paired-device list"
                />
              </div>
            )}
            {selected.fields?.includes('challengeId') && (
              <div>
                <label htmlFor="test-challenge-id" className="label">
                  Challenge ID
                </label>
                <input
                  id="test-challenge-id"
                  className="field mt-1.5 h-9 w-full font-mono text-[10px]"
                  value={challengeId}
                  onChange={(event) => setChallengeId(event.target.value)}
                  placeholder="UUID from challenge response"
                />
              </div>
            )}
            <div className="rounded-xl border border-[#e8eeea] bg-[#fbfcfb] p-3">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-md px-2 py-1 font-mono text-[8px] font-bold ${methodStyle(selected.method)}`}
                >
                  {selected.method}
                </span>
                <code className="min-w-0 break-all text-[9px] text-[#52645a]">/api/v2{path}</code>
              </div>
            </div>
            {(selected.method === 'POST' || selected.method === 'PATCH') && (
              <div>
                <label htmlFor="developer-request-body" className="label">
                  JSON request body
                </label>
                <textarea
                  id="developer-request-body"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  spellCheck={false}
                  className="field mt-1.5 min-h-32 w-full font-mono text-[10px] leading-5"
                />
              </div>
            )}
            {selected.auth === 'key' && selected.method !== 'GET' && (
              <div>
                <label htmlFor="developer-idempotency-key" className="label">
                  Idempotency-Key{' '}
                  <span className="font-normal text-[#98a39c]">(optional; reuse on retry)</span>
                </label>
                <div className="mt-1.5 flex gap-2">
                  <input
                    id="developer-idempotency-key"
                    value={idempotencyKey}
                    onChange={(event) => setIdempotencyKey(event.target.value)}
                    className="field h-9 min-w-0 flex-1 font-mono text-[10px]"
                    placeholder="e.g. customer-123-enroll-v1"
                  />
                  <button
                    type="button"
                    onClick={() => setIdempotencyKey(globalThis.crypto.randomUUID())}
                    className="btn-secondary h-9 shrink-0 px-3 text-[9px]"
                  >
                    Generate
                  </button>
                </div>
                <p className="mt-1 text-[9px] text-[#929d96]">
                  Reuse for the same request retry. Change the key if the request body changes.
                </p>
              </div>
            )}
            {selected.destructive && (
              <label className="flex items-start gap-2 rounded-xl border border-[#f0d2cb] bg-[#fff6f3] p-3 text-[9px] leading-4 text-[#9b4b3c]">
                <input
                  type="checkbox"
                  checked={confirmDestructive}
                  onChange={(event) => setConfirmDestructive(event.target.checked)}
                  className="mt-0.5"
                />
                I understand this real request changes or permanently deletes user authentication
                data.
              </label>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={send}
                disabled={busy || Boolean(selected.destructive && !confirmDestructive)}
                className="btn-primary h-9 px-4 text-[10px]"
              >
                <Play size={13} /> {busy ? 'Sending…' : 'Send request'}
              </button>
              {result && (
                <button
                  onClick={() => setResult(null)}
                  className="btn-secondary h-9 px-3 text-[10px]"
                >
                  Clear response
                </button>
              )}
            </div>
            {error && (
              <div
                role="alert"
                className="rounded-xl border border-[#f0d2cb] bg-[#fff6f3] p-3 text-[10px] text-[#9b4b3c]"
              >
                {error}
              </div>
            )}
            {result && (
              <div className="overflow-hidden rounded-xl border border-[#e1e9e3]">
                <div className="flex items-center justify-between bg-[#f6f9f6] px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-md px-2 py-1 text-[9px] font-bold ${result.status >= 200 && result.status < 300 ? 'bg-[#e9f6ed] text-[#347555]' : 'bg-[#fff1e9] text-[#a45b39]'}`}
                    >
                      HTTP {result.status}
                    </span>
                    <span className="text-[9px] text-[#87938b]">{result.duration} ms</span>
                  </div>
                  <button
                    onClick={() => navigator.clipboard.writeText(result.text)}
                    className="flex items-center gap-1 text-[9px] text-[#718078]"
                  >
                    <Copy size={12} /> Copy
                  </button>
                </div>
                <pre className="max-h-[360px] overflow-auto bg-[#1f3027] p-3 text-[9px] leading-4 text-[#e1eee5]">
                  {result.text || '(empty response)'}
                </pre>
              </div>
            )}
            <div className="flex gap-2 rounded-xl border border-[#f0e5c6] bg-[#fffbf1] p-3 text-[9px] leading-4 text-[#806c3e]">
              <CircleAlert size={14} className="mt-0.5 shrink-0" /> Requests are real. A “test” API
              key is currently only labeled test; it still accesses this tenant’s real data. User
              creation and enrollment calls create real records. Treat setup secrets and QR data as
              sensitive.
            </div>
          </div>
        </section>
      </div>

      <section className="card p-5">
        <h2 className="text-[12px] font-semibold text-[#304037]">Server-side quick start</h2>
        <p className="mt-1 text-[10px] text-[#87938b]">
          Keep the API key in your backend secret manager. Never ship it to browser JavaScript or
          mobile clients.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-xl bg-[#18382e] p-4 text-[10px] leading-5 text-[#d7eadf]">
          {
            'curl -X POST "$AUTHGUARD_API/api/v2/integration/users" \\\n  -H "X-API-Key: $AUTHGUARD_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"email":"user@example.com","externalId":"customer-user-123"}\''
          }
        </pre>
        <p className="mt-3 text-[10px] leading-5 text-[#87938b]">
          Successful creation returns the user and enrollment object. Deliver the provisioning
          URI/QR securely, then verify the first TOTP code with{' '}
          <code>/users/:userId/enrollments/verify</code>. Do not log responses containing setup
          secrets.
        </p>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <article className="card p-5">
          <h2 className="text-[12px] font-semibold text-[#304037]">Response format</h2>
          <p className="mt-1 text-[10px] leading-4 text-[#87938b]">
            Every V2 endpoint returns a JSON envelope. Inspect both HTTP status and{' '}
            <code>success</code>; event-specific results are in <code>data</code>.
          </p>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-[#f5f8f5] p-3 text-[9px] leading-4 text-[#42564a]">
            {'{ "success": true, "message": "…", "data": { "…": "endpoint result" } }'}
          </pre>
          <p className="mt-2 text-[9px] leading-4 text-[#87938b]">
            Errors return <code>success: false</code>, a human-readable <code>message</code>, and a
            stable <code>error.code</code>. Common statuses: 400 invalid input, 401 invalid/revoked
            key, 404 unknown user, 409 duplicate/conflict, 429 rate limited, 503 push service not
            configured.
          </p>
        </article>
        <article className="card p-5">
          <h2 className="text-[12px] font-semibold text-[#304037]">Recommended sign-in flow</h2>
          <ol className="mt-3 space-y-2 text-[10px] leading-4 text-[#79867e]">
            <li>
              <strong className="text-[#52645a]">1. Enroll once:</strong> create the user, securely
              show the returned provisioning QR/URI, and verify the first code.
            </li>
            <li>
              <strong className="text-[#52645a]">2. On later sign-ins:</strong> ask for a fresh
              six-digit code and call TOTP verification.
            </li>
            <li>
              <strong className="text-[#52645a]">3. Optional PWA approval:</strong> request a push
              challenge, display the number to the user, and poll with the returned challenge token
              until it resolves.
            </li>
          </ol>
          <p className="mt-3 rounded-lg bg-[#fff8e9] px-3 py-2 text-[9px] leading-4 text-[#806c3e]">
            The Test environment label does not isolate data yet. Test keys still act on the
            tenant’s real users and enrollment records.
          </p>
        </article>
      </section>
    </div>
  );
}
