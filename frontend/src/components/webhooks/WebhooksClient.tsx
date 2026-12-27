'use client';

import { FormEvent, Fragment, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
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
import { SelectField } from '@/components/ui/SelectField';

type Endpoint = {
  id: string;
  url: string;
  customHeaderNames: string[];
  queryParamNames: string[];
  events: string[];
  isActive: boolean;
  deliveryCount: number;
  lastDeliveryAt: string | null;
  createdAt: string;
};
type Delivery = {
  id: string | null;
  jobId: string;
  eventId: string | null;
  webhookId: string;
  url: string;
  event: string;
  status: string;
  jobStatus: string;
  attempt: number | null;
  attempts: number;
  maxAttempts: number;
  responseStatus: number | null;
  responseBody: string | null;
  durationMs: number | null;
  latencyMs: number | null;
  error: string | null;
  lastError: string | null;
  createdAt: string;
  queuedAt: string;
  lastAttemptAt: string | null;
  attemptedAt: string | null;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  requestMetadata?: {
    method: string;
    url: string;
    event: string;
    eventId: string | null;
    customHeaderNames: string[];
    queryParamNames: string[];
  };
};
type Pagination = {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
};
type TestPingResult = {
  deliveryJobId: string;
  deliveryId?: string;
  status: string;
  responseStatus?: number | null;
  latencyMs?: number | null;
  durationMs?: number | null;
  error?: string | null;
  message?: string;
};
const eventOptions = [
  { id: 'login.approved', label: 'Login approved' },
  { id: 'login.denied', label: 'Login denied' },
  { id: 'user.enrolled', label: 'User enrolled' },
];
const statusFilterOptions = ['delivered', 'pending', 'retrying', 'dead', 'failed', 'skipped'];
const eventFilterOptions = [...eventOptions.map((item) => item.id), 'webhook.test'];
const DELIVERY_PAGE_SIZE = 20;

function statusBadgeClass(status: string) {
  if (status === 'delivered' || status === 'success') return 'bg-wash text-iris';
  if (status === 'failed' || status === 'dead') return 'bg-[#fff0ed] text-[#a05247]';
  if (status === 'retrying') return 'bg-[#fff3e0] text-[#a0621e]';
  if (status === 'skipped') return 'bg-[#f0f2f1] text-[#78847d]';
  return 'bg-[#fff7e6] text-[#99702b]';
}

function parseStringMap(value: string, label: string): Record<string, string> {
  const parsed: unknown = JSON.parse(value || '{}');
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.values(parsed).some((item) => typeof item !== 'string')
  ) {
    throw new Error(`${label} must be a JSON object with string values.`);
  }
  return parsed as Record<string, string>;
}

export function WebhooksClient({
  initialWebhooks,
  initialDeliveries,
  initialPagination,
  initialError,
}: {
  initialWebhooks: Endpoint[];
  initialDeliveries: Delivery[];
  initialPagination: Pagination;
  initialError: string;
}) {
  const [hooks, setHooks] = useState(initialWebhooks);
  const [deliveries, setDeliveries] = useState(initialDeliveries);
  const [pagination, setPagination] = useState<Pagination>(initialPagination);
  const [filterStatus, setFilterStatus] = useState('');
  const [filterEvent, setFilterEvent] = useState('');
  const [filterWebhookId, setFilterWebhookId] = useState('');
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [loadingDeliveries, setLoadingDeliveries] = useState(false);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState(['login.approved', 'login.denied']);
  const [headersText, setHeadersText] = useState('{}');
  const [queryParamsText, setQueryParamsText] = useState('{}');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(initialError);
  const [noticeTone, setNoticeTone] = useState<'info' | 'error'>(initialError ? 'error' : 'info');
  const [secret, setSecret] = useState('');
  const [editing, setEditing] = useState<Endpoint | null>(null);
  const [editUrl, setEditUrl] = useState('');
  const [editEvents, setEditEvents] = useState<string[]>([]);
  const [editHeaders, setEditHeaders] = useState('');
  const [editQueryParams, setEditQueryParams] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Endpoint | null>(null);

  function showNotice(message: string, tone: 'info' | 'error' = 'info') {
    setNotice(message);
    setNoticeTone(tone);
  }

  async function fetchDeliveries(
    overrides: { status?: string; event?: string; webhookId?: string; offset?: number } = {}
  ) {
    const status = overrides.status ?? filterStatus;
    const event = overrides.event ?? filterEvent;
    const webhookId = overrides.webhookId ?? filterWebhookId;
    const offset = overrides.offset ?? pagination.offset;
    const params = new URLSearchParams({
      limit: String(DELIVERY_PAGE_SIZE),
      offset: String(offset),
    });
    if (status) params.set('status', status);
    if (event) params.set('event', event);
    if (webhookId) params.set('webhookId', webhookId);

    setLoadingDeliveries(true);
    try {
      const deliveryData = await apiRequest<{ deliveries: Delivery[]; pagination: Pagination }>(
        `webhooks/deliveries?${params.toString()}`
      );
      setDeliveries(deliveryData.deliveries);
      setPagination(deliveryData.pagination);
    } catch (error) {
      showNotice(
        error instanceof Error ? error.message : 'Could not load delivery logs.',
        'error'
      );
    } finally {
      setLoadingDeliveries(false);
    }
  }

  async function refresh() {
    const [endpointData] = await Promise.all([
      apiRequest<{ webhooks: Endpoint[] }>('webhooks'),
      fetchDeliveries(),
    ]);
    setHooks(endpointData.webhooks);
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let customHeaders: Record<string, string>;
    let queryParams: Record<string, string>;
    try {
      customHeaders = parseStringMap(headersText, 'Headers');
      queryParams = parseStringMap(queryParamsText, 'Query parameters');
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : 'Webhook request configuration is invalid.'
      );
      return;
    }
    setBusy('create');
    setNotice('');
    setSecret('');
    try {
      const result = await apiRequest<{ webhook: Endpoint; secret: string }>('webhooks', {
        method: 'POST',
        body: JSON.stringify({
          url,
          events,
          customHeaders,
          queryParams,
        }),
      });
      setHooks((current) => [result.webhook, ...current]);
      setSecret(result.secret);
      setUrl('');
      setHeadersText('{}');
      setQueryParamsText('{}');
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
    setEditQueryParams('');
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    let customHeaders: Record<string, string> | undefined;
    let queryParams: Record<string, string> | undefined;
    if (editHeaders.trim()) {
      try {
        const parsed: unknown = JSON.parse(editHeaders);
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          Array.isArray(parsed) ||
          Object.values(parsed).some((value) => typeof value !== 'string')
        ) {
          throw new Error('Headers must be a JSON object with string values.');
        }
        customHeaders = parsed as Record<string, string>;
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Headers JSON is invalid.');
        return;
      }
    }
    if (editQueryParams.trim()) {
      try {
        queryParams = parseStringMap(editQueryParams, 'Query parameters');
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Query parameters JSON is invalid.');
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
          ...(queryParams ? { queryParams } : {}),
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
    setBusy(`test:${hook.id}`);
    setNotice('');
    try {
      const result = await apiRequest<TestPingResult>(`webhooks/${hook.id}/test`, {
        method: 'POST',
        body: JSON.stringify({ sync: true }),
      });
      const [endpointData] = await Promise.all([
        apiRequest<{ webhooks: Endpoint[] }>('webhooks'),
        fetchDeliveries({ offset: 0 }),
      ]);
      setHooks(endpointData.webhooks);
      const latency = result.latencyMs ?? result.durationMs;
      if (result.status === 'delivered') {
        showNotice(
          result.message ||
            `Test event delivered (HTTP ${result.responseStatus ?? '2xx'}${latency != null ? ` in ${latency} ms` : ''}).`,
          'info'
        );
      } else {
        showNotice(
          result.message ||
            `Test event failed${result.responseStatus ? ` (HTTP ${result.responseStatus})` : ''}${result.error ? `: ${result.error}` : ''}.`,
          'error'
        );
      }
      if (result.deliveryJobId) setExpandedJobId(result.deliveryJobId);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Could not send test event.', 'error');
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
      showNotice(error instanceof Error ? error.message : 'Could not delete endpoint.', 'error');
    } finally {
      setBusy('');
    }
  }

  async function retry(delivery: Delivery) {
    const targetId = delivery.id ?? delivery.jobId;
    if (!targetId) return;
    setBusy(`replay:${delivery.jobId}`);
    setNotice('');
    try {
      await apiRequest(`webhooks/deliveries/${targetId}/retry`, { method: 'POST' });
      await fetchDeliveries({ offset: 0 });
      showNotice(`Replay queued for ${delivery.event}.`, 'info');
    } catch (error) {
      showNotice(error instanceof Error ? error.message : 'Could not replay delivery.', 'error');
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.14em] text-iris">
            <Webhook size={14} /> Integrations
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-ink">Webhooks</h1>
          <p className="mt-1.5 text-[12px] text-muted">
            Configure signed event deliveries, then inspect each request and delivery attempt.
          </p>
        </div>
        <button
          className="btn-primary h-9 px-4 text-[11px]"
          onClick={() => setCreating((value) => !value)}
        >
          <Plus size={14} /> Add endpoint
        </button>
      </header>

      {notice && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-[12px] ${
            noticeTone === 'error'
              ? 'border-[#f0cfc9] bg-[#fff5f3] text-[#8d3c32]'
              : 'border-[#dce9e0] bg-white text-[#426552]'
          }`}
        >
          {notice}
        </div>
      )}
      {secret && (
        <div className="rounded-xl border border-[#f0dca8] bg-[#fff9e9] p-4 text-[12px] text-[#775719]">
          <strong>Signing secret — copy it now.</strong>
          <div className="mt-2 flex gap-2">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-white p-2">{secret}</code>
            <button
              className="btn-secondary h-9 shrink-0 px-3 text-[11px]"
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
                <label key={item.id} className="flex items-center gap-2 text-[12px] text-muted">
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
          <RequestConfigFields
            prefix="create"
            headers={headersText}
            queryParams={queryParamsText}
            onHeadersChange={setHeadersText}
            onQueryParamsChange={setQueryParamsText}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn-secondary h-9 px-4 text-[11px]"
              onClick={() => setCreating(false)}
            >
              Cancel
            </button>
            <button
              className="btn-primary h-9 px-4 text-[11px]"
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
              className="text-[11px] text-muted"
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
                <label key={item.id} className="flex items-center gap-2 text-[12px] text-muted">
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
          <RequestConfigFields
            prefix="edit"
            headers={editHeaders}
            queryParams={editQueryParams}
            onHeadersChange={setEditHeaders}
            onQueryParamsChange={setEditQueryParams}
            editMode
          />
          <div className="flex justify-end">
            <button
              className="btn-primary h-9 px-4 text-[11px]"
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
            <p className="mt-1 text-[11px] text-muted">
              Secrets are only displayed when an endpoint is created.
            </p>
          </div>
          <span className="rounded-full bg-[#eff5f0] px-2.5 py-1 text-[11px] font-semibold text-[#52715e]">
            {hooks.length} total
          </span>
        </div>
        {!hooks.length ? (
          <div className="px-5 py-12 text-center text-[12px] text-muted">
            No webhook endpoints yet. Add an HTTPS endpoint to start receiving events.
          </div>
        ) : (
          <div className="divide-y divide-line">
            {hooks.map((hook) => (
              <article key={hook.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-wash text-[#4a795d]">
                  <Webhook size={16} />
                </div>
                <div className="min-w-[200px] flex-1">
                  <div className="break-all text-[12px] font-semibold text-[#304138]">
                    {hook.url}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {hook.events.map((eventName) => (
                      <span
                        key={eventName}
                        className="rounded-md bg-[#f2f6f3] px-1.5 py-1 text-[10px] text-[#64756b]"
                      >
                        {eventName}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5 text-[9px] font-medium text-[#7f8d84]">
                    <span className="rounded-md bg-[#f4f7f4] px-2 py-1">
                      {hook.customHeaderNames.length} custom headers
                    </span>
                    <span className="rounded-md bg-[#f4f7f4] px-2 py-1">
                      {hook.queryParamNames.length} query params
                    </span>
                    <span className="rounded-md bg-[#eef5f0] px-2 py-1 text-iris">
                      Fixed AuthGuard JSON body
                    </span>
                  </div>
                  <div className="mt-1.5 text-[10px] text-[#9aa49e]">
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
                  className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${hook.isActive ? 'bg-wash text-iris' : 'bg-[#f2f2f2] text-[#777]'}`}
                >
                  {hook.isActive ? 'Active' : 'Paused'}
                </span>
                <button
                  disabled={busy === hook.id}
                  className="btn-secondary h-8 px-2.5 text-[10px]"
                  onClick={() => beginEdit(hook)}
                >
                  Edit
                </button>
                <button
                  disabled={busy === hook.id}
                  className="btn-secondary h-8 px-2.5 text-[10px]"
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
                  disabled={busy === `test:${hook.id}` || !hook.isActive}
                  className="btn-secondary h-8 px-2.5 text-[10px]"
                  onClick={() => void test(hook)}
                >
                  {busy === `test:${hook.id}` ? (
                    <LoaderCircle size={12} className="animate-spin" />
                  ) : (
                    <Send size={12} />
                  )}{' '}
                  Send Test Event
                </button>
                <button
                  disabled={busy === hook.id}
                  aria-label="Delete endpoint"
                  className="btn-secondary h-8 px-2.5 text-[10px] text-[#9b4c42]"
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
        <div className="flex flex-wrap items-center gap-3 border-b border-[#e9efeb] px-5 py-4">
          <div className="flex items-center gap-2">
            <Activity size={15} className="text-[#54816a]" />
            <div>
              <h2 className="text-[13px] font-semibold text-[#293a31]">Webhook delivery logs</h2>
              <p className="mt-1 text-[11px] text-muted">
                Inspect attempts, HTTP status, latency, sanitized response snippets, and replay
                failed jobs.
              </p>
            </div>
          </div>
          <button
            className="ml-auto btn-secondary h-8 px-2.5 text-[10px]"
            disabled={loadingDeliveries}
            onClick={() => void fetchDeliveries()}
          >
            {loadingDeliveries ? (
              <LoaderCircle size={12} className="animate-spin" />
            ) : (
              <RotateCw size={12} />
            )}{' '}
            Refresh
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-[#e9efeb] bg-mist px-5 py-3">
          <div className="min-w-[155px]">
            <SelectField
              ariaLabel="Filter by status"
              className="h-9"
              value={filterStatus}
              onChange={(value) => {
                setFilterStatus(value);
                void fetchDeliveries({ status: value, offset: 0 });
              }}
              options={[
                { value: '', label: 'All statuses' },
                ...statusFilterOptions.map((item) => ({ value: item, label: item })),
              ]}
            />
          </div>
          <div className="min-w-[185px]">
            <SelectField
              ariaLabel="Filter by event"
              className="h-9"
              searchable
              searchPlaceholder="Filter events..."
              value={filterEvent}
              onChange={(value) => {
                setFilterEvent(value);
                void fetchDeliveries({ event: value, offset: 0 });
              }}
              options={[
                { value: '', label: 'All events' },
                ...eventFilterOptions.map((item) => ({ value: item, label: item })),
              ]}
            />
          </div>
          <div className="min-w-[185px] max-w-[260px]">
            <SelectField
              ariaLabel="Filter by endpoint"
              className="h-9"
              searchable={hooks.length > 5}
              searchPlaceholder="Filter endpoints..."
              value={filterWebhookId}
              onChange={(value) => {
                setFilterWebhookId(value);
                void fetchDeliveries({ webhookId: value, offset: 0 });
              }}
              options={[
                { value: '', label: 'All endpoints' },
                ...hooks.map((hook) => ({ value: hook.id, label: hook.url })),
              ]}
            />
          </div>
          {(filterStatus || filterEvent || filterWebhookId) && (
            <button
              type="button"
              className="btn-secondary h-8 px-2.5 text-[10px]"
              onClick={() => {
                setFilterStatus('');
                setFilterEvent('');
                setFilterWebhookId('');
                void fetchDeliveries({ status: '', event: '', webhookId: '', offset: 0 });
              }}
            >
              Clear filters
            </button>
          )}
          <span className="ml-auto text-[10px] text-muted">{pagination.total} total</span>
        </div>

        {!deliveries.length ? (
          <div className="px-5 py-10 text-center text-[12px] text-muted">
            No delivery logs match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left">
              <thead className="bg-mist text-[10px] uppercase tracking-[.1em] text-muted">
                <tr>
                  <th className="px-5 py-3 font-semibold">Event / endpoint</th>
                  <th className="px-3 py-3 font-semibold">Status</th>
                  <th className="px-3 py-3 font-semibold">Attempts</th>
                  <th className="px-3 py-3 font-semibold">HTTP</th>
                  <th className="px-3 py-3 font-semibold">Latency</th>
                  <th className="px-3 py-3 font-semibold">Time</th>
                  <th className="px-5 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {deliveries.map((delivery) => {
                  const isExpanded = expandedJobId === delivery.jobId;
                  const canReplay = delivery.status === 'failed' || delivery.status === 'dead';
                  const matchingHook = hooks.find((item) => item.id === delivery.webhookId);
                  const isHookPaused = matchingHook ? !matchingHook.isActive : false;
                  const latency = delivery.latencyMs ?? delivery.durationMs;
                  return (
                    <Fragment key={delivery.jobId}>
                      <tr className="text-[11px] text-muted hover:bg-[#fafcfa]">
                        <td className="max-w-[320px] px-5 py-3">
                          <div className="font-semibold text-[#304138]">{delivery.event}</div>
                          <div className="mt-1 truncate text-[10px] text-muted">{delivery.url}</div>
                          {delivery.error && (
                            <div className="mt-1 truncate text-[10px] text-[#a05247]">
                              {delivery.error}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`rounded-full px-2 py-1 text-[10px] font-medium ${statusBadgeClass(delivery.status)}`}
                          >
                            {delivery.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          {delivery.attempt ?? delivery.attempts ?? 0} /{' '}
                          {delivery.maxAttempts ?? 12}
                        </td>
                        <td className="px-3 py-3 font-mono text-[10px]">
                          {delivery.responseStatus ?? '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 font-mono text-[10px]">
                          {latency != null ? `${latency} ms` : '—'}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          {delivery.lastAttemptAt || delivery.attemptedAt ? (
                            <ClientDateTime
                              value={(delivery.lastAttemptAt || delivery.attemptedAt) as string}
                            />
                          ) : (
                            <ClientDateTime value={delivery.createdAt || delivery.queuedAt} />
                          )}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              className="btn-secondary h-7 px-2 text-[10px]"
                              onClick={() => setExpandedJobId(isExpanded ? null : delivery.jobId)}
                            >
                              {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}{' '}
                              Details
                            </button>
                            {canReplay && (
                              <button
                                type="button"
                                disabled={busy === `replay:${delivery.jobId}` || isHookPaused}
                                title={
                                  isHookPaused
                                    ? 'Endpoint is paused. Resume the endpoint before replaying.'
                                    : 'Replay this delivery'
                                }
                                className="btn-secondary h-7 px-2 text-[10px]"
                                onClick={() => void retry(delivery)}
                              >
                                {busy === `replay:${delivery.jobId}` ? (
                                  <LoaderCircle size={11} className="animate-spin" />
                                ) : (
                                  <RotateCw size={11} />
                                )}{' '}
                                Replay
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[#f8faf8]">
                          <td colSpan={7} className="px-5 py-4">
                            <div className="grid gap-4 md:grid-cols-2">
                              <div className="space-y-2 text-[11px]">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                                  Delivery metadata
                                </p>
                                <dl className="grid grid-cols-[120px_1fr] gap-x-2 gap-y-1 rounded-xl border border-line bg-white p-3 text-[10px]">
                                  <dt className="text-muted">Job ID</dt>
                                  <dd className="break-all font-mono text-ink">{delivery.jobId}</dd>
                                  <dt className="text-muted">Event ID</dt>
                                  <dd className="break-all font-mono text-ink">
                                    {delivery.eventId ?? '—'}
                                  </dd>
                                  <dt className="text-muted">Method / URL</dt>
                                  <dd className="break-all font-mono text-ink">
                                    {delivery.requestMetadata?.method ?? 'POST'} {delivery.url}
                                  </dd>
                                  <dt className="text-muted">Custom headers</dt>
                                  <dd className="font-mono text-ink">
                                    {delivery.requestMetadata?.customHeaderNames?.length
                                      ? delivery.requestMetadata.customHeaderNames.join(', ')
                                      : 'None'}
                                  </dd>
                                  <dt className="text-muted">Query params</dt>
                                  <dd className="font-mono text-ink">
                                    {delivery.requestMetadata?.queryParamNames?.length
                                      ? delivery.requestMetadata.queryParamNames.join(', ')
                                      : 'None'}
                                  </dd>
                                  <dt className="text-muted">Job status</dt>
                                  <dd className="font-mono text-ink">
                                    {delivery.jobStatus ?? delivery.status}
                                  </dd>
                                  <dt className="text-muted">Latency</dt>
                                  <dd className="font-mono text-ink">
                                    {latency != null ? `${latency} ms` : '—'}
                                  </dd>
                                  <dt className="text-muted">Created at</dt>
                                  <dd className="text-ink">
                                    <ClientDateTime
                                      value={delivery.createdAt || delivery.queuedAt}
                                    />
                                  </dd>
                                  <dt className="text-muted">Last attempt</dt>
                                  <dd className="text-ink">
                                    {delivery.lastAttemptAt || delivery.attemptedAt ? (
                                      <ClientDateTime
                                        value={
                                          (delivery.lastAttemptAt || delivery.attemptedAt) as string
                                        }
                                      />
                                    ) : (
                                      '—'
                                    )}
                                  </dd>
                                  <dt className="text-muted">Next retry</dt>
                                  <dd className="text-ink">
                                    {delivery.nextRetryAt ? (
                                      <ClientDateTime value={delivery.nextRetryAt} />
                                    ) : (
                                      '—'
                                    )}
                                  </dd>
                                  <dt className="text-muted">Delivered at</dt>
                                  <dd className="text-ink">
                                    {delivery.deliveredAt ? (
                                      <ClientDateTime value={delivery.deliveredAt} />
                                    ) : (
                                      '—'
                                    )}
                                  </dd>
                                </dl>
                              </div>
                              <div className="space-y-2 text-[11px]">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-muted">
                                  Response & error details
                                </p>
                                {(delivery.error || delivery.lastError) && (
                                  <div className="rounded-xl border border-[#f0cfc9] bg-[#fff5f3] p-3 text-[10px] text-[#8d3c32]">
                                    <strong className="block font-semibold">Error</strong>
                                    <span className="mt-1 block break-words font-mono">
                                      {delivery.error || delivery.lastError}
                                    </span>
                                  </div>
                                )}
                                <div className="rounded-xl border border-line bg-white p-3">
                                  <div className="mb-1.5 flex items-center justify-between text-[10px] text-muted">
                                    <span>Sanitized response snippet</span>
                                    <span className="font-mono">
                                      HTTP {delivery.responseStatus ?? '—'}
                                    </span>
                                  </div>
                                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-midnight p-3 font-mono text-[10px] leading-4 text-[#e1eee5]">
                                    {delivery.responseBody || 'No response body recorded.'}
                                  </pre>
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagination.total > DELIVERY_PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[#e9efeb] px-5 py-3 text-[11px] text-muted">
            <span>
              Showing {pagination.offset + 1}–
              {Math.min(pagination.offset + deliveries.length, pagination.total)} of{' '}
              {pagination.total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn-secondary h-7 px-2.5 text-[10px]"
                disabled={pagination.offset === 0 || loadingDeliveries}
                onClick={() =>
                  void fetchDeliveries({
                    offset: Math.max(0, pagination.offset - DELIVERY_PAGE_SIZE),
                  })
                }
              >
                <ChevronLeft size={12} /> Prev
              </button>
              <button
                type="button"
                className="btn-secondary h-7 px-2.5 text-[10px]"
                disabled={!pagination.hasMore || loadingDeliveries}
                onClick={() =>
                  void fetchDeliveries({ offset: pagination.offset + DELIVERY_PAGE_SIZE })
                }
              >
                Next <ChevronRight size={12} />
              </button>
            </div>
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

function RequestConfigFields({
  prefix,
  headers,
  queryParams,
  onHeadersChange,
  onQueryParamsChange,
  editMode = false,
}: {
  prefix: string;
  headers: string;
  queryParams: string;
  onHeadersChange: (value: string) => void;
  onQueryParamsChange: (value: string) => void;
  editMode?: boolean;
}) {
  return (
    <section className="space-y-4 rounded-2xl border border-line bg-mist p-4 sm:p-5">
      <div>
        <h3 className="text-[12px] font-semibold text-ink">Delivery request</h3>
        <p className="mt-1 text-[11px] leading-4 text-muted">
          Customize POST headers and query parameters. AuthGuard sends its standard event body.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <JsonConfigField
          id={`${prefix}-webhook-headers`}
          label="Custom headers"
          value={headers}
          onChange={onHeadersChange}
          placeholder={'{"Authorization":"Bearer your-token"}'}
          hint={
            editMode
              ? 'Values stay hidden. Leave blank to keep existing headers; enter {} to clear them.'
              : 'Use a JSON object. Header values are encrypted at rest.'
          }
        />
        <JsonConfigField
          id={`${prefix}-webhook-query`}
          label="Query parameters"
          value={queryParams}
          onChange={onQueryParamsChange}
          placeholder={'{"source":"authguard","token":"your-token"}'}
          hint={
            editMode
              ? 'Values stay hidden. Leave blank to keep them; enter {} to clear query parameters.'
              : 'Merged with the endpoint URL. Values are encrypted at rest.'
          }
        />
      </div>
      <WebhookContract />
    </section>
  );
}

function WebhookContract() {
  const [selectedEvent, setSelectedEvent] = useState(eventOptions[0].id);
  const contractEvents = [...eventOptions, { id: 'webhook.test', label: 'Test delivery' }];
  const eventSamples: Record<string, string> = {
    'login.approved': `{
  "id": "7f31c4b2-1a6d-4e8b-9d20-4a8e6b1c2f30",
  "event": "login.approved",
  "tenantId": "42a1b65e-8c31-4c2f-9a17-5d60e3b82f14",
  "timestamp": "2026-12-13T10:15:30.000Z",
  "data": {
    "userId": "91bd4f63-2c80-45a1-a734-836c90e1fd52",
    "email": "alex@example.com",
    "deviceId": "23c8de70-5b12-4a9f-88a1-6f3d1c7e20ab"
  }
}`,
    'login.denied': `{
  "id": "7f31c4b2-1a6d-4e8b-9d20-4a8e6b1c2f30",
  "event": "login.denied",
  "tenantId": "42a1b65e-8c31-4c2f-9a17-5d60e3b82f14",
  "timestamp": "2026-12-13T10:15:30.000Z",
  "data": {
    "userId": "91bd4f63-2c80-45a1-a734-836c90e1fd52",
    "email": "alex@example.com",
    "deviceId": "23c8de70-5b12-4a9f-88a1-6f3d1c7e20ab",
    "reason": "user_denied_or_number_mismatch"
  }
}`,
    'user.enrolled': `{
  "id": "7f31c4b2-1a6d-4e8b-9d20-4a8e6b1c2f30",
  "event": "user.enrolled",
  "tenantId": "42a1b65e-8c31-4c2f-9a17-5d60e3b82f14",
  "timestamp": "2026-12-13T10:15:30.000Z",
  "data": {
    "userId": "91bd4f63-2c80-45a1-a734-836c90e1fd52",
    "email": "alex@example.com",
    "method": "authenticator"
  }
}`,
    'webhook.test': `{
  "id": "7f31c4b2-1a6d-4e8b-9d20-4a8e6b1c2f30",
  "event": "webhook.test",
  "tenantId": "42a1b65e-8c31-4c2f-9a17-5d60e3b82f14",
  "timestamp": "2026-12-13T10:15:30.000Z",
  "data": {
    "message": "AuthGuard webhook test",
    "timestamp": "2026-12-13T10:15:30.000Z"
  }
}`,
  };
  const eventFields: Record<string, Array<[string, string]>> = {
    'login.approved': [
      ['userId', 'End user ID'],
      ['email', 'End user email'],
      ['deviceId', 'Device that approved the login'],
    ],
    'login.denied': [
      ['userId', 'End user ID'],
      ['email', 'End user email'],
      ['deviceId', 'Device that denied the login'],
      ['reason', 'Denial reason'],
    ],
    'user.enrolled': [
      ['userId', 'Newly enrolled end user ID'],
      ['email', 'End user email'],
      ['method', 'authenticator or authguard_mobile'],
    ],
    'webhook.test': [
      ['message', 'AuthGuard webhook test'],
      ['timestamp', 'Test payload creation time (UTC ISO-8601)'],
    ],
  };

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-white shadow-[0_8px_24px_rgba(31,48,39,0.04)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-4 sm:px-5">
        <div>
          <div className="flex items-center gap-2">
            <span className="rounded-lg bg-wash p-2 text-iris">
              <Webhook size={15} />
            </span>
            <h3 className="text-[12px] font-semibold text-[#293a31]">Webhook contract</h3>
            <span className="rounded-full bg-[#eef5f0] px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-iris">
              v2
            </span>
          </div>
          <p className="mt-2 text-[11px] leading-4 text-muted">
            Exact request format and event data your HTTPS endpoint will receive.
          </p>
        </div>
        <span className="rounded-lg border border-line bg-mist px-2.5 py-1.5 font-mono text-[10px] font-semibold text-muted">
          POST · application/json
        </span>
      </div>

      <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="space-y-4 border-b border-line p-4 sm:p-5 lg:border-b-0 lg:border-r">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
              Choose an event
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {contractEvents.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={selectedEvent === item.id}
                  onClick={() => setSelectedEvent(item.id)}
                  className={`rounded-lg px-2.5 py-2 text-[10px] font-medium transition ${selectedEvent === item.id ? 'bg-[#24392e] text-white shadow-sm' : 'border border-line bg-white text-[#64756b] hover:bg-mist'}`}
                >
                  {item.id}
                </button>
              ))}
            </div>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
              data fields
            </p>
            <dl className="mt-2 divide-y divide-line rounded-xl border border-line">
              {eventFields[selectedEvent].map(([field, description]) => (
                <div
                  key={field}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2"
                >
                  <dt className="min-w-[70px] font-mono text-[10px] font-semibold text-ink">
                    {field}
                  </dt>
                  <dd className="text-[10px] leading-4 text-[#7b8980]">{description}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="rounded-xl bg-mist p-3">
            <p className="text-[10px] font-semibold text-ink">Delivery guarantees</p>
            <p className="mt-1 text-[10px] leading-4 text-muted">
              Retries reuse the same event ID. Deduplicate with{' '}
              <code className="font-mono text-muted">id</code> or{' '}
              <code className="font-mono text-muted">Idempotency-Key</code>. Return any 2xx
              response to acknowledge delivery.
            </p>
          </div>
        </div>

        <div className="min-w-0 space-y-4 p-4 sm:p-5">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                Example request body
              </p>
              <span className="font-mono text-[9px] text-muted">{selectedEvent}</span>
            </div>
            <pre className="mt-2 overflow-x-auto rounded-xl bg-midnight p-4 text-[10px] leading-[1.75] text-[#e1eee5]">
              {eventSamples[selectedEvent]}
            </pre>
            <p className="mt-2 text-[10px] leading-4 text-muted">
              IDs and timestamp above are illustrative. The body envelope is fixed; these event
              fields match the V2 payload.
            </p>
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
              AuthGuard system headers
            </p>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {[
                ['X-AuthGuard-Signature', 'sha256=<64-character-hex-digest>'],
                ['X-AuthGuard-Event', selectedEvent],
                ['X-AuthGuard-Tenant', '<tenantId>'],
                ['X-AuthGuard-Timestamp', '<UTC ISO-8601>'],
                ['X-AuthGuard-Event-Id', '<same as body id>'],
                ['Idempotency-Key', '<same event id>'],
                ['Content-Type', 'application/json'],
                ['User-Agent', 'AuthGuard-Webhook-Dispatcher/2.0'],
              ].map(([name, value]) => (
                <div
                  key={name}
                  className="flex min-w-0 flex-col rounded-lg border border-line bg-mist px-2.5 py-2"
                >
                  <span className="truncate font-mono text-[9px] font-semibold text-[#42564a]">
                    {name}
                  </span>
                  <span className="mt-1 truncate font-mono text-[9px] text-muted">{value}</span>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[10px] leading-4 text-muted">
              Signature is HMAC-SHA256 of the exact raw body, using the endpoint signing secret.
              Verify the raw body before parsing JSON. System headers are reserved; custom headers
              are added separately.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
function JsonConfigField({
  id,
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  hint: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="text-[11px] font-semibold text-muted">
        {label} <span className="font-normal text-muted">(JSON)</span>
      </label>
      <textarea
        id={id}
        className="field mt-1.5 min-h-24 w-full font-mono text-[11px] leading-5"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
      />
      <p className="mt-1 text-[10px] leading-4 text-muted">{hint}</p>
    </div>
  );
}
