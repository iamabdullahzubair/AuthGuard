'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { ArrowLeft, ArrowRight, CircleHelp, Compass, X } from 'lucide-react';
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
    title: 'Workspace branding',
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
  const tour = (scope === 'tenant' ? tenantTours : platformTours)[pathname];
  const tourVersion = tour?.version ?? 1;
  const [progress, setProgress] = useState<Progress | null>(null);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<DOMRect | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setReady(false);
    setOpen(false);
    setProgress(null);
    setError('');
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

  useEffect(() => {
    if (!open || !selector) {
      setTargetRect(null);
      return;
    }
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
        setTargetRect(null);
        return;
      }
      setTargetRect(target.getBoundingClientRect());
    };
    findTarget()?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    const timer = window.setTimeout(update, 80);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, targetKey, selector]);

  async function save(status: Progress['status'], currentStep: number) {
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
  }

  if (!tour || !ready) return null;
  const completed = progress?.status === 'completed';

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
        className="fixed bottom-5 right-5 z-[80] inline-flex h-10 items-center gap-2 rounded-full border border-[#d9e6dc] bg-white px-4 text-[11px] font-semibold text-[#315542] shadow-lg transition hover:border-[#b8d2bf] hover:bg-[#f5faf6]"
        aria-label={`Open ${tour.title} page tour`}
      >
        <CircleHelp size={15} /> {completed ? 'Page tour' : 'Tour this page'}
      </button>
      {open && step && (
        <div className="pointer-events-none fixed inset-0 z-[100] bg-[#10231b]/45">
          {targetRect && (
            <div
              className="pointer-events-none fixed rounded-xl border-2 border-[#9ce3b2] shadow-[0_0_0_9999px_rgba(12,27,22,0.28)] transition-all"
              style={{
                left: Math.max(4, targetRect.left - 5),
                top: Math.max(4, targetRect.top - 5),
                width: Math.min(window.innerWidth - 8, targetRect.width + 10),
                height: Math.min(window.innerHeight - 8, targetRect.height + 10),
              }}
            />
          )}
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="page-tour-title"
            className="pointer-events-auto fixed bottom-5 right-5 w-[min(430px,calc(100vw-32px))] rounded-2xl border border-[#e3ebe5] bg-white p-5 shadow-2xl sm:bottom-8 sm:right-8 sm:p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2 text-[9px] font-bold uppercase tracking-[.13em] text-[#438267]">
                <Compass size={14} /> {tour.title} · {stepIndex + 1}/{tour.steps.length}
              </div>
              <button
                type="button"
                onClick={() => void save('dismissed', stepIndex)}
                disabled={saving}
                aria-label="Close tour"
                className="rounded-lg p-1.5 text-[#87948b] hover:bg-[#f1f5f2]"
              >
                <X size={16} />
              </button>
            </div>
            <h2
              id="page-tour-title"
              className="mt-4 text-[19px] font-semibold tracking-[-.035em] text-[#1d3027]"
            >
              {step.title}
            </h2>
            <p className="mt-2 text-[11px] leading-5 text-[#728078]">{step.body}</p>
            <div className="mt-5 flex items-center justify-between border-t border-[#edf1ee] pt-4">
              <button
                type="button"
                onClick={() => void save('dismissed', stepIndex)}
                disabled={saving}
                className="text-[10px] font-semibold text-[#849088] hover:text-[#34443b]"
              >
                Show me later
              </button>
              <div className="flex gap-2">
                {stepIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => void save('in_progress', stepIndex - 1)}
                    disabled={saving}
                    className="btn-secondary h-9 px-3 text-[10px]"
                  >
                    <ArrowLeft size={13} /> Back
                  </button>
                )}
                {stepIndex < tour.steps.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => void save('in_progress', stepIndex + 1)}
                    disabled={saving}
                    className="btn-primary h-9 px-3 text-[10px]"
                  >
                    Next <ArrowRight size={13} />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void save('completed', stepIndex)}
                    disabled={saving}
                    className="btn-primary h-9 px-3 text-[10px]"
                  >
                    Finish tour
                  </button>
                )}
              </div>
            </div>
            {error && (
              <p role="alert" className="mt-3 text-[10px] text-[#a34d3b]">
                {error}
              </p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
