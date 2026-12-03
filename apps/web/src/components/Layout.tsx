import { useEffect, useState } from 'react';
import { CloudOff, Home, ListFilter, PiggyBank, Receipt, Tags } from 'lucide-react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { cn } from '@/lib/utils';

const tabs = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/transactions', label: 'Transactions', icon: Receipt, end: false },
  // "Plan" covers budgets, the what-if planner and recurring bills.
  { to: '/budgets', label: 'Plan', icon: PiggyBank, end: false, also: ['/recurring'] },
  { to: '/categories', label: 'Categories', icon: Tags, end: false },
  { to: '/rules', label: 'Rules', icon: ListFilter, end: false },
];

function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function Layout() {
  const online = useOnline();
  const { pathname } = useLocation();
  return (
    <div className="min-h-dvh">
      {!online && (
        <div
          role="status"
          className="sticky top-0 z-50 flex items-center justify-center gap-2 bg-amber-100 px-4 py-1.5 pt-[max(0.375rem,env(safe-area-inset-top))] text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          <CloudOff className="size-3.5" aria-hidden />
          Offline. Showing saved data; changes won’t save until you reconnect.
        </div>
      )}
      <main className="mx-auto w-full max-w-2xl px-4 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[calc(5.5rem+env(safe-area-inset-bottom))]">
        <Outlet />
      </main>
      <nav
        aria-label="Main"
        className="bg-background/95 supports-[backdrop-filter]:bg-background/80 fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom)] backdrop-blur"
      >
        <ul className="mx-auto grid max-w-2xl grid-cols-5">
          {tabs.map(({ to, label, icon: Icon, end, also }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={end}
                aria-current={also?.some((p) => pathname.startsWith(p)) ? 'page' : undefined}
                className={({ isActive }) =>
                  cn(
                    'flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium transition-colors',
                    isActive || also?.some((p) => pathname.startsWith(p))
                      ? 'text-primary'
                      : 'text-muted-foreground hover:text-foreground',
                  )
                }
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-4 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-muted-foreground mt-0.5 text-sm">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}
