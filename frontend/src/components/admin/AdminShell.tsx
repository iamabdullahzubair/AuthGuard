import { AdminNavigation } from './AdminNavigation';
import { PageTours } from '@/components/onboarding/PageTours';

export function AdminShell({ email, children }: { email: string; children: React.ReactNode }) {
  return (
    <div className="console-shell">
      <AdminNavigation />
      <div className="console-column">
        <header className="console-bar flex h-16 shrink-0 items-center justify-between border-b border-line bg-white/90 px-5 sm:px-8 lg:px-9">
          <div>
            <div className="text-[11px] font-medium text-muted">AuthGuard</div>
            <div className="mt-0.5 text-[12px] font-semibold text-ink">
              Platform operations
            </div>
          </div>
          <div className="flex items-center gap-3">
            <PageTours scope="platform" />
            <div className="hidden text-right sm:block">
              <div className="max-w-[240px] truncate text-[12px] font-semibold text-ink">
                {email}
              </div>
              <div className="mt-0.5 text-[10px] text-muted">Super Admin</div>
            </div>
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#fbf1d6] text-[12px] font-bold text-[#806320]">
              {email.slice(0, 1).toUpperCase()}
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
