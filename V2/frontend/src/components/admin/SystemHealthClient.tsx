'use client';

import { useEffect, useState } from 'react';
import { Activity, CircleAlert, Database, RotateCw, ServerCog, Wifi } from 'lucide-react';
import { ClientDateTime } from '@/components/ClientDateTime';
import { apiRequest } from '@/lib/api';

type HealthComponent = { status: string; detail: string | null; lastSeenAt: string | null };
export type SystemHealth = {
  status: 'healthy' | 'degraded' | 'unhealthy';
  checkedAt: string;
  components: {
    api: HealthComponent;
    postgres: HealthComponent;
    redis: HealthComponent;
    webhookRelay: HealthComponent;
    webhookWorker: HealthComponent;
  };
  runtime: { nodeVersion: string; uptimeSeconds: number; memoryUsageMb: number };
};

const labels = [
  { key: 'api', label: 'V2 API', icon: Activity },
  { key: 'postgres', label: 'PostgreSQL', icon: Database },
  { key: 'redis', label: 'Redis', icon: Wifi },
  { key: 'webhookRelay', label: 'Webhook outbox relay', icon: RotateCw },
  { key: 'webhookWorker', label: 'Webhook delivery worker', icon: ServerCog },
] as const;

export function SystemHealthClient({
  initialHealth,
  initialError,
}: {
  initialHealth: SystemHealth | null;
  initialError: string;
}) {
  const [health, setHealth] = useState(initialHealth);
  const [error, setError] = useState(initialError);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      setHealth(await apiRequest<SystemHealth>('super-admin/system-health'));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Health check failed.');
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const tone = (status?: string) =>
    status === 'healthy'
      ? 'bg-[#e8f5ed] text-[#327656]'
      : status === 'degraded'
        ? 'bg-[#fbf4e3] text-[#9b7935]'
        : 'bg-[#fff0ed] text-[#a64c3e]';

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[.14em] text-[#438267]">
            <ServerCog size={14} /> Observability
          </div>
          <h1 className="text-[27px] font-semibold tracking-[-.05em] text-[#1d3027]">
            System health
          </h1>
          <p className="mt-1.5 text-[12px] text-[#849088]">
            API dependencies and background webhook processes. Refreshes every 15 seconds.
          </p>
        </div>
        <button
          onClick={() => void refresh()}
          disabled={refreshing}
          className="btn-secondary h-9 px-3 text-[10px]"
        >
          <RotateCw size={13} className={refreshing ? 'animate-spin' : ''} /> Refresh
        </button>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-[#f0d2cb] bg-[#fff6f3] px-4 py-3 text-[10px] text-[#9b4b3c]"
        >
          <CircleAlert size={14} /> {error}
        </div>
      )}

      {health ? (
        <>
          <section className="card flex flex-wrap items-center justify-between gap-3 p-5">
            <div>
              <div className="text-[11px] font-semibold text-[#34443b]">Overall status</div>
              <div className="mt-1 text-[10px] text-[#89958d]">
                Checked <ClientDateTime value={health.checkedAt} />
              </div>
            </div>
            <span className={`status-pill px-3 py-1.5 text-[9px] uppercase ${tone(health.status)}`}>
              {health.status}
            </span>
          </section>

          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {labels.map((item) => {
              const state = health.components[item.key];
              const Icon = item.icon;
              return (
                <article key={item.key} className="card p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span className="rounded-lg bg-[#f0f5f1] p-2 text-[#527461]">
                        <Icon size={14} />
                      </span>
                      <h2 className="text-[10px] font-semibold text-[#3c4d43]">{item.label}</h2>
                    </div>
                    <span
                      className={`status-pill px-2 py-1 text-[8px] uppercase ${tone(state.status)}`}
                    >
                      {state.status}
                    </span>
                  </div>
                  <p className="mt-3 text-[9px] text-[#86938a]">
                    {state.detail || 'No detail available'}
                  </p>
                  {state.lastSeenAt && (
                    <p className="mt-1 text-[9px] text-[#9aa59e]">
                      Last heartbeat <ClientDateTime value={state.lastSeenAt} />
                    </p>
                  )}
                </article>
              );
            })}
          </section>

          <section className="card p-5">
            <h2 className="text-[11px] font-semibold text-[#34443b]">API runtime</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <Runtime label="Node.js" value={health.runtime.nodeVersion} />
              <Runtime
                label="Uptime"
                value={`${Math.floor(health.runtime.uptimeSeconds / 60)} minutes`}
              />
              <Runtime label="Resident memory" value={`${health.runtime.memoryUsageMb} MB`} />
            </div>
          </section>
        </>
      ) : !error ? (
        <div className="card p-8 text-center text-[11px] text-[#89958d]">
          Loading service health…
        </div>
      ) : null}
    </div>
  );
}

function Runtime({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[#edf1ee] bg-[#fbfcfb] px-3 py-2.5">
      <div className="text-[8px] font-bold uppercase tracking-wide text-[#9aa69f]">{label}</div>
      <div className="mt-1 text-[10px] font-semibold text-[#405247]">{value}</div>
    </div>
  );
}
