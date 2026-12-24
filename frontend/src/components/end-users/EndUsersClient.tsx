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

type Device = {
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
  users: initial,
  pagination: initialPagination,
  initialError,
}: {
  users: EndUser[];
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
  const [mode, setMode] = useState<'authenticator' | 'authguard_mobile'>('authenticator');
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [removeTarget, setRemoveTarget] = useState<EndUser | null>(null);
  const [deviceTarget, setDeviceTarget] = useState<Device | null>(null);
  const [resetTarget, setResetTarget] = useState<EndUser | null>(null);

  const refreshDevices = async (userId: string) => {
    const result = await apiRequest<{ devices: Device[] }>(
      `end-users/${encodeURIComponent(userId)}/devices`
    );
    setDevices(result.devices);
    return result.devices;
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
        const result = await apiRequest<{ devices: Device[] }>(
          `end-users/${encodeURIComponent(selected.id)}/devices`
        );
        if (stopped) return;
        const active = result.devices.filter((device) => device.status === 'active');
        if (!active.some((device) => !enrollment.existingDeviceIds?.includes(device.id))) return;
        const current = { ...selected, twoFactorEnabled: true, activeDevices: active.length };
        setUsers((existing) => existing.map((user) => (user.id === current.id ? current : user)));
        setSelected(current);
        setDevices(result.devices);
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
      await refreshDevices(selected.id);
      setUsers((current) =>
        current.map((user) =>
          user.id === selected.id
            ? {
                ...user,
                activeDevices: Math.max(0, (user.activeDevices || 0) - 1),
              }
            : user
        )
      );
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
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <UserRoundSearch size={14} /> Identity management
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">End users</h1>
          <p className="mt-1.5 text-[12px] text-[#849088]">
            Manage your application users, TOTP enrollment and paired AuthGuard devices.
          </p>
        </div>
        <button onClick={() => setCreating(true)} className="btn-primary h-10 px-4 text-[11px]">
          <Plus size={15} /> Add end user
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

      <section className="grid gap-3 sm:grid-cols-3">
        <Metric title="Total users" value={total} />
        <Metric
          title="TOTP enabled on this page"
          value={users.filter((user) => user.twoFactorEnabled).length}
        />
        <Metric
          title="Mobile devices on this page"
          value={users.reduce((sum, user) => sum + (user.activeDevices || 0), 0)}
        />
      </section>

      <section className="card overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#edf1ee] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div>
            <h2 className="text-[12px] font-semibold text-[#304037]">
              Application identities{' '}
              <span className="ml-1 rounded-full bg-[#f0f4f1] px-2 py-0.5 text-[9px] text-[#77867c]">
                {total}
              </span>
            </h2>
            <p className="mt-1 text-[10px] text-[#98a39c]">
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
                className="field h-9 rounded-[10px] py-2 pl-9 text-[11px]"
                placeholder="Search email or external ID"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <button className="btn-secondary h-9 px-3 text-[10px]" disabled={busy}>
              Search
            </button>
          </form>
        </div>

        {shown.length === 0 ? (
          <div className="px-5 py-16 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#edf6f0] text-[#438267]">
              <UserRoundSearch size={20} />
            </span>
            <div className="mt-4 text-[13px] font-semibold text-[#34453c]">
              {total ? 'No users on this page' : 'No end users yet'}
            </div>
            <p className="mt-1 text-[11px] text-[#8b9890]">
              Create an identity here or onboard users through the tenant API.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left">
              <thead>
                <tr className="bg-[#fafcfa] text-[9px] font-bold uppercase tracking-[.12em] text-[#99a49d]">
                  <th className="px-5 py-3">End user</th>
                  <th className="px-4 py-3">TOTP</th>
                  <th className="px-4 py-3">Devices</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eff2f0]">
                {shown.map((user) => (
                  <tr key={user.id} className="hover:bg-[#fbfdfb]">
                    <td className="px-5 py-3.5">
                      <div className="text-[11px] font-semibold text-[#34443b]">{user.email}</div>
                      <div className="mt-1 text-[9px] text-[#9ba69f]">
                        {user.externalId
                          ? `External ID · ${user.externalId}`
                          : `ID · ${user.id.slice(0, 8)}`}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`status-pill ${
                          user.twoFactorEnabled
                            ? 'bg-[#e9f6ed] text-[#347555]'
                            : 'bg-[#fff6e3] text-[#926a1f]'
                        }`}
                      >
                        <ShieldCheck size={12} />
                        {user.twoFactorEnabled ? 'Enabled' : 'Not enrolled'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#66756c]">
                      <span className="inline-flex items-center gap-1.5">
                        <Smartphone size={13} />
                        {user.activeDevices || 0}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-[10px] text-[#8e9a92]">
                      <ClientDateTime value={user.createdAt} />
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => void openUser(user)}
                          className="rounded-lg px-2.5 py-1.5 text-[10px] font-semibold text-[#527461] hover:bg-[#edf6f0]"
                        >
                          Manage
                        </button>
                        <button
                          onClick={() => void toggle(user)}
                          className="rounded-lg px-2.5 py-1.5 text-[10px] text-[#66756c] hover:bg-[#f0f3f1]"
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

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#edf1ee] bg-[#fcfdfc] px-5 py-3 text-[9px] text-[#96a29a]">
          <span>
            {total === 0
              ? 'No users'
              : `Showing ${offset + 1}–${Math.min(offset + shown.length, total)} of ${total}`}
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => void loadPage(Math.max(0, offset - PAGE_SIZE))}
              disabled={busy || offset === 0}
              className="btn-secondary h-8 px-3 text-[10px] disabled:opacity-50"
            >
              Previous
            </button>
            <button
              onClick={() => void loadPage(offset + PAGE_SIZE)}
              disabled={busy || offset + shown.length >= total}
              className="btn-secondary h-8 px-3 text-[10px] disabled:opacity-50"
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
                External user ID <span className="font-normal text-[#9aa59e]">(optional)</span>
              </label>
              <input
                className="field text-[12px]"
                id="external-id"
                name="externalId"
                maxLength={128}
                placeholder="your-system-user-id"
              />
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
                {busy ? 'Creating…' : 'Create user'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {selected && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#11241c]/45 p-4 backdrop-blur-[3px]"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setSelected(null);
              setEnrollment(null);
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
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e9f6ed] text-[#347555]">
                  <KeyRound size={18} />
                </span>
                <h2 className="mt-4 text-[18px] font-semibold text-[#203229]">{selected.email}</h2>
                <p className="mt-1 text-[11px] text-[#87938b]">
                  Authenticator status: {selected.twoFactorEnabled ? 'enabled' : 'not enrolled'} ·{' '}
                  {devices.length} active device
                  {devices.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                onClick={() => {
                  setSelected(null);
                  setEnrollment(null);
                }}
                aria-label="Close"
                className="rounded-lg p-2 text-[#8d9991] hover:bg-[#f1f4f2]"
              >
                <X size={16} />
              </button>
            </div>

            <div className="mt-5 rounded-xl border border-[#edf1ee] p-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[10px] font-semibold text-[#42544a]">TOTP factor</div>
                  <div className="mt-1 text-[9px] text-[#8b9890]">
                    {selected.twoFactorEnabled ? 'Active and verified' : 'Setup required'}
                  </div>
                </div>
                <span
                  className={`status-pill ${
                    selected.twoFactorEnabled
                      ? 'bg-[#e9f6ed] text-[#347555]'
                      : 'bg-[#fff6e3] text-[#926a1f]'
                  }`}
                >
                  {selected.twoFactorEnabled ? 'Active' : 'Pending'}
                </span>
              </div>
              {selected.twoFactorEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    setNotice(null);
                    setResetTarget(selected);
                  }}
                  className="mt-3 inline-flex h-8 items-center gap-2 rounded-lg border border-[#f0d8d2] px-3 text-[9px] font-semibold text-[#a35446] hover:bg-[#fff6f3]"
                >
                  <RefreshCw size={12} /> Reset authenticator and devices
                </button>
              )}

              {!enrollment && (
                <div className="mt-4 space-y-3">
                  <span className="label">
                    {selected.twoFactorEnabled ? 'Add or rotate a factor' : 'QR setup method'}
                  </span>
                  <SelectField
                    ariaLabel={
                      selected.twoFactorEnabled ? 'Add or rotate a factor' : 'QR setup method'
                    }
                    value={mode}
                    onChange={(nextMode) => setMode(nextMode as typeof mode)}
                    className="h-10 text-[12px]"
                    options={[
                      {
                        value: 'authenticator',
                        label: 'Standard authenticator app',
                        icon: <KeyRound size={13} />,
                      },
                      {
                        value: 'authguard_mobile',
                        label: 'AuthGuard Mobile App pairing',
                        icon: <Smartphone size={13} />,
                      },
                    ]}
                  />
                  <p className="text-[10px] leading-5 text-[#87938b]">
                    Pairing another mobile device reuses the active TOTP secret, so existing
                    devices keep working. Standard authenticator setup rotates the secret after
                    proof.
                  </p>
                  <div className="flex justify-end border-t border-[#edf1ee] pt-3">
                    <button
                      onClick={() => void begin(selected)}
                      disabled={busy || selected.status !== 'active'}
                      className="btn-primary h-9 px-4 text-[10px]"
                    >
                      <RefreshCw size={13} />
                      {busy ? 'Preparing…' : 'Generate enrollment QR'}
                    </button>
                  </div>
                </div>
              )}

              {enrollment && (
                <div className="mt-4">
                  <div className="rounded-xl border border-[#f0e5c6] bg-[#fffbf1] p-3 text-[10px] leading-5 text-[#795c21]">
                    This QR expires at <ClientDateTime value={enrollment.expiresAt} /> and contains
                    the TOTP setup secret.
                  </div>

                  <div className="mt-3 flex flex-col items-center rounded-2xl border border-[#edf1ee] bg-[#fbfdfb] p-4">
                    {mode === 'authguard_mobile' && enrollment.mobileQr ? (
                      <>
                        <Image
                          src={enrollment.mobileQr}
                          alt="AuthGuard Mobile App pairing QR"
                          width={240}
                          height={240}
                          unoptimized
                        />
                        <div className="text-[10px] font-semibold text-[#405247]">
                          Scan in AuthGuard Mobile App
                        </div>
                        <a
                          href="/downloads/authguard.apk"
                          download="authguard.apk"
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#d6e2d9] bg-white px-3 py-1.5 text-[10px] font-semibold text-[#235440] transition hover:bg-[#f2f7f3]"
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
                        <div className="text-[10px] font-semibold text-[#405247]">
                          Scan in an authenticator app
                        </div>
                      </>
                    )}
                  </div>

                  <div className="mt-3 rounded-xl bg-[#f5f8f5] p-3">
                    <div className="text-[9px] font-bold uppercase tracking-wide text-[#8b9890]">
                      Manual setup key
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="min-w-0 flex-1 break-all text-[11px] font-semibold text-[#304037]">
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
                  </div>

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
                          className="btn-primary h-10 shrink-0 px-4 text-[11px]"
                          disabled={busy || code.replace(/\s/g, '').length !== 6}
                        >
                          <Check size={14} />
                          {busy ? 'Verifying…' : 'Verify & activate'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="mt-4 rounded-xl bg-[#f0faf3] px-3 py-2.5 text-[10px] text-[#286344]">
                      Waiting for the AuthGuard mobile app to complete pairing…
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[11px] font-semibold text-[#405247]">
                  Paired AuthGuard devices
                </h3>
                <span className="text-[9px] text-[#8b9890]">{devices.length} active</span>
              </div>

              {devices.length === 0 ? (
                <div className="rounded-xl bg-[#fafcfa] px-3 py-4 text-center text-[10px] text-[#8b9890]">
                  No active mobile devices are paired.
                </div>
              ) : (
                <div className="divide-y divide-[#edf1ee] rounded-xl border border-[#edf1ee]">
                  {devices.map((device) => (
                    <div key={device.id} className="flex items-center gap-3 px-3 py-2.5">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#edf6f0] text-[#438267]">
                        <Smartphone size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[10px] font-semibold text-[#405247]">
                          {device.device_name}
                        </div>
                        <div className="mt-0.5 text-[9px] text-[#8b9890]">
                          Paired <ClientDateTime value={device.created_at} />
                        </div>
                      </div>
                      <button
                        onClick={() => {
                          setNotice(null);
                          setDeviceTarget(device);
                        }}
                        className="rounded-lg px-2.5 py-1.5 text-[9px] font-semibold text-[#9b5549] hover:bg-[#fff2ef]"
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
        title="Revoke this device?"
        description={
          deviceTarget
            ? `${deviceTarget.device_name} will no longer be registered for this end user.`
            : ''
        }
        confirmLabel="Revoke device"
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
    <div className="card px-4 py-4">
      <div className="text-[9px] font-bold uppercase tracking-[.12em] text-[#9aa59e]">{title}</div>
      <div className="mt-1 text-[20px] font-semibold tracking-[-.04em] text-[#263930]">{value}</div>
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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#11241c]/45 p-4 backdrop-blur-[3px]">
      <section
        role="dialog"
        aria-modal="true"
        className="surface-shadow w-full max-w-[450px] rounded-[22px] border border-white/70 bg-white p-6 sm:p-7"
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[18px] font-semibold text-[#203229]">{title}</h2>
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
