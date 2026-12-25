'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ArrowLeft, ArrowRight, Check, Compass, Sparkles, X } from 'lucide-react';
import { apiRequest } from '@/lib/api';

type TourStep = { title: string; body: string; target: string };
type Tour = { key: string; title: string; steps: TourStep[]; version?: number };
type Progress = { status: 'in_progress' | 'dismissed' | 'completed'; currentStep: number };

const tenantTours: Record<string, Tour> = {
  '/dashboard': {
    key: 'tenant.dashboard',
    title: 'Workspace overview',
    steps: [
      {
        title: 'Your workspace at a glance',
        body: 'This overview brings together the tenant activity and the security and usage indicators available to your account.',
        target: 'main h1',
      },
      {
        title: 'Follow workspace activity',
        body: 'Use the summary cards and activity panels to see your users, connected integrations, protected accounts and recent authentication activity.',
        target: 'main section:nth-of-type(2)',
      },
      {
        title: 'Open a workspace area',
        body: 'Use the workspace navigation to manage your team, end users, API keys, webhooks, branding, audit history and signed-in sessions.',
        target: '[data-tour-nav="/dashboard/end-users"]',
      },
    ],
  },
  '/dashboard/team': {
    key: 'tenant.team',
    title: 'Team members',
    steps: [
      {
        title: 'Manage staff access',
        body: 'This page lists the people who can sign in to your tenant workspace. Tenant staff roles are labels; owner actions remain restricted to the owner.',
        target: 'main h1',
      },
      {
        title: 'Add a teammate',
        body: 'Create an account with a temporary password. Share it securely; the teammate will be required to choose a new password at first sign-in.',
        target: 'main button',
      },
      {
        title: 'Review and maintain access',
        body: 'Search the list, update role labels or remove access when someone no longer needs it. Changes are recorded in tenant activity.',
        target: 'main table',
      },
    ],
  },
  '/dashboard/end-users': {
    key: 'tenant.end_users',
    title: 'End-user enrollment',
    steps: [
      {
        title: 'Your application’s users',
        body: 'End users are the people protected by your application. You can add them here or create them through the tenant API using an API key.',
        target: 'main h1',
      },
      {
        title: 'Start enrollment',
        body: 'Create or select a user, then start authenticator enrollment. The user can scan a TOTP QR code or pair an AuthGuard mobile device.',
        target: 'main button',
      },
      {
        title: 'Verify and manage factors',
        body: 'Enrollment becomes active only after verification. Review paired devices, disable accounts or reset a factor when support requires it.',
        target: 'main table',
      },
    ],
  },
  '/dashboard/api-keys': {
    key: 'tenant.api_keys',
    title: 'API keys',
    steps: [
      {
        title: 'Connect your backend',
        body: 'API keys authenticate server-to-server requests for creating end users, enrollment and verification. Keep keys on your server.',
        target: 'main h1',
      },
      {
        title: 'Create an environment-labeled key',
        body: 'Give each key a clear name so it can be rotated independently. Test keys are currently labels only and still access this tenant’s real data.',
        target: 'main button',
      },
      {
        title: 'Copy once and rotate safely',
        body: 'The secret is displayed only at creation. Store it in a secret manager and revoke keys that are lost or no longer used.',
        target: 'main table',
      },
    ],
  },
  '/dashboard/api-reference': {
    key: 'tenant.api_reference',
    title: 'API integration guide',
    steps: [
      {
        title: 'Find the integration endpoints',
        body: 'Browse the supported tenant API and mobile device endpoints, including authentication and request requirements.',
        target: 'main h1',
      },
      {
        title: 'Run a live request',
        body: 'Use your tenant API key to call the real V2 API and inspect its status and response payload. Requests may create real tenant data.',
        target: 'main section',
      },
    ],
  },
  '/dashboard/webhooks': {
    key: 'tenant.webhooks',
    title: 'Webhooks',
    steps: [
      {
        title: 'Send events to your application',
        body: 'Webhooks notify your backend about user enrollment and authentication outcomes so your app can react without polling.',
        target: 'main h1',
      },
      {
        title: 'Configure a secure endpoint',
        body: 'Add an HTTPS endpoint and select the event types it should receive. Protect signing secrets and verify each delivery signature on your server.',
        target: 'main button',
      },
      {
        title: 'Test and inspect deliveries',
        body: 'Send a test event, review delivery attempts and retry failed deliveries after fixing the receiving endpoint.',
        target: 'main section:nth-of-type(2)',
      },
    ],
  },
  '/dashboard/branding': {
    key: 'tenant.branding',
    title: 'Workspace settings',
    steps: [
      {
        title: 'Set the authenticator identity',
        body: 'Choose the issuer label and colors users will see during authenticator enrollment.',
        target: 'main h1',
      },
      {
        title: 'Preview before saving',
        body: 'Keep the issuer recognizable to your users. The branding applies to new enrollment flows for this tenant.',
        target: 'main form',
      },
      {
        title: 'Save workspace settings',
        body: 'Save changes when the preview looks right. You can revisit this page whenever your product branding changes.',
        target: 'main button',
      },
    ],
  },
  '/dashboard/activity': {
    key: 'tenant.activity',
    title: 'Activity & audit logs',
    steps: [
      {
        title: 'Review tenant activity',
        body: 'This audit view records owner and team actions, authentication activity, end-user lifecycle events and Super Admin actions performed while impersonating this tenant.',
        target: 'main h1',
      },
      {
        title: 'Narrow the event list',
        body: 'Use the available search and filters to focus on an actor, event type, date range or outcome.',
        target: 'main form',
      },
      {
        title: 'Inspect an event',
        body: 'Open a row to review its actor, target, time, outcome and safe event details. Secrets and credential values are not shown.',
        target: 'main table',
      },
    ],
  },
  '/dashboard/security': {
    key: 'tenant.security',
    title: 'Security & sessions',
    steps: [
      {
        title: 'Review signed-in sessions',
        body: 'See the devices and sessions currently associated with your account, including the current browser.',
        target: 'main h1',
      },
      {
        title: 'Check session details',
        body: 'Review device labels, recent activity and expiry to spot sessions you do not recognize.',
        target: 'main section',
      },
      {
        title: 'Revoke access when needed',
        body: 'Sign out an individual device or revoke other sessions if a device is lost or access may be exposed.',
        target: 'main button',
      },
    ],
  },
};

const platformTours: Record<string, Tour> = {
  '/admin': {
    key: 'platform.overview',
    title: 'Platform overview',
    steps: [
      {
        title: 'Platform operations',
        body: 'This page summarizes tenant workspaces, protected end users, integrations and recent platform activity.',
        target: 'main h1',
      },
      {
        title: 'Check platform indicators',
        body: 'Use the overview cards to scan the current platform totals and recent tenant activity.',
        target: 'main section:nth-of-type(2)',
      },
      {
        title: 'Choose an operations area',
        body: 'Open tenant management, audit history, service health or your own account security from the platform navigation.',
        target: '[data-tour-admin-nav="/admin/tenants"]',
      },
    ],
  },
  '/admin/tenants': {
    key: 'platform.tenants',
    title: 'Tenant directory',
    steps: [
      {
        title: 'Find a tenant workspace',
        body: 'Search by tenant name, slug or owner email, then review its owner, team size, status and service tier.',
        target: 'main h1',
      },
      {
        title: 'Onboard a tenant',
        body: 'Create a workspace and its first owner. Deliver the initial credentials securely; the owner changes the password at first sign-in.',
        target: 'main button',
      },
      {
        title: 'Manage tenant lifecycle',
        body: 'Update service tier, suspend or reactivate access, reset an owner credential, or open a scoped support session. These actions are audited.',
        target: 'main section:nth-of-type(2)',
      },
    ],
  },
  '/admin/audit-logs': {
    key: 'platform.audit',
    title: 'Platform audit logs',
    steps: [
      {
        title: 'Track platform actions',
        body: 'Review Super Admin operations and tenant activity, including actions taken during impersonation.',
        target: 'main h1',
      },
      {
        title: 'Filter the history',
        body: 'Use the page filters to find events by tenant, actor, event type, time or outcome.',
        target: 'main form',
      },
      {
        title: 'Inspect the audit record',
        body: 'Open an event for its actor, tenant, outcome and safe metadata. Treat this as the platform’s operational history.',
        target: 'main table',
      },
    ],
  },
  '/admin/system-health': {
    key: 'platform.system_health',
    title: 'System health',
    steps: [
      {
        title: 'Check service status',
        body: 'Review the API, database, Redis and background worker components reported by the health endpoint.',
        target: 'main h1',
      },
      {
        title: 'Read component details',
        body: 'Each status shows whether a dependency is available and the latest operational signal returned by the backend.',
        target: 'main section',
      },
      {
        title: 'Use health for triage',
        body: 'This view helps identify which service needs attention. Follow your operational runbook before taking infrastructure action.',
        target: 'main button',
      },
    ],
  },
  '/admin/security': {
    key: 'platform.security',
    title: 'Account security',
    steps: [
      {
        title: 'Protect your Super Admin account',
        body: 'Review active sessions for your platform administrator account and confirm the devices are familiar.',
        target: 'main h1',
      },
      {
        title: 'Inspect session activity',
        body: 'Check device labels, last-seen times and network details when investigating account access.',
        target: 'main section',
      },
      {
        title: 'Revoke unrecognized sessions',
        body: 'End a suspicious session or revoke other sessions after a credential rotation.',
        target: 'main button',
      },
    ],
  },
};

export function PageTours({ scope }: { scope: 'tenant' | 'platform' }) {
  const pathname = usePathname();
  return <RouteTour key={scope + pathname} scope={scope} pathname={pathname} />;
}

function RouteTour({ scope, pathname }: { scope: 'tenant' | 'platform'; pathname: string }) {
  const tour = (scope === 'tenant' ? tenantTours : platformTours)[pathname];
  const tourVersion = tour?.version ?? 1;
  const [progress, setProgress] = useState<Progress | null>(null);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [measurement, setMeasurement] = useState<{ key: string; rect: DOMRect } | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    if (!tour) return;
    void apiRequest<{ progress: Progress | null }>(`tours/${tour.key}?version=${tourVersion}`)
      .then(async ({ progress: saved }) => {
        if (!active) return;
        if (saved?.status === 'completed' || saved?.status === 'dismissed') {
          setProgress(saved);
          setStepIndex(Math.min(saved.currentStep, tour.steps.length - 1));
        } else {
          const index = Math.min(saved?.currentStep ?? 0, tour.steps.length - 1);
          setProgress(saved ?? { status: 'in_progress', currentStep: index });
          setStepIndex(index);
          setOpen(true);
          if (!saved) {
            await apiRequest(`tours/${tour.key}`, {
              method: 'PUT',
              body: JSON.stringify({
                version: tourVersion,
                status: 'in_progress',
                currentStep: index,
              }),
            });
          }
        }
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : 'Could not load this tour.');
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [tour, tourVersion, pathname]);

  const step = tour?.steps[stepIndex];
  const selector = step?.target;
  const targetKey = useMemo(
    () => `${pathname}:${stepIndex}:${selector ?? ''}`,
    [pathname, selector, stepIndex]
  );

  const targetRect = open && selector && measurement?.key === targetKey ? measurement.rect : null;

  useEffect(() => {
    if (!open || !selector) return;
    const findTarget = () => {
      const target = [...document.querySelectorAll(selector)].find((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      return target ?? null;
    };
    const update = () => {
      const target = findTarget();
      if (!target) {
        setMeasurement(null);
        return;
      }
      setMeasurement({ key: targetKey, rect: target.getBoundingClientRect() });
    };
    findTarget()?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    const timer = window.setTimeout(update, 90);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, targetKey, selector]);

  const save = useCallback(
    async (status: Progress['status'], currentStep: number) => {
      if (!tour) return;
      setSaving(true);
      setError('');
      try {
        const data = await apiRequest<{ progress: Progress }>(`tours/${tour.key}`, {
          method: 'PUT',
          body: JSON.stringify({ version: tourVersion, status, currentStep }),
        });
        setProgress(data.progress);
        setStepIndex(currentStep);
        if (status !== 'in_progress') setOpen(false);
        else setOpen(true);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not save tour progress.');
      } finally {
        setSaving(false);
      }
    },
    [tour, tourVersion]
  );

  useEffect(() => {
    if (!open || !tour) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (saving) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        void save('dismissed', stepIndex);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (stepIndex < tour.steps.length - 1) {
          void save('in_progress', stepIndex + 1);
        } else {
          void save('completed', stepIndex);
        }
      } else if (event.key === 'ArrowLeft' && stepIndex > 0) {
        event.preventDefault();
        void save('in_progress', stepIndex - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, tour, saving, stepIndex, save]);

  if (!tour || !ready) return null;
  const completed = progress?.status === 'completed';
  const totalSteps = tour.steps.length;
  const stepLabel = String(stepIndex + 1).padStart(2, '0');
  const totalLabel = String(totalSteps).padStart(2, '0');
  const isLast = stepIndex === totalSteps - 1;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          const index = progress?.status === 'completed' ? 0 : (progress?.currentStep ?? 0);
          setStepIndex(index);
          setOpen(true);
          void save('in_progress', index);
        }}
        className="group relative inline-flex h-9 items-center gap-2 rounded-full border border-line bg-white px-2.5 text-[12px] font-semibold text-ink shadow-[0_1px_2px_rgba(20,25,55,0.04)] transition hover:border-iris/40 hover:bg-wash hover:text-iris sm:px-3.5"
        aria-label={`Open ${tour.title} page tour`}
      >
        <span className="relative flex h-4 w-4 items-center justify-center">
          {!completed && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-iris/35" />
          )}
          <Sparkles
            size={14}
            className="relative text-iris transition-transform duration-200 group-hover:rotate-12"
          />
        </span>
        <span className="hidden sm:inline">{completed ? 'Guide' : 'Tour this page'}</span>
      </button>

      {open && step && (
        <div className="pointer-events-none fixed inset-0 z-[100]">
          {/* Dimmed backdrop when no target element is found */}
          {!targetRect && (
            <div className="pointer-events-none fixed inset-0 bg-[#0d1128]/60 backdrop-blur-[2px] transition-opacity duration-300" />
          )}

          {/* Precision spotlight cutout with corner reticle brackets */}
          {targetRect && (
            <div
              className="pointer-events-none fixed rounded-2xl border border-aqua/45 shadow-[0_0_0_9999px_rgba(13,17,40,0.62),0_0_32px_rgba(112,240,215,0.18)] transition-all duration-300 ease-out"
              style={{
                left: Math.max(6, targetRect.left - 8),
                top: Math.max(6, targetRect.top - 8),
                width: Math.min(window.innerWidth - 12, targetRect.width + 16),
                height: Math.min(window.innerHeight - 12, targetRect.height + 16),
              }}
            >
              {/* 4 corner ticks */}
              <span className="absolute -left-[2px] -top-[2px] h-3.5 w-3.5 rounded-tl-xl border-l-2 border-t-2 border-aqua" />
              <span className="absolute -right-[2px] -top-[2px] h-3.5 w-3.5 rounded-tr-xl border-r-2 border-t-2 border-aqua" />
              <span className="absolute -bottom-[2px] -left-[2px] h-3.5 w-3.5 rounded-bl-xl border-b-2 border-l-2 border-aqua" />
              <span className="absolute -bottom-[2px] -right-[2px] h-3.5 w-3.5 rounded-br-xl border-b-2 border-r-2 border-aqua" />

              {/* Floating step beacon */}
              <span className="absolute -top-3 left-3 inline-flex items-center gap-1 rounded-full border border-aqua/40 bg-midnight px-2 py-0.5 font-mono text-[10px] font-bold tracking-wider text-aqua shadow-lg">
                <span className="h-1.5 w-1.5 rounded-full bg-aqua" />
                {stepLabel}
              </span>
            </div>
          )}

          {/* Midnight Glass Guide Deck */}
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="page-tour-title"
            className="pointer-events-auto fixed bottom-4 right-4 w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-[22px] border border-white/[.14] text-white shadow-[0_28px_80px_rgba(8,10,28,0.58),0_0_0_1px_rgba(112,240,215,0.12)] sm:bottom-7 sm:right-7"
            style={{
              background:
                'radial-gradient(ellipse at 100% 0%, rgba(112,240,215,0.16) 0%, transparent 48%), radial-gradient(ellipse at 0% 100%, rgba(83,69,203,0.34) 0%, transparent 56%), linear-gradient(155deg, #161c3d 0%, #1c214a 60%, #121734 100%)',
            }}
          >
            {/* Segmented clickable progress rail */}
            <div className="flex gap-1.5 px-5 pt-4 sm:px-6" role="tablist" aria-label="Tour steps">
              {tour.steps.map((s, idx) => {
                const done = idx < stepIndex;
                const active = idx === stepIndex;
                return (
                  <button
                    key={s.title}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={`Go to step ${idx + 1}: ${s.title}`}
                    disabled={saving}
                    onClick={() => void save('in_progress', idx)}
                    className="group h-1.5 flex-1 overflow-hidden rounded-full bg-white/[.14] transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aqua"
                  >
                    <span
                      className={`block h-full rounded-full transition-all duration-300 ${
                        active
                          ? 'w-full bg-gradient-to-r from-iris via-[#7f74f2] to-aqua'
                          : done
                            ? 'w-full bg-aqua/75'
                            : 'w-0 group-hover:w-1/3 group-hover:bg-white/30'
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <div className="p-5 sm:p-6">
              {/* Top meta row */}
              <div className="flex items-center justify-between gap-3">
                <div className="inline-flex items-center gap-2 rounded-full border border-aqua/25 bg-aqua/[.08] px-2.5 py-1 text-[10px] font-bold uppercase tracking-[.14em] text-aqua">
                  <Compass size={13} />
                  <span className="truncate">{tour.title}</span>
                  <span className="font-mono text-white/60">
                    {stepLabel}/{totalLabel}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void save('dismissed', stepIndex)}
                  disabled={saving}
                  aria-label="Close tour"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/[.12] bg-white/[.05] text-[#c4cbe5] transition hover:border-white/30 hover:bg-white/[.12] hover:text-white"
                >
                  <X size={14} />
                </button>
              </div>

              {/* Step heading & body */}
              <div className="mt-4">
                <h2
                  id="page-tour-title"
                  className="text-[20px] font-semibold leading-snug tracking-[-.035em] text-white"
                >
                  {step.title}
                </h2>
                <p className="mt-2 text-[13px] leading-[1.6] text-[#d1d8f5]">{step.body}</p>
              </div>

              {/* Footer controls */}
              <div className="mt-5 flex items-center justify-between gap-3 border-t border-white/[.1] pt-4">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void save('dismissed', stepIndex)}
                    disabled={saving}
                    className="text-[11px] font-medium text-[#aeb7dc] transition hover:text-white"
                  >
                    Skip for now
                  </button>
                  <span className="hidden items-center gap-1 font-mono text-[10px] text-white/40 sm:inline-flex">
                    <kbd className="rounded border border-white/15 bg-white/[.06] px-1 py-0.5 text-[9px]">
                      ←
                    </kbd>
                    <kbd className="rounded border border-white/15 bg-white/[.06] px-1 py-0.5 text-[9px]">
                      →
                    </kbd>
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {stepIndex > 0 && (
                    <button
                      type="button"
                      onClick={() => void save('in_progress', stepIndex - 1)}
                      disabled={saving}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-white/[.06] px-3 text-[12px] font-semibold text-white transition hover:bg-white/[.14] disabled:opacity-50"
                    >
                      <ArrowLeft size={13} /> Back
                    </button>
                  )}
                  {!isLast ? (
                    <button
                      type="button"
                      onClick={() => void save('in_progress', stepIndex + 1)}
                      disabled={saving}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-aqua px-3.5 text-[12px] font-bold text-midnight shadow-[0_6px_18px_rgba(112,240,215,0.28)] transition hover:-translate-y-px hover:bg-[#9cf5e4] disabled:opacity-60"
                    >
                      Next <ArrowRight size={14} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void save('completed', stepIndex)}
                      disabled={saving}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-aqua px-3.5 text-[12px] font-bold text-midnight shadow-[0_6px_18px_rgba(112,240,215,0.28)] transition hover:-translate-y-px hover:bg-[#9cf5e4] disabled:opacity-60"
                    >
                      <Check size={14} strokeWidth={2.6} /> Finish
                    </button>
                  )}
                </div>
              </div>

              {error && (
                <p
                  role="alert"
                  className="mt-3 rounded-lg border border-[#ff9b85]/30 bg-[#ff9b85]/10 px-3 py-2 text-[11px] text-[#ffc2b4]"
                >
                  {error}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
