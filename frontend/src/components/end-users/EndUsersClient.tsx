'use client';

import { FormEvent, useEffect, useState } from 'react';
import Image from 'next/image';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { SelectField } from '@/components/ui/SelectField';
import {
  CircleAlert,
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserRoundSearch,
  X,
} from 'lucide-react';

type EndUser = {
  id: string;
  email: string;
  externalId: string | null;
  status: 'active' | 'disabled';
  twoFactorEnabled: boolean;
  activeDevices?: number;
  createdAt: string;
  updatedAt: string;
};

type External = {id:string; created_at:string; legacy_shared:boolean; allowed:boolean};
type Factors = {devices: Device[];authenticators:External[];twoFactorEnabled:boolean};

function factors(result: Factors): Device[] {
  return [...result.devices,...result.authenticators.map(item=>({
    ...item, device_name:item.legacy_shared?'Legacy shared TOTP':'External authenticator '+item.id.slice(0,8),
    device_type:'external',status:item.allowed?'active':'blocked',last_used_at:null
  }))];
}

type Device = {
  legacy_pairing?: boolean;
  legacy_shared?: boolean;
  id: string;
  device_name: string;
  device_type: string;
  status: string;
  last_used_at: string | null;
  created_at: string;
};

type Enrollment = {
  enrollmentId: string;
  expiresAt: string;
  provisioningUri: string;
  provisioningQr: string;
  secret: string;
  mobileQr?: string;
  existingDeviceIds?: string[];
};

type TestPushState = {
  challengeId: string;
  challengeToken: string;
  challengeNumber: number;
  verificationMode: 'number_choice' | 'number_entry';
  expiresAt: string;
  status: 'pending' | 'approved' | 'consumed' | 'denied' | 'expired' | 'cancelled';
};

type UserPage = {
  users: EndUser[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
};

const PAGE_SIZE = 50;

export function EndUsersClient({
  policy,
  users: initial,
  pagination: initialPagination,
  initialError,
}: {
  users: EndUser[];
  policy: import('@/components/settings/BrandingClient').AuthenticationPolicy | null;
  pagination: UserPage['pagination'];
  initialError: string;
}) {
  const [users, setUsers] = useState(initial);
  const [total, setTotal] = useState(initialPagination.total);
  const [offset, setOffset] = useState(initialPagination.offset);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [notice, setNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(initialError ? { kind: 'error', text: initialError } : null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<EndUser | null>(null);
  const [mode, setMode] = useState<'authenticator' | 'authguard_mobile'>(policy?.allowAuthGuardMobile ? 'authguard_mobile' : 'authenticator');
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [removeTarget, setRemoveTarget] = useState<EndUser | null>(null);
  const [deviceTarget, setDeviceTarget] = useState<Device | null>(null);
  const [resetTarget, setResetTarget] = useState<EndUser | null>(null);
  const [testPush, setTestPush] = useState<TestPushState | null>(null);
  const [testPushBusy, setTestPushBusy] = useState(false);

  const refreshDevices = async (userId: string) => {
    const result = await apiRequest<Factors>(
      `end-users/${encodeURIComponent(userId)}/devices`
    );
    setDevices(factors(result));
    return result;
  };

  useEffect(() => {
    if (!selected || !enrollment || mode !== 'authguard_mobile') return;
    let stopped = false;
    let pending = false;
    const poll = async () => {
      if (pending || stopped) return;
      if (Date.now() >= Date.parse(enrollment.expiresAt)) {
        setEnrollment(null);
        setNotice({ kind: 'error', text: 'Pairing QR expired. Generate a new one to retry.' });
        return;
      }
      pending = true;
      try {
        const result = await apiRequest<Factors>(
          `end-users/${encodeURIComponent(selected.id)}/devices`
        );
        if (stopped) return;
        const active = result.devices.filter((device) => device.status === 'active');
        if (!active.some((device) => !enrollment.existingDeviceIds?.includes(device.id))) return;
        const current = { ...selected, twoFactorEnabled: true, activeDevices: active.length };
        setUsers((existing) => existing.map((user) => (user.id === current.id ? current : user)));
        setSelected(current);
        setDevices(factors(result));
        setEnrollment(null);
        setNotice({ kind: 'success', text: `AuthGuard device paired for ${current.email}.` });
      } catch {
        // Retry transient errors until the QR expires.
      } finally {
        pending = false;
      }
    };

    const timer = window.setInterval(poll, 2500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [selected, enrollment, mode]);

  useEffect(() => {
    if (!testPush || testPush.status !== 'pending') return;
    let stopped = false;
    let pending = false;
    const poll = async () => {
      if (pending || stopped) return;
      if (Date.now() >= Date.parse(testPush.expiresAt)) {
        setTestPush((current) =>
          current && current.challengeId === testPush.challengeId
            ? { ...current, status: 'expired' }
            : current
        );
        return;
      }
      pending = true;
      try {
        const result = await apiRequest<{ status: TestPushState['status'] }>(
          `end-users/push-login-challenges/${encodeURIComponent(testPush.challengeId)}/poll`,
          {
            method: 'POST',
            body: JSON.stringify({ challenge_token: testPush.challengeToken }),
          }
        );
        if (stopped) return;
        if (result.status !== 'pending') {
          setTestPush((current) =>
            current && current.challengeId === testPush.challengeId
              ? { ...current, status: result.status }
              : current
          );
        }
      } catch {
        // Retry transient poll failures until the challenge expires.
      } finally {
        pending = false;
      }
    };

    const timer = window.setInterval(poll, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [testPush]);

  async function sendTestPush(user: EndUser) {
    setTestPushBusy(true);
    setTestPush(null);
    setNotice(null);
    try {
      const result = await apiRequest<{
        challengeId: string;
        challengeToken: string;
        challengeNumber: number;
        verificationMode?: 'number_choice' | 'number_entry';
        expiresAt: string;
      }>(`end-users/${encodeURIComponent(user.id)}/push-login-challenges`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setTestPush({
        challengeId: result.challengeId,
        challengeToken: result.challengeToken,
        challengeNumber: result.challengeNumber,
        verificationMode:
          result.verificationMode === 'number_entry' ? 'number_entry' : 'number_choice',
        expiresAt: result.expiresAt,
        status: 'pending',
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not send test push.',
      });
    } finally {
      setTestPushBusy(false);
    }
  }

  async function loadPage(nextOffset: number, search = appliedQuery) {
    setBusy(true);
    try {
      const params = new URLSearchParams({
        search,
        limit: String(PAGE_SIZE),
        offset: String(nextOffset),
      });
      const page = await apiRequest<UserPage>(`end-users?${params}`);
      setUsers(page.users);
      setTotal(page.pagination.total);
      setOffset(page.pagination.offset);
      setAppliedQuery(search);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not load end users.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setNotice(null);

    try {
      const result = await apiRequest<{ user: EndUser }>('end-users', {
        method: 'POST',
        body: JSON.stringify({
          email: data.get('email'),
          externalId: data.get('externalId') || undefined,
        }),
      });
      setCreating(false);
      setSelected(result.user);
      setEnrollment(null);
      setDevices([]);
      await loadPage(0);
      setNotice({
        kind: 'success',
        text: `${result.user.email} added. Start authenticator enrollment to enable TOTP.`,
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not create end user.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function openUser(user: EndUser) {
    setSelected(user);
    setEnrollment(null);
    setTestPush(null);
    setCode('');
    setDevices([]);
    setNotice(null);
    try {
      await refreshDevices(user.id);
    } catch {
      setNotice({ kind: 'error', text: 'Could not load paired devices.' });
    }
  }

  async function begin(user: EndUser) {
    setBusy(true);
    setEnrollment(null);
    setCode('');
    setNotice(null);

    try {
      const existingDeviceIds = mode === 'authguard_mobile'
        ? (await apiRequest<{ devices: Device[] }>(
            `end-users/${encodeURIComponent(user.id)}/devices`
          )).devices.map((device) => device.id)
        : [];
      const data = await apiRequest<Enrollment>(
        `end-users/${encodeURIComponent(user.id)}/enrollments`,
        {
          method: 'POST',
          body: JSON.stringify({ mode }),
        }
      );
      setEnrollment({ ...data, existingDeviceIds });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not start enrollment.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (!selected || !enrollment) return;
    setBusy(true);

    try {
      await apiRequest(`end-users/${encodeURIComponent(selected.id)}/enrollments/verify`, {
        method: 'POST',
        body: JSON.stringify({
          enrollmentId: enrollment.enrollmentId,
          code: code.replace(/\s/g, ''),
        }),
      });
      const updated = { ...selected, twoFactorEnabled: true };
      setSelected(updated);
      setUsers((current) => current.map((user) => (user.id === updated.id ? updated : user)));
      setEnrollment(null);
      setCode('');
      await refreshDevices(selected.id);
      setNotice({
        kind: 'success',
        text: `Authenticator enabled for ${selected.email}.`,
      });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Code verification failed.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function toggle(user: EndUser) {
    const status = user.status === 'active' ? 'disabled' : 'active';
    try {
      const result = await apiRequest<{ user: EndUser }>(
        `end-users/${encodeURIComponent(user.id)}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        }
      );
      setUsers((current) =>
        current.map((item) =>
          item.id === user.id
            ? {
                ...item,
                ...result.user,
                activeDevices: status === 'disabled' ? 0 : item.activeDevices,
              }
            : item
        )
      );
      if (selected?.id === user.id) {
        setSelected({ ...selected, ...result.user });
        if (status === 'disabled') setDevices([]);
      }
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not update user.',
      });
    }
  }

  async function remove() {
    if (!removeTarget) return;
    setBusy(true);

    try {
      await apiRequest(`end-users/${encodeURIComponent(removeTarget.id)}`, {
        method: 'DELETE',
      });
      setRemoveTarget(null);
      if (selected?.id === removeTarget.id) {
        setSelected(null);
        setEnrollment(null);
      }
      const nextTotal = Math.max(0, total - 1);
      const nextOffset =
        offset > 0 && offset >= nextTotal ? Math.max(0, offset - PAGE_SIZE) : offset;
      await loadPage(nextOffset);
      setTotal(nextTotal);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not remove user.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function revokeDevice() {
    if (!selected || !deviceTarget) return;
    setBusy(true);

    try {
      await apiRequest(
        `end-users/${encodeURIComponent(selected.id)}/devices/${encodeURIComponent(deviceTarget.id)}`,
        { method: 'DELETE' }
      );
      setDeviceTarget(null);
      const result = await refreshDevices(selected.id);
      const updated = {...selected,activeDevices:result.devices.length,twoFactorEnabled:result.twoFactorEnabled};
      setSelected(updated);
      setUsers(current=>current.map(user=>user.id===updated.id?updated:user));
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not revoke device.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function resetFactor() {
    if (!resetTarget) return;
    setBusy(true);
    try {
      await apiRequest(`end-users/${encodeURIComponent(resetTarget.id)}/reset-2fa`, {
        method: 'POST',
      });
      const updated = { ...resetTarget, twoFactorEnabled: false, activeDevices: 0 };
      setUsers((current) => current.map((user) => (user.id === updated.id ? updated : user)));
      setSelected(updated);
      setEnrollment(null);
      setDevices([]);
      setNotice({
        kind: 'success',
        text: `${updated.email}'s authenticator and paired devices were reset.`,
      });
      setResetTarget(null);
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not reset this authenticator.',
      });
    } finally {
      setBusy(false);
    }
  }

  const shown = users;

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.14em] text-iris">
            <UserRoundSearch size={14} /> Identity management
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-ink">End users</h1>
          <p className="mt-1.5 text-[12px] text-muted">
            Manage your application users, TOTP enrollment and paired AuthGuard devices.
          </p>
        </div>
        <button onClick={() => setCreating(true)} className="btn-primary h-10 px-4 text-[12px]">
          <Plus size={15} /> Add end user
        </button>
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

      <section aria-label="Total users and current page metrics" className="grid grid-cols-3 gap-2 sm:gap-3">
        <Metric title="Total users" value={total} />
        <Metric
          title="TOTP on page"
          value={users.filter((user) => user.twoFactorEnabled).length}
        />
        <Metric
          title="Devices on page"
          value={users.reduce((sum, user) => sum + (user.activeDevices || 0), 0)}
        />
      </section>

      <section className="card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-line px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div>
            <h2 className="text-[12px] font-semibold text-ink">
              Application identities{' '}
              <span className="ml-1 rounded-full bg-[#f0f4f1] px-2 py-0.5 text-[10px] text-[#77867c]">
                {total}
              </span>
            </h2>
            <p className="mt-1 text-[11px] text-muted">
              Tenant scoped users and their registered authentication factors.
            </p>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void loadPage(0, query.trim());
            }}
            className="flex w-full gap-2 sm:w-auto"
          >
            <div className="relative min-w-0 flex-1 sm:w-[260px]">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-[#96a39a]"
              />
              <input
                className="field h-9 rounded-[10px] py-2 pl-9 text-[12px]"
                placeholder="Search email or external ID"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <button className="btn-secondary h-9 px-3 text-[11px]" disabled={busy}>
              Search
            </button>
          </form>
        </div>

        {shown.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-wash text-iris">
              <UserRoundSearch size={20} />
            </span>
            <div className="mt-4 text-[13px] font-semibold text-[#34453c]">
              {total ? 'No users on this page' : 'No end users yet'}
            </div>
            <p className="mt-1 text-[12px] text-muted">
              Create an identity here or onboard users through the tenant API.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left">
              <thead>
                <tr className="bg-mist text-[10px] font-bold uppercase tracking-[.12em] text-muted">
                  <th className="px-5 py-3">End user</th>
                  <th className="px-4 py-3">TOTP</th>
                  <th className="px-4 py-3">Devices</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((user) => (
                  <tr key={user.id} className="hover:bg-mist">
                    <td className="px-5 py-3.5">
                      <div className="text-[12px] font-semibold text-ink">{user.email}</div>
                      <div className="mt-1 text-[10px] text-[#9ba69f]">
                        {user.externalId
                          ? `External ID · ${user.externalId}`
                          : `ID · ${user.id.slice(0, 8)}`}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`status-pill ${
                          user.twoFactorEnabled
                            ? 'bg-wash text-iris'
                            : 'bg-[#fff6e3] text-[#926a1f]'
                        }`}
                      >
                        <ShieldCheck size={12} />
                        {user.twoFactorEnabled ? 'Enabled' : 'Not enrolled'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[11px] text-[#66756c]">
                      <span className="inline-flex items-center gap-1.5">
                        <Smartphone size={13} />
                        {user.activeDevices || 0}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[11px] text-muted">
                      <ClientDateTime value={user.createdAt} />
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => void openUser(user)}
                          className="rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#527461] hover:bg-wash"
                        >
                          Manage
                        </button>
                        <button
                          onClick={() => void toggle(user)}
                          className="rounded-lg px-2.5 py-1.5 text-[11px] text-[#66756c] hover:bg-[#f0f3f1]"
                        >
                          {user.status === 'active' ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          onClick={() => {
                            setNotice(null);
                            setRemoveTarget(user);
                          }}
                          aria-label={`Remove ${user.email}`}
                          className="rounded-lg p-2 text-[#9b817b] hover:bg-[#fff2ef] hover:text-[#bd5543]"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-mist px-5 py-3 text-[10px] text-[#96a29a]">
          <span>
            {total === 0
              ? 'No users'
              : `Showing ${offset + 1}–${Math.min(offset + shown.length, total)} of ${total}`}
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => void loadPage(Math.max(0, offset - PAGE_SIZE))}
              disabled={busy || offset === 0}
              className="btn-secondary h-8 px-3 text-[11px] disabled:opacity-50"
            >
              Previous
            </button>
            <button
              onClick={() => void loadPage(offset + PAGE_SIZE)}
              disabled={busy || offset + shown.length >= total}
              className="btn-secondary h-8 px-3 text-[11px] disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {creating && (
        <Modal title="Add end user" close={() => setCreating(false)}>
          <form onSubmit={create} className="space-y-4">
            <div>
              <label className="label" htmlFor="end-user-email">
                Email address
              </label>
              <input
                className="field text-[12px]"
                id="end-user-email"
                name="email"
                type="email"
                required
                maxLength={254}
                placeholder="user@customer.com"
              />
            </div>
            <div>
              <label className="label" htmlFor="external-id">
                External user ID <span className="font-normal text-muted">(optional)</span>
              </label>
              <input
                className="field text-[12px]"
                id="external-id"
                name="externalId"
                maxLength={128}
                placeholder="your-system-user-id"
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
              <button className="btn-primary h-9 px-4 text-[12px]" disabled={busy}>
                {busy ? 'Creating…' : 'Create user'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {selected && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-midnight/45 p-4 backdrop-blur-[3px]"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setSelected(null);
              setEnrollment(null);
              setTestPush(null);
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            className="surface-shadow max-h-[92vh] w-full max-w-[560px] overflow-y-auto rounded-[22px] border border-white/70 bg-white p-6 sm:p-7"
          >
            <div className="flex items-start justify-between">
              <div>
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-wash text-iris">
                  <KeyRound size={18} />
                </span>
                <h2 className="mt-4 text-[18px] font-semibold text-ink">{selected.email}</h2>
                <p className="mt-1 text-[12px] text-muted">
                  Authenticator status: {selected.twoFactorEnabled ? 'enabled' : 'not enrolled'} ·{' '}
                  {devices.length} factor
                  {devices.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                onClick={() => {
                  setSelected(null);
                  setEnrollment(null);
                  setTestPush(null);
                }}
                aria-label="Close"
                className="rounded-lg p-2 text-[#8d9991] hover:bg-[#f1f4f2]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-5 rounded-xl border border-line p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[11px] font-semibold text-[#42544a]">TOTP factor</div>
                  <div className="mt-1 text-[10px] text-muted">
                    {selected.twoFactorEnabled ? 'Active and verified' : 'Setup required'}
                  </div>
                </div>
                <span
                  className={`status-pill ${
                    selected.twoFactorEnabled
                      ? 'bg-wash text-iris'
                      : 'bg-[#fff6e3] text-[#926a1f]'
                  }`}
                >
                  {selected.twoFactorEnabled ? 'Active' : 'Pending'}
                </span>
              </div>
              {selected.twoFactorEnabled && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      setResetTarget(selected);
                    }}
                    className="inline-flex h-8 items-center gap-2 rounded-lg border border-[#f0d8d2] px-3 text-[10px] font-semibold text-[#a35446] hover:bg-[#fff6f3]"
                  >
                    <RefreshCw size={12} /> Reset authenticator and devices
                  </button>
                  {policy?.allowPushLogin && selected.status === 'active' && (
                    <button
                      type="button"
                      disabled={testPushBusy}
                      onClick={() => void sendTestPush(selected)}
                      className="inline-flex h-8 items-center gap-2 rounded-lg border border-[#cde2d5] bg-wash px-3 text-[10px] font-semibold text-iris hover:bg-[#dff0e5] disabled:opacity-50"
                    >
                      <Send size={12} /> {testPushBusy ? 'Sending…' : 'Send test push'}
                    </button>
                  )}
                </div>
              )}

              {testPush && (
                <div
                  role="status"
                  className={`mt-3 rounded-xl border p-3.5 text-[11px] ${
                    testPush.status === 'approved' || testPush.status === 'consumed'
                      ? 'border-[#b9e0c6] bg-[#eef9f1] text-[#21633a]'
                      : testPush.status === 'denied'
                        ? 'border-[#f0c7be] bg-[#fff4f2] text-[#9b3d2b]'
                        : testPush.status === 'pending'
                          ? 'border-line bg-mist text-ink'
                          : 'border-[#eddcb3] bg-[#fff9ea] text-[#836019]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold">
                        {testPush.status === 'pending' && 'Waiting for user response…'}
                        {(testPush.status === 'approved' || testPush.status === 'consumed') &&
                          'User approved the push request'}
                        {testPush.status === 'denied' && 'User denied the push request'}
                        {testPush.status === 'expired' && 'Test push expired'}
                        {testPush.status === 'cancelled' && 'Test push cancelled'}
                      </div>
                      <div className="mt-1 text-[10px] opacity-80">
                        {testPush.verificationMode === 'number_entry'
                          ? 'User must type this 2-digit number in AuthGuard Mobile:'
                          : 'User must choose this matching number in AuthGuard Mobile:'}
                      </div>
                    </div>
                    <span className="rounded-lg bg-white px-3 py-1.5 font-mono text-[20px] font-bold tracking-[0.12em] text-ink shadow-sm">
                      {String(testPush.challengeNumber).padStart(2, '0')}
                    </span>
                  </div>
                  <div className="mt-2.5 flex justify-end">
                    <button
                      type="button"
                      onClick={() => setTestPush(null)}
                      className="text-[10px] font-semibold underline opacity-80 hover:opacity-100"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {!policy && <p role="alert">Could not load authentication policy. Reload to enroll.</p>}
              {policy && !enrollment && (
                <div className="mt-4 space-y-3">
                  <span className="label">
                    {selected.twoFactorEnabled ? 'Add another factor' : 'QR setup method'}
                  </span>
                  <SelectField
                    ariaLabel={
                      selected.twoFactorEnabled ? 'Add another factor' : 'QR setup method'
                    }
                    value={mode}
                    onChange={(nextMode) => setMode(nextMode as typeof mode)}
                    className="h-10 text-[12px]"
                    options={[
                      ...(policy.allowAuthGuardMobile ? [{value:'authguard_mobile',label:'AuthGuard Mobile (recommended)',icon:<Smartphone size={13}/>}] : []),
                      ...(policy.allowExternalAuthenticator ? [{value:'authenticator',label:'External authenticator app',icon:<KeyRound size={13}/>}] : []),
                    ]}
                  />
                  <p className="text-[11px] leading-5 text-muted">
                    Each enrollment has its own setup key. Generate a separate QR for each device so you can revoke it independently.
                  </p>
                  <div className="flex justify-end border-t border-line pt-3">
                    <button
                      onClick={() => void begin(selected)}
                      disabled={busy || selected.status !== 'active'}
                      className="btn-primary h-9 px-4 text-[11px]"
                    >
                      <RefreshCw size={13} />
                      {busy ? 'Preparing…' : 'Generate enrollment QR'}
                    </button>
                  </div>
                </div>
              )}

              {enrollment && (
                <div className="mt-4">
                  <div className="rounded-xl border border-[#f0e5c6] bg-[#fffbf1] p-3 text-[11px] leading-5 text-[#795c21]">
                    This QR expires at <ClientDateTime value={enrollment.expiresAt} /> and contains
                    the TOTP setup secret.
                  </div>

                  <div className="mt-3 flex flex-col items-center rounded-2xl border border-line bg-mist p-4">
                    {mode === 'authguard_mobile' && enrollment.mobileQr ? (
                      <>
                        <Image
                          src={enrollment.mobileQr}
                          alt="AuthGuard Mobile App pairing QR"
                          width={240}
                          height={240}
                          unoptimized
                        />
                        <div className="text-[11px] font-semibold text-ink">
                          Scan in AuthGuard Mobile App
                        </div>
                        <a
                          href="/downloads/authguard.apk"
                          download="authguard.apk"
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#d6e2d9] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#235440] transition hover:bg-[#f2f7f3]"
                        >
                          <Smartphone size={12} />
                          Download Android APK (Latest)
                        </a>
                      </>
                    ) : (
                      <>
                        <Image
                          src={enrollment.provisioningQr}
                          alt="Authenticator setup QR"
                          width={240}
                          height={240}
                          unoptimized
                        />
                        <div className="text-[11px] font-semibold text-ink">
                          Scan in an authenticator app
                        </div>
                      </>
                    )}
                  </div>

                  {mode === 'authenticator' && <div className="mt-3 rounded-xl bg-mist p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-muted">
                      Manual setup key
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="min-w-0 flex-1 break-all text-[12px] font-semibold text-ink">
                        {enrollment.secret}
                      </code>
                      <button
                        onClick={() => navigator.clipboard.writeText(enrollment.secret)}
                        aria-label="Copy setup key"
                        className="rounded-lg p-2 text-[#668273] hover:bg-white"
                      >
                        <Copy size={14} />
                      </button>
                    </div>
                  </div>}

                  {mode === 'authenticator' ? (
                    <form onSubmit={verify} className="mt-4 space-y-3">
                      <label className="label" htmlFor="verify-code">
                        Enter the 6-digit code from the app
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="verify-code"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          pattern="[0-9 ]*"
                          maxLength={7}
                          className="field text-center font-mono text-[16px] tracking-[.25em]"
                          value={code}
                          onChange={(event) =>
                            setCode(event.target.value.replace(/[^0-9 ]/g, '').slice(0, 7))
                          }
                          placeholder="000 000"
                          required
                        />
                        <button
                          className="btn-primary h-10 shrink-0 px-4 text-[12px]"
                          disabled={busy || code.replace(/\s/g, '').length !== 6}
                        >
                          <Check size={14} />
                          {busy ? 'Verifying…' : 'Verify & activate'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="mt-4 rounded-xl bg-[#f0faf3] px-3 py-2.5 text-[11px] text-iris">
                      Waiting for the AuthGuard mobile app to complete pairing…
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-ink">
                  Authentication factors
                </h3>
                <span className="text-[10px] text-muted">{devices.length} enrolled</span>
              </div>

              {devices.length === 0 ? (
                <div className="rounded-xl bg-mist px-3 py-4 text-center text-[11px] text-muted">
                  No factors enrolled.
                </div>
              ) : (
                <div className="divide-y divide-line rounded-xl border border-line">
                  {devices.map((device) => (
                    <div key={device.id} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-wash text-iris">
                        <Smartphone size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-semibold text-ink">
                          {device.device_name}
                          {device.legacy_pairing && ' (legacy pairing)'}
                          {(device.status === 'blocked' || (device.device_type === 'mobile' && policy && !policy.allowAuthGuardMobile)) && ' (blocked by policy)'}
                        </div>
                        <div className="mt-0.5 text-[10px] text-muted">
                          Paired <ClientDateTime value={device.created_at} />
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setNotice(null);
                          setDeviceTarget(device);
                        }}
                        className="rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-[#9b5549] hover:bg-[#fff2ef]"
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remove end user?"
        description={
          removeTarget
            ? `This permanently removes ${removeTarget.email}, their enrolled TOTP secret and paired devices.`
            : ''
        }
        confirmLabel="Remove user"
        loading={busy}
        error={notice?.kind === 'error' ? notice.text : null}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void remove()}
      />

      <ConfirmDialog
        open={Boolean(deviceTarget)}
        title="Revoke this factor?"
        description={
          deviceTarget
            ? deviceTarget.legacy_shared || deviceTarget.legacy_pairing
              ? 'Revoking this factor also invalidates the legacy shared code on all devices. Enroll a replacement first.'
              : deviceTarget.device_name + ' will no longer work for this user.'
            : ''
        }
        confirmLabel="Revoke factor"
        loading={busy}
        error={notice?.kind === 'error' ? notice.text : null}
        onCancel={() => setDeviceTarget(null)}
        onConfirm={() => void revokeDevice()}
      />
      <ConfirmDialog
        open={Boolean(resetTarget)}
        title="Reset authenticator?"
        description={
          resetTarget
            ? `This removes ${resetTarget.email}'s TOTP factor, revokes all paired mobile devices, and cancels pending enrollment or login requests. The user will need to enroll again.`
            : ''
        }
        confirmLabel="Reset 2FA"
        loading={busy}
        error={notice?.kind === 'error' ? notice.text : null}
        onCancel={() => setResetTarget(null)}
        onConfirm={() => void resetFactor()}
      />
    </div>
  );
}

function Metric({ title, value }: { title: string; value: number }) {
  return (
    <div className="card flex flex-col justify-between p-2.5 sm:p-4">
      <div className="text-[10px] font-bold uppercase tracking-[.12em] text-muted">{title}</div>
      <div className="mt-1 text-[20px] font-semibold tracking-[-.04em] text-ink">{value}</div>
    </div>
  );
}

function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-midnight/45 p-4 backdrop-blur-[3px]">
      <section
        role="dialog"
        aria-modal="true"
        className="surface-shadow w-full max-w-[450px] rounded-[22px] border border-white/70 bg-white p-6 sm:p-7"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[18px] font-semibold text-ink">{title}</h2>
          <button
            onClick={close}
            aria-label="Close"
            className="rounded-lg p-2 text-[#8d9991] hover:bg-[#f1f4f2]"
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
