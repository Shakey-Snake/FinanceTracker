import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FlaskConical, Pencil, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import type { BudgetMonth, BudgetStatus } from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { PlanTabs } from '@/components/PlanTabs';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/input';
import { BudgetBar } from '@/components/ui/progress';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import {
  centsToDollarInput,
  formatCents,
  monthLabel,
  parseDollarsToCents,
  shiftMonth,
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

type Editing = { budget: BudgetStatus | null };

export function BudgetsPage() {
  const [params, setParams] = useSearchParams();
  const current = thisMonth();
  const month = params.get('month') ?? current;
  const setMonth = (m: string) => setParams(m === current ? {} : { month: m }, { replace: true });

  const { tree } = useCategories();
  const data = useQuery({
    queryKey: [...keys.budgets, month],
    queryFn: () => api.budgets(month),
    placeholderData: (prev) => prev,
  });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [totalOpen, setTotalOpen] = useState(false);

  const b = data.data;
  const totalProgress =
    b && b.totalAvailableCents > 0 ? b.totalSpentCents / b.totalAvailableCents : 0;
  const isCurrent = month === current;

  return (
    <div>
      <PageHeader
        title="Plan"
        subtitle="Monthly budgets by category. A parent includes its sub-categories."
        actions={
          <>
            <Button size="sm" variant="outline" asChild>
              <Link to="/budgets/what-if">
                <FlaskConical aria-hidden />
                What if
              </Link>
            </Button>
            <Button size="sm" onClick={() => setEditing({ budget: null })}>
              <Plus aria-hidden />
              New
            </Button>
          </>
        }
      />
      <PlanTabs />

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
          {!isCurrent && (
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
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          <ChevronRight />
        </Button>
      </div>

      {data.isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}
      {data.isError && <p className="text-destructive text-sm">{data.error.message}</p>}

      {b && (
        <TotalBudgetCard
          b={b}
          marker={isCurrent ? b.elapsed : undefined}
          onEdit={() => setTotalOpen(true)}
        />
      )}

      {b && b.budgets.length > 0 && (
        <Card className="mb-4 gap-3 py-4">
          <CardContent className="grid gap-2">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              Category budgets
            </p>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-sm font-medium">
                {formatCents(b.totalSpentCents)}{' '}
                <span className="text-muted-foreground font-normal">
                  of {formatCents(b.totalAvailableCents)}
                </span>
              </span>
              <span
                className={cn(
                  'text-sm tabular-nums',
                  b.totalAvailableCents - b.totalSpentCents < 0
                    ? 'text-destructive'
                    : 'text-muted-foreground',
                )}
              >
                {remainingText(b.totalAvailableCents - b.totalSpentCents)}
              </span>
            </div>
            <BudgetBar
              value={totalProgress}
              marker={isCurrent ? b.elapsed : undefined}
              label="All budgets"
            />
            {b.unbudgetedSpentCents > 0 && (
              <p className="text-muted-foreground text-xs">
                Plus {formatCents(b.unbudgetedSpentCents)} spent outside any budget.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {b && b.budgets.length === 0 && (
        <div className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
          <p>No budgets for {monthLabel(month, true)}.</p>
          <p className="mt-1">Tap New to set a monthly limit for a category, e.g. Groceries.</p>
          <Button asChild size="sm" className="mt-3">
            <Link to="/budgets/what-if?suggest=3">Suggest budgets from my spending</Link>
          </Button>
          {b.unbudgetedSpentCents > 0 && (
            <p className="mt-3">{formatCents(b.unbudgetedSpentCents)} spent this month so far.</p>
          )}
        </div>
      )}

      <ul className="space-y-2">
        {b?.budgets
          .slice()
          .sort((x, y) => y.progress - x.progress)
          .map((budget) => (
            <li key={budget.id}>
              <BudgetRow
                budget={budget}
                tree={tree}
                marker={isCurrent ? b.elapsed : undefined}
                onClick={() => setEditing({ budget })}
              />
            </li>
          ))}
      </ul>

      <TotalBudgetSheet
        open={totalOpen}
        onOpenChange={setTotalOpen}
        current={b?.totalBudgetCents ?? null}
      />
      <BudgetSheet
        editing={editing}
        tree={tree}
        month={month}
        budgeted={new Set(b?.budgets.map((x) => x.categoryId))}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

function remainingText(cents: number): string {
  return cents >= 0 ? `${formatCents(cents)} left` : `${formatCents(-cents)} over`;
}

export function BudgetRow({
  budget,
  tree,
  marker,
  onClick,
  compact,
}: {
  budget: BudgetStatus;
  tree: CategoryTree;
  marker?: number;
  onClick?: () => void;
  compact?: boolean;
}) {
  const category = tree.byId.get(budget.categoryId);
  const inner = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <CategoryDot colour={category?.colour} />
          <span className="truncate">{category?.name ?? 'Unknown'}</span>
          {budget.rollover && !compact && (
            <span className="text-muted-foreground text-[11px] font-normal">rollover</span>
          )}
        </span>
        <span
          className={cn(
            'shrink-0 text-xs tabular-nums',
            budget.remainingCents < 0 ? 'text-destructive font-medium' : 'text-muted-foreground',
          )}
        >
          {remainingText(budget.remainingCents)}
        </span>
      </div>
      <BudgetBar
        className="mt-2"
        value={budget.progress}
        marker={marker}
        label={`${category?.name ?? 'Budget'} budget used`}
      />
      {!compact && (
        <p className="text-muted-foreground mt-1.5 text-xs tabular-nums">
          {formatCents(budget.spentCents)} of {formatCents(budget.availableCents)}
          {budget.carriedCents !== 0 &&
            ` (incl. ${budget.carriedCents > 0 ? '+' : '−'}${formatCents(Math.abs(budget.carriedCents))} carried)`}
        </p>
      )}
    </>
  );
  if (!onClick) return <div className="px-1 py-1.5">{inner}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      className="bg-card hover:bg-accent/60 w-full rounded-xl border px-3 py-3 text-left"
    >
      {inner}
    </button>
  );
}

function BudgetSheet({
  editing,
  tree,
  month,
  budgeted,
  onClose,
}: {
  editing: Editing | null;
  tree: CategoryTree;
  month: string;
  budgeted: Set<number>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const budget = editing?.budget ?? null;
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [rollover, setRollover] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!editing) return;
    setConfirmDelete(false);
    setCategoryId(editing.budget ? String(editing.budget.categoryId) : '');
    setAmount(editing.budget ? centsToDollarInput(editing.budget.amountCents) : '');
    setRollover(editing.budget?.rollover ?? false);
  }, [editing]);

  // Only expense categories without a budget yet.
  const expenseTree = useMemo(
    () => buildTree(tree.list.filter((c) => c.type === 'expense' && !budgeted.has(c.id))),
    [tree.list, budgeted],
  );

  const cents = parseDollarsToCents(amount);
  const done = async () => {
    await invalidateCategorisation(qc);
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      budget
        ? api.updateBudget(budget.id, { amountCents: cents!, rollover, fromMonth: month })
        : api.createBudget({
            categoryId: Number(categoryId),
            amountCents: cents!,
            rollover,
            // Start in the month being viewed (or now, if viewing a future month).
            startMonth: month < thisMonth() ? month : thisMonth(),
          }),
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api.deleteBudget(budget!.id), onSuccess: done });
  const error = save.error ?? remove.error;

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      {editing && (
        <SheetContent
          title={budget ? `${tree.label(budget.categoryId)} budget` : 'New budget'}
          description={budget ? `Started ${monthLabel(budget.startMonth)}` : undefined}
        >
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (cents && (budget || categoryId)) save.mutate();
            }}
          >
            {!budget && (
              <Field label="Category" htmlFor="budget-category">
                <CategorySelect
                  id="budget-category"
                  tree={expenseTree}
                  value={categoryId}
                  onChange={setCategoryId}
                  extraOptions={[{ value: '', label: 'Choose a category…' }]}
                  required
                />
              </Field>
            )}
            <Field label="Monthly amount ($)" htmlFor="budget-amount">
              <Input
                id="budget-amount"
                inputMode="decimal"
                placeholder="e.g. 600"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                autoFocus={!!budget}
              />
            </Field>
            {budget && cents !== null && cents !== budget.amountCents && (
              <p className="text-muted-foreground -mt-2 text-xs">
                The new amount applies from {monthLabel(month)} onwards. Earlier months keep their
                amounts.
              </p>
            )}
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-primary mt-0.5 size-4"
                checked={rollover}
                onChange={(e) => setRollover(e.target.checked)}
              />
              <span>
                Roll over
                <span className="text-muted-foreground block text-xs">
                  Unspent money carries into next month; overspending reduces it.
                </span>
              </span>
            </label>

            {error && <p className="text-destructive text-sm">{error.message}</p>}

            <SheetFooter>
              {budget && (
                <Button asChild variant="outline">
                  <Link
                    to={`/transactions?categoryId=${budget.categoryId}&from=${month}-01&to=${month}-31`}
                    onClick={onClose}
                  >
                    View transactions
                  </Link>
                </Button>
              )}
              {budget && (
                <Button
                  type="button"
                  variant={confirmDelete ? 'destructive' : 'outline'}
                  className={confirmDelete ? undefined : 'text-destructive'}
                  disabled={remove.isPending}
                  onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
                >
                  {confirmDelete ? 'Confirm delete' : 'Delete'}
                </Button>
              )}
              <Button type="submit" disabled={!cents || (!budget && !categoryId) || save.isPending}>
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      )}
    </Sheet>
  );
}

function TotalBudgetCard({
  b,
  marker,
  onEdit,
}: {
  b: BudgetMonth;
  marker?: number;
  onEdit: () => void;
}) {
  if (b.totalBudgetCents === null) {
    return (
      <button
        type="button"
        onClick={onEdit}
        className="text-muted-foreground hover:text-foreground mb-4 w-full rounded-xl border border-dashed px-3 py-2.5 text-left text-sm"
      >
        Set an overall monthly spending limit{' '}
        <span className="text-primary font-medium">(total budget)</span>
      </button>
    );
  }
  const total = b.totalBudgetCents;
  const left = total - b.totalMonthSpentCents;
  const unallocated = total - b.allocatedCents;
  return (
    <Card className="mb-4 gap-3 py-4">
      <CardContent className="grid gap-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Total budget
          </p>
          <Button variant="ghost" size="sm" className="-my-1 h-7" onClick={onEdit}>
            <Pencil aria-hidden />
            Edit
          </Button>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium">
            {formatCents(b.totalMonthSpentCents)}{' '}
            <span className="text-muted-foreground font-normal">of {formatCents(total)}</span>
          </span>
          <span
            className={cn(
              'text-sm tabular-nums',
              left < 0 ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {remainingText(left)}
          </span>
        </div>
        <BudgetBar
          value={total > 0 ? b.totalMonthSpentCents / total : 0}
          marker={marker}
          label="Total budget used"
        />
        <dl className="text-muted-foreground grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
          <dt>Allocated to categories</dt>
          <dd className="text-right tabular-nums">{formatCents(b.allocatedCents)}</dd>
          <dt>{unallocated >= 0 ? 'Not yet allocated' : 'Over-allocated by'}</dt>
          <dd
            className={cn(
              'text-right tabular-nums',
              unallocated < 0 && 'text-destructive font-medium',
            )}
          >
            {formatCents(Math.abs(unallocated))}
          </dd>
          {b.upcomingBillsCents > 0 && (
            <>
              <dt>Bills still due this month</dt>
              <dd className="text-right tabular-nums">{formatCents(b.upcomingBillsCents)}</dd>
            </>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

function TotalBudgetSheet({
  open,
  onOpenChange,
  current,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: number | null;
}) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState('');
  useEffect(() => {
    if (open) setAmount(current !== null ? centsToDollarInput(current) : '');
  }, [open, current]);
  const cents = parseDollarsToCents(amount);
  const save = useMutation({
    mutationFn: (value: number | null) => api.setTotalBudget(value),
    onSuccess: async () => {
      await invalidateCategorisation(qc);
      onOpenChange(false);
    },
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title="Total budget"
        description="One limit for everything you spend in a month, budgeted or not (transfers excluded)."
      >
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (cents) save.mutate(cents);
          }}
        >
          <Field label="Monthly total ($)" htmlFor="total-amount">
            <Input
              id="total-amount"
              inputMode="decimal"
              placeholder="e.g. 4000"
              value={amount}
              autoFocus
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          {save.error && <p className="text-destructive text-sm">{save.error.message}</p>}
          <SheetFooter>
            {current !== null && (
              <Button
                type="button"
                variant="outline"
                className="text-destructive"
                onClick={() => save.mutate(null)}
              >
                Remove
              </Button>
            )}
            <Button type="submit" disabled={!cents || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
