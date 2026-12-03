import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Lock, Tags, Wallet } from 'lucide-react';
import { Link } from 'react-router';
import { AccountsCard } from '@/components/AccountsCard';
import { CategoryDot } from '@/components/CategorySelect';
import { SyncCard } from '@/components/SyncCard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BudgetBar } from '@/components/ui/progress';
import { api } from '@/lib/api';
import { dayLabel, formatCents, formatSignedCents, monthLabel, thisMonth } from '@/lib/format';
import { keys, useCategories } from '@/lib/queries';
import { clearOfflineCache } from '@/lib/pwa';
import { cn } from '@/lib/utils';
import { BudgetRow } from '@/pages/BudgetsPage';

export function HomePage() {
  const month = thisMonth();
  const { tree } = useCategories();
  const dash = useQuery({
    queryKey: [...keys.dashboard, month],
    queryFn: () => api.dashboard(month),
  });
  const d = dash.data;
  const budgets = d?.budgets;
  const totalProgress =
    budgets && budgets.totalAvailableCents > 0
      ? budgets.totalSpentCents / budgets.totalAvailableCents
      : 0;
  // The budgets most worth a glance: furthest through their money.
  const topBudgets =
    budgets?.budgets
      .slice()
      .sort((a, b) => b.progress - a.progress)
      .slice(0, 3) ?? [];

  return (
    <div className="flex flex-col gap-5">
      <header className="flex items-center gap-3">
        <div className="bg-primary text-primary-foreground grid size-10 place-items-center rounded-xl">
          <Wallet className="size-5" aria-hidden />
        </div>
        <div className="flex-1">
          <h1 className="text-lg leading-tight font-semibold">Finance Tracker</h1>
          <p className="text-muted-foreground text-sm">{monthLabel(month)}</p>
        </div>
        <LockButton />
      </header>

      {dash.isError && (
        <p role="alert" className="text-destructive text-sm">
          Couldn’t load the dashboard: {dash.error.message}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>This month</CardTitle>
          <CardDescription>Excludes transfers between your accounts</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Stat label="Spent" value={d ? formatCents(d.spendingCents) : '—'} />
            <Stat
              label="Income"
              value={d ? formatCents(d.incomeCents) : '—'}
              tone={d && d.incomeCents > 0 ? 'positive' : undefined}
            />
          </div>

          {budgets && budgets.budgets.length > 0 ? (
            <div className="grid gap-3">
              <div>
                <div className="mb-1.5 flex items-baseline justify-between text-sm">
                  <span>
                    Budgets: {formatCents(budgets.totalSpentCents)}{' '}
                    <span className="text-muted-foreground">
                      of {formatCents(budgets.totalAvailableCents)}
                    </span>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {Math.round(budgets.elapsed * 100)}% of month
                  </span>
                </div>
                <BudgetBar
                  value={totalProgress}
                  marker={budgets.elapsed}
                  label="All budgets used"
                />
              </div>
              <div className="divide-y">
                {topBudgets.map((b) => (
                  <BudgetRow key={b.id} budget={b} tree={tree} marker={budgets.elapsed} compact />
                ))}
              </div>
              <Link
                to="/budgets"
                className="text-primary inline-flex items-center gap-1 text-sm font-medium"
              >
                All budgets <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
          ) : (
            d && (
              <Link
                to="/budgets"
                className="text-muted-foreground hover:text-foreground rounded-lg border border-dashed px-3 py-2.5 text-sm"
              >
                No budgets yet. <span className="text-primary font-medium">Set one up →</span>
              </Link>
            )
          )}

          {d && d.uncategorisedCount > 0 && (
            <Link
              to={`/transactions?categoryId=none&from=${month}-01&to=${month}-31`}
              className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <Tags className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">
                {d.uncategorisedCount} transaction{d.uncategorisedCount === 1 ? '' : 's'} this month
                need a category
              </span>
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Recent</CardTitle>
          <Link to="/transactions" className="text-primary text-sm font-medium">
            See all
          </Link>
        </CardHeader>
        <CardContent>
          {d && d.recent.length === 0 && (
            <p className="text-muted-foreground text-sm">No transactions yet. Run a sync below.</p>
          )}
          <ul className="divide-y">
            {d?.recent.map((t) => {
              const c = t.categoryId !== null ? tree.byId.get(t.categoryId) : undefined;
              return (
                <li key={t.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm">{t.merchant ?? t.description}</p>
                    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                      <CategoryDot colour={c?.colour} />
                      {c?.name ?? 'Uncategorised'}
                      {t.isPending && (
                        <span className="text-amber-600 dark:text-amber-400">· pending</span>
                      )}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'shrink-0 text-sm tabular-nums',
                      t.amountCents > 0 && 'text-emerald-600 dark:text-emerald-400',
                    )}
                  >
                    {formatSignedCents(t.amountCents)}
                  </span>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      <ComingUp />
      <AccountsCard />
      <SyncCard />
      <ServerFooter />
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'positive' }) {
  return (
    <div className="bg-muted/60 rounded-lg px-3 py-2.5">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p
        className={cn(
          'text-lg font-semibold tabular-nums',
          tone === 'positive' && 'text-emerald-600 dark:text-emerald-400',
        )}
      >
        {value}
      </p>
    </div>
  );
}

function LockButton() {
  const qc = useQueryClient();
  const logout = useMutation({
    mutationFn: async () => {
      await api.logout();
      await clearOfflineCache();
    },
    onSettled: async () => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.auth[0] });
      await qc.invalidateQueries({ queryKey: keys.auth });
    },
  });
  return (
    <Button variant="ghost" size="sm" onClick={() => logout.mutate()} disabled={logout.isPending}>
      <Lock aria-hidden />
      Lock
    </Button>
  );
}

function ServerFooter() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const h = health.data;
  return (
    <footer className="text-muted-foreground pb-2 text-center text-xs">
      {health.isError ? (
        <span role="alert" className="text-destructive">
          Can’t reach the server. Is it running?
        </span>
      ) : h ? (
        <>
          Server {h.status} · database {h.database} · Akahu{' '}
          {h.akahuConfigured ? 'configured' : 'not set'} · v{h.version}
        </>
      ) : (
        'Checking server…'
      )}
    </footer>
  );
}

function ComingUp() {
  const upcoming = useQuery({
    queryKey: [...keys.recurring, 'upcoming', 14],
    queryFn: () => api.upcoming(14),
  });
  const items = upcoming.data ?? [];
  const bills = -items.filter((i) => i.amountCents < 0).reduce((s, i) => s + i.amountCents, 0);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div className="grid gap-1">
          <CardTitle>Coming up</CardTitle>
          <CardDescription>
            Next 14 days{bills > 0 ? ` · ${formatCents(bills)} of bills` : ''}
          </CardDescription>
        </div>
        <Link to="/recurring" className="text-primary text-sm font-medium">
          {items.length > 0 ? 'Manage' : 'Add bills'}
        </Link>
      </CardHeader>
      <CardContent>
        {upcoming.isSuccess && items.length === 0 && (
          <p className="text-muted-foreground text-sm">
            Nothing scheduled. Add rent, power, subscriptions and pay under Plan → Recurring.
          </p>
        )}
        <ul className="divide-y">
          {items.slice(0, 5).map((i) => (
            <li
              key={`${i.recurringId}-${i.date}`}
              className="flex items-center justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm">{i.name}</p>
                <p className="text-muted-foreground text-xs">{dayLabel(i.date)}</p>
              </div>
              <span
                className={cn(
                  'shrink-0 text-sm tabular-nums',
                  i.amountCents > 0 && 'text-emerald-600 dark:text-emerald-400',
                )}
              >
                {formatSignedCents(i.amountCents)}
              </span>
            </li>
          ))}
        </ul>
        {items.length > 5 && (
          <p className="text-muted-foreground pt-1 text-xs">…and {items.length - 5} more</p>
        )}
      </CardContent>
    </Card>
  );
}
