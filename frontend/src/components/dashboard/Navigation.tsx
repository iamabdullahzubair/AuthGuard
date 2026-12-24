'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  KeyRound,
  LayoutDashboard,
  Menu,
  ShieldCheck,
  UsersRound,
  UserRoundSearch,
  Code2,
  Paintbrush,
  Webhook,
  X,
} from 'lucide-react';
import { AccountActions } from './AccountActions';

const items = [
  { href: '/dashboard', label: 'Overview', icon: LayoutDashboard, exact: true },
  { href: '/dashboard/team', label: 'Team members', icon: UsersRound },
  { href: '/dashboard/end-users', label: 'End users', icon: UserRoundSearch },
  { href: '/dashboard/api-keys', label: 'API keys', icon: Code2 },
  { href: '/dashboard/api-reference', label: 'API reference', icon: BookOpen },
  { href: '/dashboard/webhooks', label: 'Webhooks', icon: Webhook },
  { href: '/dashboard/branding', label: 'Workspace settings', icon: Paintbrush },
  {
    href: '/dashboard/activity',
    label: 'Activity & audit logs',
    icon: Activity,
  },
  { href: '/dashboard/security', label: 'Security & sessions', icon: KeyRound },
];

export function Navigation({ workspace, owner }: { workspace: string; owner: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [open]);
  const visibleItems = owner
    ? items
    : items.filter(
        (item) =>
          ![
            '/dashboard/team',
            '/dashboard/activity',
            '/dashboard/end-users',
            '/dashboard/api-keys',
            '/dashboard/api-reference',
            '/dashboard/webhooks',
            '/dashboard/branding',
          ].includes(item.href)
      );

  const links = visibleItems.map((item) => {
    const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
    const Icon = item.icon;
    return (
      <Link
        aria-current={active ? 'page' : undefined}
        key={item.href}
        href={item.href}
        data-tour-nav={item.href}
        onClick={() => setOpen(false)}
        className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[12px] font-medium transition ${active ? 'bg-[#393777] text-white shadow-sm' : 'text-[#c4cbe5] hover:bg-white/[.06] hover:text-white'}`}
      >
        <Icon
          size={16}
          className={active ? 'text-aqua' : 'text-[#89a899] group-hover:text-[#c8f0d5]'}
        />
        {item.label}
        {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-aqua" />}
      </Link>
    );
  });

  return (
    <>
      <button
        className="fixed left-4 top-3 z-40 flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-white text-ink shadow-sm lg:hidden"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-label="Open navigation"
      >
        <Menu size={19} />
      </button>
      {open && (
        <button
          className="fixed inset-0 z-40 bg-[#0c1b16]/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setOpen(false)}
          aria-label="Close navigation backdrop"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[258px] flex-col bg-midnight px-4 pb-4 pt-5 text-white transition-transform duration-200 lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:translate-x-0 ${open ? 'translate-x-0' : 'invisible -translate-x-full lg:visible'}`}
      >
        <div className="flex h-12 items-center justify-between px-1">
          <Link href="/dashboard" className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-[13px] bg-aqua text-midnight">
              <ShieldCheck size={20} />
            </span>
            <span>
              <span className="block text-[15px] font-bold tracking-[-.04em]">AuthGuard</span>
              <span className="mt-0.5 block text-[10px] font-bold uppercase tracking-[.16em] text-aqua">
                Control room
              </span>
            </span>
          </Link>
          <button
            className="rounded-lg p-1.5 text-[#a7c0b3] hover:bg-white/10 lg:hidden"
            onClick={() => setOpen(false)}
            aria-label="Close navigation"
          >
            <X size={17} />
          </button>
        </div>

        <div className="mt-9 px-2">
          <div className="mb-2 text-[10px] font-bold uppercase tracking-[.16em] text-[#a4aecf]">
            Workspace
          </div>
          <div className="flex items-center gap-3 rounded-xl border border-white/[.08] bg-white/[.04] p-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-wash text-[12px] font-bold text-iris">
              {workspace.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-[12px] font-semibold text-[#f1f7f2]">{workspace}</div>
              <div className="mt-0.5 text-[10px] text-[#abb5d8]">Tenant workspace</div>
            </div>
          </div>
        </div>

        <nav aria-label="Main navigation" className="mt-5 space-y-1">
          {links}
        </nav>

        <AccountActions className="mt-auto h-10 w-full justify-start border-transparent bg-transparent px-3 text-[#c4cbe5] hover:border-transparent hover:bg-white/[.06] hover:text-white" />
        <div className="px-2 pt-4 text-[10px] text-[#a4aecf]">AuthGuard · Secure access</div>
      </aside>
    </>
  );
}
