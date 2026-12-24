import { redirect } from 'next/navigation';
import { ExitImpersonation } from '@/components/dashboard/ExitImpersonation';
import { Navigation } from '@/components/dashboard/Navigation';
import { PageTours } from '@/components/onboarding/PageTours';
import { getServerProfile } from '@/lib/server-api';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const profile = await getServerProfile();
  if (!profile) redirect('/login');
  if (profile.member.mustChangePassword) redirect('/change-password');
  if (profile.member.isSuperAdmin && !profile.tenant) redirect('/admin');

  const workspace = profile.tenant?.name || 'Platform workspace';
  const role = profile.member.isSuperAdmin ? 'Super Admin · impersonating' : profile.member.role;

  return (
    <div className="console-shell">
      <Navigation
        workspace={workspace}
        owner={!profile.member.isSuperAdmin && profile.member.role === 'owner'}
      />
      <div className="console-column">
        {profile.member.isSuperAdmin && profile.tenant && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f0dca8] bg-[#fff8e7] px-5 py-2.5 pl-[68px] text-[12px] text-[#775719] lg:px-8">
            <span>
              <strong>Impersonation active.</strong> You are viewing {profile.tenant.name} as a
              platform administrator.
            </span>
            <ExitImpersonation />
          </div>
        )}
        <header className="console-bar flex h-16 shrink-0 items-center justify-between border-b border-line bg-white/90 px-5 pl-[68px] sm:px-8 sm:pl-[68px] lg:px-9">
          <div>
            <div className="text-[11px] font-medium text-muted">{workspace}</div>
            <div className="mt-0.5 text-[12px] font-semibold text-ink">Workspace console</div>
          </div>
          <div className="flex items-center gap-3">
            {!profile.member.isSuperAdmin && <PageTours scope="tenant" />}
            <div className="hidden text-right sm:block">
              <div className="max-w-[220px] truncate text-[12px] font-semibold text-ink">
                {profile.member.email}
              </div>
              <div className="mt-0.5 text-[10px] capitalize text-muted">{role}</div>
            </div>
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-wash text-[12px] font-bold text-iris">
              {profile.member.email.slice(0, 1).toUpperCase()}
            </div>
          </div>
        </header>
        <main className="console-scroll" aria-label="Page content" tabIndex={0}>
          <div className="mx-auto w-full max-w-[1440px] px-5 py-7 sm:px-8 sm:py-9 lg:px-10">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
