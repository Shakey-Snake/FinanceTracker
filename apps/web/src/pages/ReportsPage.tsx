import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { BalanceChart, TrendChart } from '@/components/charts';
import { CategoryDot } from '@/components/CategorySelect';
import { PageHeader } from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { formatCents, monthLabel, shiftMonth, shortDate, thisMonth } from '@/lib/format';
import { keys, useCategories, type CategoryTree } from '@/lib/queries';
import { cn } from '@/lib/utils';

function shortMonth(month: string) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-NZ', {
    month: 'short',
    timeZone: 'UTC',
  });
}

/** "Nov", or "1–3 Nov" when only part of last month is compared. */
function compareLabel(month: string, throughDay: number | null, long = false) {
  const name = long ? monthLabel(month, true) : shortMonth(month);
  if (throughDay === null) return name;
  return `${throughDay === 1 ? '1' : `1–${throughDay}`} ${name}`;
}

function categoryName(tree: CategoryTree, id: number | null) {
  return id === null ? 'Uncategorised' : (tree.byId.get(id)?.name ?? 'Unknown');
}

export function ReportsPage() {
  const [params, setParams] = useSearchParams();
  const current = thisMonth();
  const month = params.get('month') ?? current;
  const setMonth = (m: string) => setParams(m === current ? {} : { month: m }, { replace: true });
  const { tree } = useCategories();
  const data = useQuery({
    queryKey: [...keys.reports, month],
    queryFn: () => api.reports(month, 6),
    placeholderData: (prev) => prev,
  });
  const r = data.data;
  const delta = r ? r.totals.spentCents - r.totals.lastMonthSpentCents : 0;
  const maxCat = Math.max(1, ...(r?.byCategory.map((c) => c.spentCents) ?? []));
  const maxMerchant = Math.max(1, ...(r?.merchants.map((m) => m.spentCents) ?? []));

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Where your money went. Transfers between your accounts are left out."
      />

      <div className="mb-4 flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Previous month"
          onClick={() => setMonth(shiftMonth(month, -1))}
        >
          <ChevronLeft />
        </Button>
        <div className="text-center">
          <p className="font-medium" aria-live="polite">
            {monthLabel(month)}
          </p>
          {month !== current && (
            <button
              type="button"
              className="text-primary text-xs"
              onClick={() => setMonth(current)}
            >
              Back to this month
            </button>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Next month"
          disabled={month >= current}
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          <ChevronRight />
        </Button>
      </div>

      {data.isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}
      {data.isError && <p className="text-destructive text-sm">{data.error.message}</p>}

      {r && (
        <div className={cn('grid gap-4', data.isFetching && 'opacity-70 transition-opacity')}>
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-card rounded-xl border px-3 py-2.5">
              <p className="text-muted-foreground text-xs">Spent</p>
              <p className="text-lg font-semibold">{formatCents(r.totals.spentCents)}</p>
              {r.totals.lastMonthSpentCents > 0 && (
                <p
                  className={cn(
                    'flex items-center gap-0.5 text-xs',
                    delta > 0 ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400',
                  )}
                >
                  {delta > 0 ? (
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  ) : (
                    <ArrowDownRight className="size-3.5" aria-hidden />
                  )}
                  {formatCents(Math.abs(delta))} {delta > 0 ? 'more' : 'less'} than{' '}
                  {compareLabel(shiftMonth(month, -1), r.totals.compareThroughDay)}
                </p>
              )}
            </div>
            <div className="bg-card rounded-xl border px-3 py-2.5">
              <p className="text-muted-foreground text-xs">Income</p>
              <p className="text-lg font-semibold">{formatCents(r.totals.incomeCents)}</p>
              <p className="text-muted-foreground text-xs">
                Net {formatCents(r.totals.incomeCents - (r.trend.at(-1)?.spendingCents ?? 0))}
              </p>
            </div>
          </div>

          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle>Spending by category</CardTitle>
              <CardDescription>
                Sub-categories roll up into their parent. Tap one to see its transactions.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-4">
              {r.byCategory.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  No spending in {monthLabel(month, true)}.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {r.byCategory.map((c) => (
                    <li key={c.categoryId ?? 'none'}>
                      <Link
                        to={`/transactions?categoryId=${c.categoryId ?? 'none'}&from=${month}-01&to=${month}-31`}
                        className="hover:bg-accent/60 -mx-1 block rounded-md px-1 py-0.5"
                      >
                        <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                          <span className="flex min-w-0 items-center gap-2">
                            <CategoryDot
                              colour={
                                c.categoryId !== null
                                  ? tree.byId.get(c.categoryId)?.colour
                                  : undefined
                              }
                            />
                            <span className="truncate">{categoryName(tree, c.categoryId)}</span>
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {formatCents(c.spentCents)}{' '}
                            <span className="text-muted-foreground text-xs">
                              {Math.round(c.share * 100)}%
                            </span>
                          </span>
                        </div>
                        {/* One series, so one colour for every bar; the dot carries the category. */}
                        <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden>
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${(c.spentCents / maxCat) * 100}%`,
                              background: 'var(--series-1)',
                            }}
                          />
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {r.compare.length > 0 && (
            <Card className="gap-3 py-4">
              <CardHeader className="px-4">
                <CardTitle>
                  Compared with{' '}
                  {compareLabel(shiftMonth(month, -1), r.totals.compareThroughDay, true)}
                </CardTitle>
                <CardDescription>
                  {r.totals.compareThroughDay !== null &&
                    'The same days of last month, so a part month is compared fairly. '}
                  Biggest changes first.
                </CardDescription>
              </CardHeader>
              <CardContent className="px-4">
                <table className="w-full text-sm">
                  <thead className="text-muted-foreground text-left text-xs">
                    <tr>
                      <th className="pb-1 font-medium">Category</th>
                      <th className="pb-1 text-right font-medium">{shortMonth(month)}</th>
                      <th className="pb-1 text-right font-medium">
                        {shortMonth(shiftMonth(month, -1))}
                      </th>
                      <th className="pb-1 text-right font-medium">Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {r.compare.slice(0, 8).map((c) => (
                      <tr key={c.categoryId ?? 'none'}>
                        <td className="py-1.5 pr-2">{categoryName(tree, c.categoryId)}</td>
                        <td className="py-1.5 text-right tabular-nums">
                          {formatCents(c.thisMonthCents)}
                        </td>
                        <td className="text-muted-foreground py-1.5 text-right tabular-nums">
                          {formatCents(c.lastMonthCents)}
                        </td>
                        <td
                          className={cn(
                            'py-1.5 text-right whitespace-nowrap tabular-nums',
                            c.changeCents > 0
                              ? 'text-destructive'
                              : c.changeCents < 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : '',
                          )}
                        >
                          {c.changeCents === 0
                            ? '—'
                            : `${c.changeCents > 0 ? '▲' : '▼'} ${formatCents(Math.abs(c.changeCents))}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}

          {r.merchants.length > 0 && (
            <Card className="gap-3 py-4">
              <CardHeader className="px-4">
                <CardTitle>Top merchants</CardTitle>
              </CardHeader>
              <CardContent className="px-4">
                <ol className="space-y-2.5">
                  {r.merchants.map((m, i) => (
                    <li key={m.name}>
                      <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate">
                          <span className="text-muted-foreground mr-1.5 tabular-nums">
                            {i + 1}.
                          </span>
                          {m.name}
                          <span className="text-muted-foreground ml-1.5 text-xs">×{m.count}</span>
                        </span>
                        <span className="shrink-0 tabular-nums">{formatCents(m.spentCents)}</span>
                      </div>
                      <div className="bg-muted h-1.5 overflow-hidden rounded-full" aria-hidden>
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${(m.spentCents / maxMerchant) * 100}%`,
                            background: 'var(--series-1)',
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          )}

          <TrendCard trend={r.trend} />
          <NetWorthCard />
        </div>
      )}
    </div>
  );
}

function TableToggle({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-my-1 h-7" onClick={onToggle} aria-pressed={shown}>
      {shown ? 'Chart' : 'Table'}
    </Button>
  );
}

function TrendCard({
  trend,
}: {
  trend: Array<{ month: string; incomeCents: number; spendingCents: number; netCents: number }>;
}) {
  const [table, setTable] = useState(false);
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-start justify-between px-4">
        <div className="grid gap-1">
          <CardTitle>Income vs spending</CardTitle>
          <CardDescription>Last {trend.length} months</CardDescription>
        </div>
        <TableToggle shown={table} onToggle={() => setTable(!table)} />
      </CardHeader>
      <CardContent className="px-3">
        {table ? (
          <table className="w-full text-sm">
            <thead className="text-muted-foreground text-left text-xs">
              <tr>
                <th className="pb-1 font-medium">Month</th>
                <th className="pb-1 text-right font-medium">Income</th>
                <th className="pb-1 text-right font-medium">Spending</th>
                <th className="pb-1 text-right font-medium">Net</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {trend.map((t) => (
                <tr key={t.month}>
                  <td className="py-1.5">{monthLabel(t.month, true)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatCents(t.incomeCents)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatCents(t.spendingCents)}</td>
                  <td
                    className={cn(
                      'py-1.5 text-right tabular-nums',
                      t.netCents < 0 && 'text-destructive',
                    )}
                  >
                    {formatCents(t.netCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <TrendChart
            data={trend.map((t) => ({
              label: shortMonth(t.month),
              income: t.incomeCents,
              spending: t.spendingCents,
            }))}
          />
        )}
      </CardContent>
    </Card>
  );
}

const NW_PERIODS = [6, 12, 24] as const;

function NetWorthCard() {
  const [months, setMonths] = useState<(typeof NW_PERIODS)[number]>(12);
  const [table, setTable] = useState(false);
  const data = useQuery({
    queryKey: [...keys.networth, months],
    queryFn: () => api.netWorth(months),
    placeholderData: (prev) => prev,
  });
  const nw = data.data;
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-start justify-between px-4">
        <div className="grid gap-1">
          <CardTitle>Net worth</CardTitle>
          {nw && (
            <CardDescription>
              {formatCents(nw.currentCents)} ·{' '}
              <span
                className={
                  nw.changeCents < 0 ? 'text-destructive' : 'text-emerald-700 dark:text-emerald-400'
                }
              >
                {nw.changeCents >= 0 ? '+' : '−'}
                {formatCents(Math.abs(nw.changeCents))}
              </span>{' '}
              over {months} months
            </CardDescription>
          )}
        </div>
        <TableToggle shown={table} onToggle={() => setTable(!table)} />
      </CardHeader>
      <CardContent className="grid gap-3 px-3">
        <div
          role="group"
          aria-label="Net worth period"
          className="bg-muted flex w-fit rounded-lg p-1"
        >
          {NW_PERIODS.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={months === m}
              onClick={() => setMonths(m)}
              className={cn(
                'rounded-md px-3 py-1 text-xs font-medium',
                months === m ? 'bg-background shadow-xs' : 'text-muted-foreground',
              )}
            >
              {m === 24 ? '2 yr' : m === 12 ? '1 yr' : '6 mo'}
            </button>
          ))}
        </div>
        {nw &&
          (table ? (
            <table className="w-full text-sm">
              <thead className="text-muted-foreground text-left text-xs">
                <tr>
                  <th className="pb-1 font-medium">Week ending</th>
                  <th className="pb-1 text-right font-medium">Assets</th>
                  <th className="pb-1 text-right font-medium">Owed</th>
                  <th className="pb-1 text-right font-medium">Net worth</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {nw.points
                  .slice()
                  .reverse()
                  .map((p) => (
                    <tr key={p.date}>
                      <td className="py-1.5">{shortDate(p.date)}</td>
                      <td className="py-1.5 text-right tabular-nums">
                        {formatCents(p.assetsCents)}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">
                        {formatCents(p.liabilitiesCents)}
                      </td>
                      <td className="py-1.5 text-right font-medium tabular-nums">
                        {formatCents(p.totalCents)}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          ) : (
            <BalanceChart
              data={nw.points.map((p) => ({ date: p.date, cents: p.totalCents }))}
              label={`Net worth over ${months} months, now ${formatCents(nw.currentCents)}`}
              height={200}
            />
          ))}
        {nw && (
          <ul className="divide-y text-sm">
            {nw.accounts.map((a) => (
              <li key={a.id} className="flex justify-between gap-3 px-1 py-1.5">
                <span>{a.name}</span>
                <span className={cn('tabular-nums', a.balanceCents < 0 && 'text-destructive')}>
                  {formatCents(a.balanceCents)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground px-1 text-xs">
          Bank and card history is worked back from today’s balances and your transactions.
          KiwiSaver and investments use the balances recorded at each sync.
        </p>
      </CardContent>
    </Card>
  );
}
