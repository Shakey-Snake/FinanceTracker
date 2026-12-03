import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight } from 'lucide-react';
import type { Forecast, ForecastDay } from '@finance/shared';
import { BalanceChart } from '@/components/charts';
import { PageHeader } from '@/components/Layout';
import { PlanTabs } from '@/components/PlanTabs';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, NativeSelect } from '@/components/ui/input';
import { api } from '@/lib/api';
import {
  centsToDollarInput,
  dayLabel,
  formatCents,
  formatCompactCents,
  formatSignedCents,
  monthLabel,
  parseDollarsToCents,
  shiftMonth,
} from '@/lib/format';
import { keys } from '@/lib/queries';
import { cn } from '@/lib/utils';

const PERIODS = [1, 3, 6, 12] as const;

export function ForecastPage() {
  const [months, setMonths] = useState<(typeof PERIODS)[number]>(3);
  const [accountId, setAccountId] = useState('');
  const data = useQuery({
    queryKey: [...keys.forecast, months],
    queryFn: () => api.forecast(months),
    placeholderData: (prev) => prev,
  });
  const f = data.data;

  // One series at a time: everything combined, or a single account.
  const view = useMemo(() => {
    if (!f) return null;
    const acct = accountId ? f.accounts.find((a) => String(a.id) === accountId) : undefined;
    const value = (d: ForecastDay) => (acct ? (d.byAccount[String(acct.id)] ?? 0) : d.balanceCents);
    const start = acct ? acct.startBalanceCents : f.startBalanceCents;
    return {
      name: acct?.name ?? 'All accounts',
      start,
      end: f.days.length ? value(f.days.at(-1)!) : start,
      lowest: acct ? acct.lowest : f.lowest,
      firstBelow: acct ? acct.firstBelowThreshold : f.firstBelowThreshold,
      value,
      points: [{ date: f.days[0] ? shiftDay(f.days[0].date, -1) : f.from, cents: start }].concat(
        f.days.map((d) => ({ date: d.date, cents: value(d) })),
      ),
    };
  }, [f, accountId]);

  return (
    <div>
      <PageHeader
        title="Plan"
        subtitle="Where your balance is heading, from your bills, pay and usual spending."
      />
      <PlanTabs />

      {/* Filters: one row above everything they scope. */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Forecast period" className="bg-muted flex rounded-lg p-1">
          {PERIODS.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={months === m}
              onClick={() => setMonths(m)}
              className={cn(
                'rounded-md px-3 py-1 text-sm font-medium',
                months === m
                  ? 'bg-background shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {m === 12 ? '1 yr' : `${m} mo`}
            </button>
          ))}
        </div>
        {f && f.accounts.length > 1 && (
          <NativeSelect
            aria-label="Account"
            className="h-9 w-auto min-w-36 flex-1"
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
          >
            <option value="">All accounts</option>
            {f.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
        )}
      </div>

      {data.isPending && (
        <p className="text-muted-foreground py-8 text-center text-sm">Working it out…</p>
      )}
      {data.isError && <p className="text-destructive text-sm">{data.error.message}</p>}
      {f && f.accounts.length === 0 && (
        <p className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
          No accounts to forecast yet. Run a sync from Home first.
        </p>
      )}

      {f && view && f.accounts.length > 0 && (
        <div className={cn('grid gap-4', data.isFetching && 'opacity-70 transition-opacity')}>
          <ThresholdBanner
            f={f}
            name={view.name}
            firstBelow={view.firstBelow}
            lowest={view.lowest}
          />

          <div className="grid grid-cols-3 gap-2">
            <Stat label="Now" value={formatCents(view.start)} />
            <Stat
              label={`Lowest · ${dayLabel(view.lowest.date)}`}
              value={formatCents(view.lowest.balanceCents)}
              tone={view.lowest.balanceCents < f.thresholdCents ? 'bad' : undefined}
            />
            <Stat
              label={`In ${months === 12 ? '1 year' : `${months} mo`}`}
              value={formatCents(view.end)}
            />
          </div>

          <Card className="gap-3 py-4">
            <CardHeader className="px-4">
              <CardTitle>Projected balance · {view.name}</CardTitle>
              <CardDescription>
                End of each day. The dashed line is your low-balance alert (
                {formatCents(f.thresholdCents)}).
              </CardDescription>
            </CardHeader>
            <CardContent className="px-2">
              <BalanceChart
                data={view.points}
                thresholdCents={f.thresholdCents}
                label={`Projected balance for ${view.name}, from ${formatCents(view.start)} to ${formatCents(view.end)}; lowest ${formatCents(view.lowest.balanceCents)} on ${dayLabel(view.lowest.date)}`}
              />
            </CardContent>
          </Card>

          <ForecastCalendar
            f={f}
            value={view.value}
            accountId={accountId ? Number(accountId) : null}
          />

          <ScheduledTable
            f={f}
            value={view.value}
            accountId={accountId ? Number(accountId) : null}
          />

          <Assumptions f={f} />
        </div>
      )}
    </div>
  );
}

function shiftDay(date: string, n: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'bad' }) {
  return (
    <div className="bg-card rounded-xl border px-3 py-2.5">
      <p className="text-muted-foreground truncate text-[11px]">{label}</p>
      <p className={cn('text-base font-semibold', tone === 'bad' && 'text-destructive')}>{value}</p>
    </div>
  );
}

/** "Everyday" for one account; "Your combined balance" when looking at everything. */
function subject(name: string) {
  return name === 'All accounts' ? 'Your combined balance' : name;
}

function ThresholdBanner({
  f,
  name,
  firstBelow,
  lowest,
}: {
  f: Forecast;
  name: string;
  firstBelow: string | null;
  lowest: { date: string; balanceCents: number };
}) {
  if (firstBelow) {
    return (
      <div
        role="alert"
        className="flex gap-2.5 rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
      >
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        <p>
          <span className="font-medium">Low balance ahead.</span> {subject(name)} is forecast to
          drop below {formatCents(f.thresholdCents)} on {dayLabel(firstBelow)}, reaching{' '}
          {formatCents(lowest.balanceCents)} on {dayLabel(lowest.date)}.
        </p>
      </div>
    );
  }
  return (
    <div
      role="status"
      className="flex gap-2.5 rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        <span className="font-medium">On track.</span> {subject(name)} stays above{' '}
        {formatCents(f.thresholdCents)} for the whole period.
      </p>
    </div>
  );
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function ForecastCalendar({
  f,
  value,
  accountId,
}: {
  f: Forecast;
  value: (d: ForecastDay) => number;
  accountId: number | null;
}) {
  const firstMonth = f.from.slice(0, 7);
  const lastMonth = f.to.slice(0, 7);
  const [month, setMonth] = useState(firstMonth);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    if (month < firstMonth || month > lastMonth) setMonth(firstMonth);
  }, [month, firstMonth, lastMonth]);

  const byDate = useMemo(() => new Map(f.days.map((d) => [d.date, d])), [f.days]);
  const [y, m] = month.split('-').map(Number) as [number, number];
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const cells: Array<string | null> = [
    ...Array<null>(lead).fill(null),
    ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  const sel = selected ? byDate.get(selected) : undefined;
  const events = (d: ForecastDay) =>
    d.events.filter((e) => accountId === null || e.accountId === accountId);

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="flex flex-row items-center justify-between px-4">
        <CardTitle>Calendar</CardTitle>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Previous month"
            disabled={month <= firstMonth}
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="w-28 text-center text-sm font-medium" aria-live="polite">
            {monthLabel(month, true)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="Next month"
            disabled={month >= lastMonth}
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="px-3">
        <div className="text-muted-foreground mb-1 grid grid-cols-7 text-center text-[10px] font-medium">
          {WEEKDAYS.map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {cells.map((date, i) => {
            if (!date) return <span key={`blank-${i}`} />;
            const d = byDate.get(date);
            if (!d) {
              return (
                <span
                  key={date}
                  className="text-muted-foreground/50 rounded-md py-1.5 text-center text-[11px]"
                >
                  {Number(date.slice(8))}
                </span>
              );
            }
            const bal = value(d);
            const ev = events(d);
            const low = bal < f.thresholdCents;
            return (
              <button
                key={date}
                type="button"
                onClick={() => setSelected(date === selected ? null : date)}
                aria-pressed={date === selected}
                aria-label={`${dayLabel(date)}: ${formatCents(bal)}${ev.length ? `, ${ev.length} scheduled` : ''}`}
                className={cn(
                  'hover:bg-accent flex min-h-12 flex-col items-center rounded-md border border-transparent py-1 text-[11px]',
                  date === selected && 'border-primary bg-accent',
                  low && 'bg-red-50 dark:bg-red-950/40',
                )}
              >
                <span className="font-medium">{Number(date.slice(8))}</span>
                <span
                  className={cn(
                    'tabular-nums',
                    low ? 'text-destructive font-medium' : 'text-muted-foreground',
                  )}
                >
                  {formatCompactCents(bal)}
                </span>
                {ev.length > 0 && (
                  <span className="mt-0.5 flex gap-0.5" aria-hidden>
                    {ev.slice(0, 3).map((e, k) => (
                      <span
                        key={k}
                        className={cn(
                          'size-1.5 rounded-full',
                          e.amountCents < 0 ? 'bg-[var(--series-2)]' : 'bg-[var(--series-1)]',
                        )}
                      />
                    ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="text-muted-foreground mt-2 flex gap-3 text-[11px]">
          <span className="flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-[var(--series-2)]" /> bill
          </span>
          <span className="flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-[var(--series-1)]" /> income
          </span>
        </p>
        {sel && (
          <div className="bg-muted/60 mt-3 rounded-lg px-3 py-2 text-sm" aria-live="polite">
            <p className="font-medium">
              {dayLabel(sel.date)} · {formatCents(value(sel))} at end of day
            </p>
            {events(sel).length === 0 ? (
              <p className="text-muted-foreground text-xs">
                Nothing scheduled, just usual day-to-day spending.
              </p>
            ) : (
              <ul className="mt-1 space-y-0.5 text-xs">
                {events(sel).map((e) => (
                  <li key={`${e.recurringId}`} className="flex justify-between gap-3">
                    <span>{e.name}</span>
                    <span className="tabular-nums">{formatSignedCents(e.amountCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The table view of the forecast: every scheduled item with the balance after that day. */
function ScheduledTable({
  f,
  value,
  accountId,
}: {
  f: Forecast;
  value: (d: ForecastDay) => number;
  accountId: number | null;
}) {
  const [all, setAll] = useState(false);
  const rows = f.days.flatMap((d) =>
    d.events
      .filter((e) => accountId === null || e.accountId === accountId)
      .map((e, i) => ({
        key: `${d.date}-${e.recurringId}-${i}`,
        date: d.date,
        e,
        balance: value(d),
      })),
  );
  const shown = all ? rows : rows.slice(0, 8);
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Scheduled</CardTitle>
        <CardDescription>
          Bills and income from Plan → Recurring, with the balance after each day.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4">
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nothing scheduled. Add your bills and pay under Recurring.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-muted-foreground text-left text-xs">
              <tr>
                <th className="pb-1 font-medium">Date</th>
                <th className="pb-1 font-medium">Item</th>
                <th className="pb-1 text-right font-medium">Amount</th>
                <th className="pb-1 text-right font-medium">Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {shown.map((r) => (
                <tr key={r.key}>
                  <td className="py-1.5 pr-2 whitespace-nowrap">{dayLabel(r.date)}</td>
                  <td className="py-1.5 pr-2">{r.e.name}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {formatSignedCents(r.e.amountCents)}
                  </td>
                  <td
                    className={cn(
                      'py-1.5 text-right tabular-nums',
                      r.balance < f.thresholdCents && 'text-destructive font-medium',
                    )}
                  >
                    {formatCents(r.balance)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > 8 && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length}`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Assumptions({ f }: { f: Forecast }) {
  const qc = useQueryClient();
  const [threshold, setThreshold] = useState(centsToDollarInput(f.thresholdCents));
  useEffect(() => setThreshold(centsToDollarInput(f.thresholdCents)), [f.thresholdCents]);
  const cents = threshold.trim() === '' ? 0 : parseDollarsToCents(threshold);
  const save = useMutation({
    mutationFn: () => api.setForecastThreshold(cents ?? 0),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.forecast }),
  });
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>How this is worked out</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 px-4 text-sm">
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-xs">
          <li>
            Starts from each account’s balance at the last sync ({formatCents(f.startBalanceCents)}{' '}
            in total).
          </li>
          <li>
            Adds your {f.assumptions.recurringItems} active recurring bills and income on their due
            dates.
          </li>
          <li>
            Takes off your usual day-to-day spending:{' '}
            {formatCents(f.assumptions.dailyVariableSpendCents)} a day (average of the last 90 days,
            without bills and transfers)
            {f.assumptions.defaultAccountName && `, from ${f.assumptions.defaultAccountName}`}.
          </li>
          <li>Investments and loans are left out. Edit recurring items to change the forecast.</li>
        </ul>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (cents !== null) save.mutate();
          }}
        >
          <label className="grid flex-1 gap-1.5">
            <span className="text-sm font-medium">Warn me below ($)</span>
            <Input
              inputMode="decimal"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              placeholder="0"
            />
          </label>
          <Button
            type="submit"
            variant="outline"
            disabled={cents === null || cents === f.thresholdCents || save.isPending}
          >
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
