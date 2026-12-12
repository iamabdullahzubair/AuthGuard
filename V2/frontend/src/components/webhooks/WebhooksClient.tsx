'use client';

import { FormEvent, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  LoaderCircle,
  Plus,
  RotateCw,
  Send,
  Trash2,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '@/lib/api';
import { ClientDateTime } from '@/components/ClientDateTime';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

type Endpoint = {
  id: string;
  url: string;
  customHeaderNames: string[];
  events: string[];
  isActive: boolean;
  deliveryCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
};
type Delivery = {
  id: string | null;
  jobId: string;
  webhookId: string;
  url: string;
  event: string;
  status: string;
  attempt: number | null;
  responseStatus: number | null;
  error: string | null;
  queuedAt: string;
  attemptedAt: string | null;
};
const eventOptions = [
  { id: 'login.approved', label: 'Login approved' },
  { id: 'login.denied', label: 'Login denied' },
  { id: 'user.enrolled', label: 'User enrolled' },
];

export function WebhooksClient({
  initialWebhooks,
  initialDeliveries,
  initialError,
}: {
  initialWebhooks: Endpoint[];
  initialDeliveries: Delivery[];
  initialError: string;
}) {
  const [hooks, setHooks] = useState(initialWebhooks);
  const [deliveries, setDeliveries] = useState(initialDeliveries);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState(['login.approved', 'login.denied']);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(initialError);
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState<Endpoint | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editEvents, setEditEvents] = useState<string[]>([]);
  const [editHeaders, setEditHeaders] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Endpoint | null>(null);

  async function refresh() {
    const [endpointData, deliveryData] = await Promise.all([
      apiRequest<{ webhooks: Endpoint[] }>('webhooks'),
      apiRequest<{ deliveries: Delivery[] }>('webhooks/deliveries?limit=20&offset=0'),
    ]);
    setHooks(endpointData.webhooks);
    setDeliveries(deliveryData.deliveries);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('create');
    setNotice('');
    setSecret('');
    try {
      const result = await apiRequest<{ webhook: Endpoint; secret: string }>('webhooks', {
        method: 'POST',
        body: JSON.stringify({ url, events, customHeaders: {} }),
      });
      setHooks((current) => [result.webhook, ...current]);
      setSecret(result.secret);
      setUrl('');
      setCreating(false);
      setNotice('Endpoint created. Copy the signing secret now; it is only shown once.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create endpoint.');
    } finally {
      setBusy('');
    }
  }

  async function toggle(hook: Endpoint) {
    setBusy(hook.id);
    setNotice('');
    try {
      await apiRequest(`webhooks/${hook.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !hook.isActive }),
      });
      setHooks((current) =>
        current.map((item) => (item.id === hook.id ? { ...item, isActive: !item.isActive } : item))
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update endpoint.');
    } finally {
      setBusy('');
    }
  }

  function beginEdit(hook: Endpoint) {
    setEditing(hook);
    setEditUrl(hook.url);
    setEditEvents(hook.events);
    setEditHeaders('');
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    let customHeaders: Record<string, string> | undefined;
    if (editHeaders.trim()) {
      try {
        const parsed: unknown = JSON.parse(editHeaders);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed) ||
          Object.values(parsed).some((value) => typeof value !== 'string')
        ) {
          throw new Error('Custom headers must be a JSON object with string values.');
        }
        customHeaders = parsed as Record<string, string>;
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Custom headers JSON is invalid.');
        return;
      }
    }
    setBusy(editing.id);
    setNotice('');
    try {
      await apiRequest(`webhooks/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          url: editUrl,
          events: editEvents,
          ...(customHeaders ? { customHeaders } : {}),
        }),
      });
      await refresh();
      setEditing(null);
      setNotice('Webhook endpoint updated.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update endpoint.');
    } finally {
      setBusy('');
    }
  }

  async function test(hook: Endpoint) {
    setBusy(hook.id);
    setNotice('');
    try {
      await apiRequest(`webhooks/${hook.id}/test`, { method: 'POST', body: JSON.stringify({}) });
      await refresh();
      setNotice('Test event queued for delivery.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not queue test event.');
    } finally {
      setBusy('');
    }
  }

  async function remove(hook: Endpoint) {
    setBusy(hook.id);
    setNotice('');
    try {
      await apiRequest(`webhooks/${hook.id}`, { method: 'DELETE' });
      setHooks((current) => current.filter((item) => item.id !== hook.id));
      setDeliveries((current) => current.filter((item) => item.webhookId !== hook.id));
      setDeleteTarget(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not delete endpoint.');
    } finally {
      setBusy('');
    }
  }

  async function retry(delivery: Delivery) {
    if (!delivery.id) return;
    setBusy(delivery.id);
    setNotice('');
    try {
      await apiRequest(`webhooks/deliveries/${delivery.id}/retry`, { method: 'POST' });
      await refresh();
      setNotice('Retry queued.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not retry delivery.');
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <Webhook size={14} /> Integrations
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">Webhooks</h1>
          <p className="mt-1.5 text-[12px] text-[#849088]">
            Deliver signed tenant events to your application and inspect each attempt.
          </p>
        </div>
        <button
          className="btn-primary h-9 px-4 text-[10px]"
          onClick={() => setCreating((value) => !value)}
        >
          <Plus size={14} /> Add endpoint
        </button>
      </header>

      {notice && (
        <div
          role="status"
          className="rounded-xl border border-[#dce9e0] bg-white px-4 py-3 text-[11px] text-[#426552]"
        >
          {notice}
        </div>
      )}
      {secret && (
        <div className="rounded-xl border border-[#f0dca8] bg-[#fff9e9] p-4 text-[11px] text-[#775719]">
          <strong>Signing secret — copy it now.</strong>
          <div className="mt-2 flex gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-white p-2">{secret}</code>
            <button
              className="btn-secondary h-9 shrink-0 px-3 text-[10px]"
              onClick={() => navigator.clipboard.writeText(secret)}
            >
              <Copy size={13} /> Copy
            </button>
          </div>
        </div>
      )}

      {creating && (
        <form onSubmit={create} className="card space-y-4 p-5">
          <div>
            <label className="label" htmlFor="webhook-url">
              HTTPS endpoint URL
            </label>
            <input
              id="webhook-url"
              type="url"
              required
              pattern="https://.+"
              className="field mt-2 h-10 w-full text-[12px]"
              placeholder="https://api.example.com/authguard/events"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <fieldset>
            <legend className="label mb-2">Events</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {eventOptions.map((item) => (
                <label key={item.id} className="flex items-center gap-2 text-[11px] text-[#52645a]">
                  <input
                    type="checkbox"
                    checked={events.includes(item.id)}
                    onChange={(e) =>
                      setEvents((current) =>
                        e.target.checked
                          ? [...current, item.id]
                          : current.filter((value) => value !== item.id)
                      )
                    }
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn-secondary h-9 px-4 text-[10px]"
              onClick={() => setCreating(false)}
            >
              Cancel
            </button>
            <button
              className="btn-primary h-9 px-4 text-[10px]"
              disabled={busy === 'create' || !events.length}
            >
              {busy === 'create' ? (
                <LoaderCircle size={13} className="animate-spin" />
              ) : (
                <Check size={13} />
              )}{' '}
              Create endpoint
            </button>
          </div>
        </form>
      )}

      {editing && (
        <form onSubmit={saveEdit} className="card space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-[#293a31]">Edit endpoint</h2>
            <button
              type="button"
              className="text-[10px] text-[#718078]"
              onClick={() => setEditing(null)}
            >
              Cancel
            </button>
          </div>
          <div>
            <label className="label" htmlFor="edit-webhook-url">
              HTTPS endpoint URL
            </label>
            <input
              id="edit-webhook-url"
              type="url"
              required
              pattern="https://.+"
              className="field mt-2 h-10 w-full text-[12px]"
              value={editUrl}
              onChange={(e) => setEditUrl(e.target.value)}
            />
          </div>
          <fieldset>
            <legend className="label mb-2">Events</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {eventOptions.map((item) => (
                <label key={item.id} className="flex items-center gap-2 text-[11px] text-[#52645a]">
                  <input
                    type="checkbox"
                    checked={editEvents.includes(item.id)}
                    onChange={(e) =>
                      setEditEvents((current) =>
                        e.target.checked
                          ? [...current, item.id]
                          : current.filter((value) => value !== item.id)
                      )
                    }
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label className="label" htmlFor="edit-webhook-headers">
              Custom headers replacement (JSON)
            </label>
            <textarea
              id="edit-webhook-headers"
              className="field mt-2 min-h-24 w-full font-mono text-[10px]"
              placeholder={'{"Authorization":"Bearer …"}'}
              value={editHeaders}
              onChange={(e) => setEditHeaders(e.target.value)}
              spellCheck={false}
            />
            <p className="mt-1 text-[9px] text-[#8b9890]">
              Existing values are hidden and retained if left blank. Enter a JSON object to replace
              them. Values are encrypted at rest; AuthGuard signature headers are managed
              automatically.
            </p>
          </div>
          <div className="flex justify-end">
            <button
              className="btn-primary h-9 px-4 text-[10px]"
              disabled={Boolean(busy) || !editEvents.length}
            >
              Save endpoint
            </button>
          </div>
        </form>
      )}

      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#e9efeb] px-5 py-4">
          <div>
            <h2 className="text-[13px] font-semibold text-[#293a31]">Endpoints</h2>
            <p className="mt-1 text-[10px] text-[#89968e]">
              Secrets are only displayed when an endpoint is created.
            </p>
          </div>
          <span className="rounded-full bg-[#eff5f0] px-2.5 py-1 text-[10px] font-semibold text-[#52715e]">
            {hooks.length} total
          </span>
        </div>
        {!hooks.length ? (
          <div className="px-5 py-12 text-center text-[11px] text-[#89968e]">
            No webhook endpoints yet. Add an HTTPS endpoint to start receiving events.
          </div>
        ) : (
          <div className="divide-y divide-[#edf1ee]">
            {hooks.map((hook) => (
              <article key={hook.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#edf5ef] text-[#4a795d]">
                  <Webhook size={16} />
                </div>
                <div className="min-w-[200px] flex-1">
                  <div className="break-all text-[11px] font-semibold text-[#304138]">
                    {hook.url}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {hook.events.map((eventName) => (
                      <span
                        key={eventName}
                        className="rounded-md bg-[#f2f6f3] px-1.5 py-1 text-[9px] text-[#64756b]"
                      >
                        {eventName}
                      </span>
                    ))}
                  </div>
                  <div className="mt-1.5 text-[9px] text-[#9aa49e]">
                    {hook.deliveryCount} deliveries
                    {hook.lastDeliveryAt ? (
                      <>
                        {' '}
                        · Last <ClientDateTime value={hook.lastDeliveryAt} />
                      </>
                    ) : (
                      ''
                    )}
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-1 text-[9px] font-semibold ${hook.isActive ? 'bg-[#e9f6ed] text-[#397451]' : 'bg-[#f2f2f2] text-[#777]'}`}
                >
                  {hook.isActive ? 'Active' : 'Paused'}
                </span>
                <button
                  disabled={busy === hook.id}
                  className="btn-secondary h-8 px-2.5 text-[9px]"
                  onClick={() => beginEdit(hook)}
                >
                  Edit
                </button>
                <button
                  disabled={busy === hook.id}
                  className="btn-secondary h-8 px-2.5 text-[9px]"
                  onClick={() => void toggle(hook)}
                >
                  {busy === hook.id ? (
                    <LoaderCircle size={12} className="animate-spin" />
                  ) : hook.isActive ? (
                    'Pause'
                  ) : (
                    'Resume'
                  )}
                </button>
                <button
                  disabled={busy === hook.id || !hook.isActive}
                  className="btn-secondary h-8 px-2.5 text-[9px]"
                  onClick={() => void test(hook)}
                >
                  <Send size={12} /> Test
                </button>
                <button
                  disabled={busy === hook.id}
                  aria-label="Delete endpoint"
                  className="btn-secondary h-8 px-2.5 text-[9px] text-[#9b4c42]"
                  onClick={() => {
                    setNotice('');
                    setDeleteTarget(hook);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="card overflow-hidden">
        <div className="flex items-center gap-2 border-b border-[#e9efeb] px-5 py-4">
          <Activity size={15} className="text-[#54816a]" />
          <div>
            <h2 className="text-[13px] font-semibold text-[#293a31]">Recent delivery activity</h2>
            <p className="mt-1 text-[10px] text-[#89968e]">
              Latest 20 delivery cycles across your endpoints.
            </p>
          </div>
          <button
            className="ml-auto btn-secondary h-8 px-2.5 text-[9px]"
            onClick={() => void refresh()}
          >
            <RotateCw size={12} /> Refresh
          </button>
        </div>
        {!deliveries.length ? (
          <div className="px-5 py-10 text-center text-[11px] text-[#89968e]">
            Delivery attempts will appear here when events are generated.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left">
              <thead className="bg-[#f8faf8] text-[9px] uppercase tracking-[.1em] text-[#89968e]">
                <tr>
                  <th className="px-5 py-3 font-semibold">Event / endpoint</th>
                  <th className="px-3 py-3 font-semibold">Status</th>
                  <th className="px-3 py-3 font-semibold">Attempt</th>
                  <th className="px-3 py-3 font-semibold">HTTP</th>
                  <th className="px-3 py-3 font-semibold">Time</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#edf1ee]">
                {deliveries.map((delivery) => (
                  <tr key={delivery.jobId} className="text-[10px] text-[#52645a]">
                    <td className="max-w-[340px] px-5 py-3">
                      <div className="font-semibold text-[#304138]">{delivery.event}</div>
                      <div className="mt-1 truncate text-[9px] text-[#98a39c]">{delivery.url}</div>
                      {delivery.error && (
                        <div className="mt-1 text-[9px] text-[#a05247]">{delivery.error}</div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={`rounded-full px-2 py-1 text-[9px] ${delivery.status === 'success' ? 'bg-[#e9f6ed] text-[#397451]' : delivery.status === 'failed' || delivery.status === 'dead' ? 'bg-[#fff0ed] text-[#a05247]' : delivery.status === 'skipped' ? 'bg-[#f0f2f1] text-[#78847d]' : 'bg-[#fff7e6] text-[#99702b]'}`}
                      >
                        {delivery.status}
                      </span>
                    </td>
                    <td className="px-3 py-3">{delivery.attempt ?? '—'}</td>
                    <td className="px-3 py-3">{delivery.responseStatus ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-3">
                      {delivery.attemptedAt ? (
                        <ClientDateTime value={delivery.attemptedAt} />
                      ) : (
                        <ClientDateTime value={delivery.queuedAt} />
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {delivery.status === 'failed' && delivery.id && (
                        <button
                          disabled={busy === delivery.id}
                          className="btn-secondary h-7 px-2 text-[9px]"
                          onClick={() => void retry(delivery)}
                        >
                          <RotateCw size={11} /> Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete webhook endpoint?"
        description={
          deleteTarget
            ? `Delete ${deleteTarget.url}? New events will no longer be delivered to this endpoint.`
            : ''
        }
        confirmLabel="Delete endpoint"
        loading={Boolean(deleteTarget && busy === deleteTarget.id)}
        error={notice || null}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => (deleteTarget ? remove(deleteTarget) : undefined)}
      />
    </div>
  );
}
