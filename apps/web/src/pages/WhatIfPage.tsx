import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Minus,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  simulateBudgets,
  type BudgetChange,
  type BudgetSuggestions,
  type SimRow,
} from '@finance/shared';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import {
  centsToDollarInput,
  formatCents,
  monthLabel,
  parseDollarsToCents,
  thisMonth,
} from '@/lib/format';
import {
  buildTree,
  invalidateCategorisation,
  keys,
  useCategories,
  type CategoryTree,
} from '@/lib/queries';
import { cn } from '@/lib/utils';

const STEP_CENTS = 5000; // ±$50 buttons

/** Dollar inputs keyed by category id. A key present means "user touched this row". */
type Drafts = Record<number, string>;

export function WhatIfPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const month = thisMonth();
  const { tree } = useCategories();
  const data = useQuery({ queryKey: [...keys.budgets, month], queryFn: () => api.budgets(month) });

  const [drafts, setDrafts] = useState<Drafts>({});
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [added, setAdded] = useState<number[]>([]);
  /** undefined = untouched; '' = remove the total budget. */
  const [totalDraft, setTotalDraft] = useState<string | undefined>(undefined);
  const [addPick, setAddPick] = useState('');
  /** Suggestions that were applied as drafts (to show each row's average and a summary). */
  const [suggested, setSuggested] = useState<BudgetSuggestions | null>(null);
  const [params, setParams] = useSearchParams();

  const b = data.data;
  const categories = useMemo(
    () => tree.list.map((c) => ({ id: c.id, parentId: c.parentId })),
    [tree.list],
  );
  const existing = useMemo(() => new Map((b?.budgets ?? []).map((x) => [x.categoryId, x])), [b]);

  const changes: BudgetChange[] = useMemo(() => {
    const out: BudgetChange[] = [];
    for (const id of new Set([...Object.keys(drafts).map(Number), ...added, ...removed])) {
      if (removed.has(id)) {
        out.push({ categoryId: id, amountCents: null });
        continue;
      }
      const cents = parseDollarsToCents(drafts[id] ?? '');
      if (cents === null) continue;
      if (existing.get(id)?.amountCents === cents) continue;
      out.push({ categoryId: id, amountCents: cents });
    }
    return out;
  }, [drafts, added, removed, existing]);

  const totalAfter =
    totalDraft === undefined
      ? undefined
      : totalDraft.trim() === ''
        ? null
        : parseDollarsToCents(totalDraft);
  const totalChanged =
    totalAfter !== undefined &&
    !(totalAfter === null && totalDraft !== '') &&
    totalAfter !== b?.totalBudgetCents;

  const sim = useMemo(
    () =>
      b ? simulateBudgets(b, categories, changes, totalChanged ? totalAfter : undefined) : null,
    [b, categories, changes, totalChanged, totalAfter],
  );

  const changeCount = changes.length + (totalChanged ? 1 : 0);
  const reset = () => {
    setDrafts({});
    setRemoved(new Set());
    setAdded([]);
    setTotalDraft(undefined);
    setSuggested(null);
  };

  const apply = useMutation({
    mutationFn: async () => {
      for (const c of changes) {
        const current = existing.get(c.categoryId);
        if (c.amountCents === null) {
          if (current) await api.deleteBudget(current.id);
        } else if (current) {
          await api.updateBudget(current.id, { amountCents: c.amountCents, fromMonth: month });
        } else {
          await api.createBudget({
            categoryId: c.categoryId,
            amountCents: c.amountCents,
            startMonth: month,
            planId: data.data?.plan.id,
          });
        }
      }
      if (totalChanged) await api.setTotalBudget(totalAfter ?? null);
    },
    onSuccess: async () => {
      await invalidateCategorisation(qc);
      navigate('/budgets');
    },
  });

  // Rows: existing budgets first (by name), then ones added in this session.
  const rowIds = [
    ...(b?.budgets ?? [])
      .map((x) => x.categoryId)
      .sort((x, y) => tree.label(x).localeCompare(tree.label(y))),
    ...added,
  ];
  const simRows = new Map((sim?.rows ?? []).map((r) => [r.categoryId, r]));
  const addable = useMemo(
    () =>
      buildTree(
        tree.list.filter(
          (c) => c.type === 'expense' && !existing.has(c.id) && !added.includes(c.id),
        ),
      ),
    [tree.list, existing, added],
  );

  const setDraft = (id: number, value: string) => setDrafts((d) => ({ ...d, [id]: value }));

  // Fill in drafts from recent spending: existing budgets get the suggested amount, other
  // regular spending gets a new (unsaved) row. Nothing is saved until Apply.
  const suggest = useMutation({
    mutationFn: (months: number) => api.budgetSuggestions(months),
    onSuccess: (s) => {
      setSuggested(s);
      const next: Drafts = {};
      for (const x of s.suggestions) next[x.categoryId] = centsToDollarInput(x.suggestedCents);
      setDrafts((d) => ({ ...d, ...next }));
      setRemoved(new Set());
      setAdded((a) => [
        ...a,
        ...s.suggestions
          .map((x) => x.categoryId)
          .filter((id) => !existing.has(id) && !a.includes(id)),
      ]);
    },
  });
  // Arriving from the Budgets page with ?suggest=3 runs it once the month has loaded.
  const autoSuggest = params.get('suggest');
  const runSuggest = suggest.mutate; // stable across renders
  useEffect(() => {
    if (!b || !autoSuggest) return;
    runSuggest(Number(autoSuggest) || 3);
    setParams({}, { replace: true });
  }, [b, autoSuggest, runSuggest, setParams]);
  const step = (id: number, deltaCents: number) => {
    const base = parseDollarsToCents(drafts[id] ?? '') ?? existing.get(id)?.amountCents ?? 0;
    setDraft(id, centsToDollarInput(Math.max(0, base + deltaCents)));
  };

  return (
    <div className="pb-20">
      <Link
        to="/budgets"
        className="text-muted-foreground hover:text-foreground mb-2 inline-flex items-center gap-1 text-sm"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Budgets
      </Link>
      <header className="mb-4">
        <h1 className="text-xl font-semibold tracking-tight">What if…</h1>
        <p className="text-muted-foreground mt-0.5 text-sm">
          Try different amounts for {monthLabel(month)}. Nothing is saved until you apply.
        </p>
      </header>

      {data.isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}

      {sim && b && (
        <Card className="bg-card/95 supports-[backdrop-filter]:bg-card/85 sticky top-2 z-10 mb-4 gap-2 py-3 backdrop-blur">
          <CardContent className="grid gap-1.5 text-sm" aria-live="polite">
            <Compare
              label="Allocated to categories"
              before={sim.before.allocatedCents}
              after={sim.after.allocatedCents}
            />
            {(sim.before.totalBudgetCents !== null || sim.after.totalBudgetCents !== null) && (
              <>
                <Compare
                  label="Total budget"
                  before={sim.before.totalBudgetCents}
                  after={sim.after.totalBudgetCents}
                />
                <Compare
                  label={
                    (sim.after.unallocatedCents ?? 0) < 0 ? 'Over-allocated' : 'Not yet allocated'
                  }
                  before={sim.before.unallocatedCents}
                  after={sim.after.unallocatedCents}
                  warnNegative
                  absolute
                />
              </>
            )}
            <Compare
              label="Left in budgets this month"
              before={sim.before.remainingCents}
              after={sim.after.remainingCents}
              warnNegative
            />
            <p className="text-muted-foreground border-t pt-1.5 text-xs">
              Spent so far: {formatCents(sim.monthSpentCents)}.{' '}
              {b.elapsed < 1 && (
                <>
                  Expected by month end: about {formatCents(sim.projectedMonthSpendCents)}
                  {sim.after.totalBudgetCents !== null && (
                    <PaceVerdict
                      projected={sim.projectedMonthSpendCents}
                      total={sim.after.totalBudgetCents}
                    />
                  )}
                  <span className="block">
                    = spent so far
                    {b.upcomingBillsCents > 0 &&
                      ` + ${formatCents(b.upcomingBillsCents)} of bills still due`}
                    {b.dailyVariableSpendCents > 0 &&
                      ` + your usual ${formatCents(b.dailyVariableSpendCents)}/day for the days left`}
                  </span>
                </>
              )}
            </p>
          </CardContent>
        </Card>
      )}

      {b && (
        <>
          <SuggestPanel
            loading={suggest.isPending}
            error={suggest.error?.message ?? null}
            result={suggested}
            onSuggest={(months) => suggest.mutate(months)}
          />

          <section aria-label="Total budget" className="bg-card mb-3 rounded-xl border px-3 py-3">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="whatif-total" className="text-sm font-medium">
                Total monthly budget
              </label>
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground text-sm">$</span>
                <Input
                  id="whatif-total"
                  inputMode="decimal"
                  className="h-9 w-28 text-right tabular-nums"
                  placeholder="none"
                  value={
                    totalDraft ??
                    (b.totalBudgetCents !== null ? centsToDollarInput(b.totalBudgetCents) : '')
                  }
                  onChange={(e) => setTotalDraft(e.target.value)}
                />
              </div>
            </div>
            <p className="text-muted-foreground mt-1 text-xs">
              One limit for all spending. Leave empty for no total.
            </p>
          </section>

          <ul className="space-y-2">
            {rowIds.map((id) => (
              <WhatIfRow
                key={id}
                categoryId={id}
                tree={tree}
                row={simRows.get(id)}
                suggestion={suggested?.suggestions.find((x) => x.categoryId === id)}
                suggestionMonths={suggested?.months.length}
                value={drafts[id] ?? centsToDollarInput(existing.get(id)?.amountCents ?? null)}
                isRemoved={removed.has(id)}
                isAdded={added.includes(id)}
                onChange={(v) => setDraft(id, v)}
                onStep={(d) => step(id, d)}
                onRemove={() => {
                  if (added.includes(id)) {
                    setAdded((a) => a.filter((x) => x !== id));
                    setDrafts((d) => {
                      const next = { ...d };
                      delete next[id];
                      return next;
                    });
                  } else setRemoved((r) => new Set(r).add(id));
                }}
                onRestore={() =>
                  setRemoved((r) => {
                    const n = new Set(r);
                    n.delete(id);
                    return n;
                  })
                }
              />
            ))}
          </ul>

          <div className="mt-3 flex gap-2">
            <CategorySelect
              aria-label="Add a budget for"
              tree={addable}
              value={addPick}
              onChange={setAddPick}
              extraOptions={[{ value: '', label: 'Try a budget for another category…' }]}
            />
            <Button
              variant="outline"
              className="h-10"
              disabled={!addPick}
              onClick={() => {
                const id = Number(addPick);
                // Start from what you actually spent there this month, rounded up to $10.
                const spent = Math.max(0, b.spendByCategory[String(id)] ?? 0);
                setAdded((a) => [...a, id]);
                setDraft(id, centsToDollarInput(Math.ceil(spent / 1000) * 1000 || 10000));
                setAddPick('');
              }}
            >
              <Plus aria-hidden />
              Add
            </Button>
          </div>
          <p className="text-muted-foreground mt-4 text-xs">
            Changes apply from {monthLabel(month)} onwards. Past months, and anything rolled over
            into this month, stay as they were.
          </p>
        </>
      )}

      <div className="bg-background fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-30 border-t px-4 py-3 shadow-lg">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-2">
          <Button variant="ghost" onClick={reset} disabled={changeCount === 0 || apply.isPending}>
            <RotateCcw aria-hidden />
            Reset
          </Button>
          {apply.error && (
            <span className="text-destructive truncate text-xs">{apply.error.message}</span>
          )}
          <Button onClick={() => apply.mutate()} disabled={changeCount === 0 || apply.isPending}>
            {apply.isPending
              ? 'Applying…'
              : changeCount === 0
                ? 'No changes'
                : `Apply ${changeCount} change${changeCount === 1 ? '' : 's'}`}
          </Button>
        </div>
      </div>
    </div>
  );
}

function PaceVerdict({ projected, total }: { projected: number; total: number }) {
  const diff = total - projected;
  return (
    <span
      className={cn(
        'font-medium',
        diff < 0 ? 'text-destructive' : 'text-emerald-600 dark:text-emerald-400',
      )}
    >
      {' '}
      · {formatCents(Math.abs(diff))} {diff < 0 ? 'over' : 'under'} your total
    </span>
  );
}

function Compare({
  label,
  before,
  after,
  warnNegative,
  absolute,
}: {
  label: string;
  before: number | null;
  after: number | null;
  warnNegative?: boolean;
  /** Show magnitudes (the label already says over/under). */
  absolute?: boolean;
}) {
  const fmt = (v: number | null) => (v === null ? '—' : formatCents(absolute ? Math.abs(v) : v));
  const changed = before !== after;
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex items-center gap-1.5 tabular-nums">
        {changed && (
          <>
            <span className="text-muted-foreground line-through decoration-1">{fmt(before)}</span>
            <ArrowRight className="text-muted-foreground size-3" aria-label="becomes" />
          </>
        )}
        <span
          className={cn(
            'font-medium',
            warnNegative && after !== null && after < 0 && 'text-destructive',
            changed && 'rounded bg-amber-100 px-1 dark:bg-amber-900/40',
          )}
        >
          {fmt(after)}
        </span>
      </span>
    </div>
  );
}

function WhatIfRow({
  categoryId,
  tree,
  row,
  suggestion,
  suggestionMonths,
  value,
  isRemoved,
  isAdded,
  onChange,
  onStep,
  onRemove,
  onRestore,
}: {
  categoryId: number;
  tree: CategoryTree;
  row: SimRow | undefined;
  suggestion?: BudgetSuggestions['suggestions'][number];
  suggestionMonths?: number;
  value: string;
  isRemoved: boolean;
  isAdded: boolean;
  onChange: (v: string) => void;
  onStep: (deltaCents: number) => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const category = tree.byId.get(categoryId);
  const name = category?.name ?? 'Unknown';
  const changed = row && row.beforeAmountCents !== row.afterAmountCents;
  return (
    <li
      className={cn(
        'bg-card rounded-xl border px-3 py-3',
        changed && 'border-amber-400 dark:border-amber-600',
        isRemoved && 'opacity-60',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <CategoryDot colour={category?.colour} />
          <span className={cn('truncate', isRemoved && 'line-through')}>{name}</span>
          {isAdded && <span className="text-muted-foreground text-[11px] font-normal">new</span>}
        </span>
        {isRemoved ? (
          <Button variant="ghost" size="sm" className="h-8" onClick={onRestore}>
            <Undo2 aria-hidden />
            Keep
          </Button>
        ) : (
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              aria-label={`Decrease ${name} by $50`}
              onClick={() => onStep(-STEP_CENTS)}
            >
              <Minus className="size-3.5" />
            </Button>
            <div className="flex items-center">
              <span className="text-muted-foreground mr-0.5 text-sm">$</span>
              <Input
                aria-label={`${name} monthly amount`}
                inputMode="decimal"
                className="h-8 w-24 text-right tabular-nums"
                value={value}
                onChange={(e) => onChange(e.target.value)}
              />
            </div>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              aria-label={`Increase ${name} by $50`}
              onClick={() => onStep(STEP_CENTS)}
            >
              <Plus className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground size-8"
              aria-label={`Remove ${name} budget`}
              onClick={onRemove}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
      {row && (
        <p className="text-muted-foreground mt-1.5 text-xs tabular-nums">
          Spent {formatCents(row.spentCents)}
          {row.afterRemainingCents !== null && (
            <>
              {' · '}
              {changed && row.beforeRemainingCents !== null && (
                <span className="line-through">{leftText(row.beforeRemainingCents)}</span>
              )}
              {changed && row.beforeRemainingCents !== null && ' → '}
              <span className={cn(row.afterRemainingCents < 0 && 'text-destructive font-medium')}>
                {leftText(row.afterRemainingCents)}
              </span>
            </>
          )}
          {isRemoved && ' · budget will be removed'}
        </p>
      )}
      {suggestion && (
        <p className="text-muted-foreground mt-0.5 flex items-center gap-1 text-xs tabular-nums">
          <Sparkles className="size-3" aria-hidden />
          Averaged {formatCents(suggestion.averageCents)}/month over the last {suggestionMonths}{' '}
          months
        </p>
      )}
    </li>
  );
}

const SUGGEST_PERIODS = [3, 6, 12] as const;

function SuggestPanel({
  loading,
  error,
  result,
  onSuggest,
}: {
  loading: boolean;
  error: string | null;
  result: BudgetSuggestions | null;
  onSuggest: (months: number) => void;
}) {
  return (
    <section aria-label="Suggest budgets" className="bg-card mb-3 rounded-xl border px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-medium">
          <Sparkles className="text-primary size-4" aria-hidden />
          Suggest from my spending
        </p>
        <div role="group" aria-label="Suggest from the last" className="flex gap-1">
          {SUGGEST_PERIODS.map((m) => (
            <Button
              key={m}
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => onSuggest(m)}
            >
              {m === 12 ? '12 mo' : `${m} mo`}
            </Button>
          ))}
        </div>
      </div>
      <p className="text-muted-foreground mt-1 text-xs" aria-live="polite">
        {loading
          ? 'Working it out…'
          : error
            ? error
            : result
              ? result.suggestions.length === 0
                ? 'Not enough regular spending in that period to suggest anything yet.'
                : `Filled in ${result.suggestions.length} budget${result.suggestions.length === 1 ? '' : 's'} from your average monthly spending (rounded up to $10). Adjust them, then Apply, or Reset.`
              : 'Uses your average spending per category over complete past months. Nothing is saved until you apply.'}
      </p>
    </section>
  );
}

function leftText(cents: number): string {
  return cents >= 0 ? `${formatCents(cents)} left` : `${formatCents(-cents)} over`;
}
