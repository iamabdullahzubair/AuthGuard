'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Building2,
  CircleGauge,
  LockKeyhole,
  ServerCog,
  ShieldCheck,
} from 'lucide-react';
import { AccountActions } from '@/components/dashboard/AccountActions';

const available = [
  { href: '/admin', label: 'Platform overview', icon: CircleGauge, exact: true },
  { href: '/admin/tenants', label: 'Tenant directory', icon: Building2 },
  { href: '/admin/audit-logs', label: 'Activity & audit logs', icon: Activity },
  { href: '/admin/system-health', label: 'System health', icon: ServerCog },
  { href: '/admin/security', label: 'Account security', icon: LockKeyhole },
];

export function AdminNavigation() {
  const pathname = usePathname();

  return (
    <>
      <nav
        aria-label="Platform console navigation"
        className="flex items-center gap-1 overflow-x-auto border-b border-line bg-white px-3 py-2 lg:hidden"
      >
        {available.map((item) => {
          const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <Link
              aria-current={active ? 'page' : undefined}
              key={item.href}
              href={item.href}
              data-tour-admin-nav={item.href}
              className={`inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-[11px] font-semibold ${active ? 'bg-wash text-iris' : 'text-muted hover:bg-mist'}`}
            >
              <Icon size={13} />
              {item.label}
            </Link>
          );
        })}
        <AccountActions className="ml-auto h-8 shrink-0 px-2.5 text-[10px]" />
      </nav>
      <aside className="sticky top-0 hidden h-screen w-[258px] shrink-0 flex-col bg-midnight px-4 pb-4 pt-5 text-white lg:flex">
        <Link href="/admin" className="flex h-12 items-center gap-3 px-1">
          <span className="flex h-9 w-9 items-center justify-center rounded-[13px] bg-[#f7df9c] text-[#5d4718]">
            <ShieldCheck size={20} />
          </span>
          <span>
            <span className="block text-[15px] font-bold tracking-[-.04em]">AuthGuard</span>
            <span className="mt-0.5 block text-[10px] font-bold uppercase tracking-[.16em] text-[#c8b77e]">
              Platform console
            </span>
          </span>
        </Link>

        <div className="mt-9 rounded-xl border border-white/[.08] bg-white/[.04] p-3">
          <div className="text-[10px] font-bold uppercase tracking-[.14em] text-[#839e90]">
            Current scope
          </div>
          <div className="mt-2 flex items-center gap-2 text-[12px] font-semibold text-[#ecf4ee]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#f2d37c]" />
            Global administration
          </div>
        </div>

        <div className="mb-2 mt-8 px-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#a4aecf]">
          Administration
        </div>
        <nav aria-label="Platform console navigation" className="space-y-1">
          {available.map((item) => {
            const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                aria-current={active ? 'page' : undefined}
                key={item.href}
                href={item.href}
                data-tour-admin-nav={item.href}
                className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[12px] font-medium transition ${active ? 'bg-[#393777] text-white shadow-sm' : 'text-[#c4cbe5] hover:bg-white/[.06] hover:text-white'}`}
              >
                <Icon
                  size={15}
                  className={
                    active ? 'text-[#f0d78e]' : 'text-[#98a5ce] group-hover:text-white'
                  }
                />
                {item.label}
                {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#f0d78e]" />}
              </Link>
            );
          })}
        </nav>

        <AccountActions className="mt-auto h-10 w-full justify-start border-transparent bg-transparent px-3 text-[#c4cbe5] hover:border-transparent hover:bg-white/[.06] hover:text-white" />
        <div className="px-2 pt-4 text-[10px] text-[#a4aecf]">AuthGuard · Platform operations</div>
      </aside>
    </>
  );
}
