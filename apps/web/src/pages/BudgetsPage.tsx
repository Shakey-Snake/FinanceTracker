import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FlaskConical, Pencil, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import type { BudgetMonth, BudgetPlan, BudgetStatus } from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { PlanTabs } from '@/components/PlanTabs';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Field, Input, NativeSelect } from '@/components/ui/input';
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
  const [plansOpen, setPlansOpen] = useState(false);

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

      {b && <PlanPicker b={b} month={month} onManage={() => setPlansOpen(true)} />}
      {b && <IncomeCard b={b} />}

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
          <p>
            No budgets in {b.plan.name} for {monthLabel(month, true)}.
          </p>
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
      {b && (
        <PlansSheet
          open={plansOpen}
          onOpenChange={setPlansOpen}
          plans={b.plans}
          current={b.plan.id}
          month={month}
        />
      )}
      <BudgetSheet
        editing={editing}
        tree={tree}
        month={month}
        planId={b?.plan.id}
        budgeted={new Set(b?.budgets.map((x) => x.categoryId))}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

/** Choose which budget plan this month uses. */
function PlanPicker({
  b,
  month,
  onManage,
}: {
  b: BudgetMonth;
  month: string;
  onManage: () => void;
}) {
  const qc = useQueryClient();
  const choose = useMutation({
    mutationFn: (planId: number) => api.setMonthPlan(month, planId),
    onSuccess: () => invalidateCategorisation(qc),
  });
  return (
    <div className="mb-4">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field label="Budget plan" htmlFor="budget-plan">
            <NativeSelect
              id="budget-plan"
              value={String(b.plan.id)}
              disabled={choose.isPending}
              onChange={(e) => choose.mutate(Number(e.target.value))}
            >
              {b.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.isDefault ? ' (default)' : ''}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
        <Button variant="outline" className="h-10" onClick={onManage}>
          Manage plans
        </Button>
      </div>
      {choose.error && <p className="text-destructive mt-1 text-sm">{choose.error.message}</p>}
    </div>
  );
}

const INCOME_BASIS: Record<BudgetMonth['incomeEstimateBasis'], string> = {
  actual: 'What came in this month.',
  recurring: 'Received so far plus your recurring income still due.',
  average:
    'About your average over the last 3 months (add your pay under Recurring for a better estimate).',
};

/** Estimated income for the month, and what's left once the budgets are taken out. */
function IncomeCard({ b }: { b: BudgetMonth }) {
  const past = b.incomeEstimateBasis === 'actual';
  const left = b.estimatedIncomeCents - b.allocatedCents;
  return (
    <Card className="mb-4 gap-3 py-4">
      <CardContent className="grid gap-2">
        <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          {past ? 'Income' : 'Estimated income'}
        </p>
        <p className="text-2xl font-semibold tabular-nums">{formatCents(b.estimatedIncomeCents)}</p>
        {!past && (
          <p className="text-muted-foreground text-xs tabular-nums">
            {formatCents(b.incomeReceivedCents)} received · {formatCents(b.incomeStillDueCents)}{' '}
            still to come
          </p>
        )}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Budgeted</dt>
          <dd className="text-right tabular-nums">{formatCents(b.allocatedCents)}</dd>
          <dt className="text-muted-foreground">Left after budgets</dt>
          <dd className={cn('text-right tabular-nums', left < 0 && 'text-destructive')}>
            {left < 0 ? `${formatCents(-left)} short` : formatCents(left)}
          </dd>
        </dl>
        <p className="text-muted-foreground text-xs">{INCOME_BASIS[b.incomeEstimateBasis]}</p>
      </CardContent>
    </Card>
  );
}

/** Create, rename, delete and pick the default budget plan. */
function PlansSheet({
  open,
  onOpenChange,
  plans,
  current,
  month,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plans: BudgetPlan[];
  current: number;
  month: string;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [copyFrom, setCopyFrom] = useState(String(current));
  const [useNow, setUseNow] = useState(true);
  useEffect(() => {
    if (!open) return;
    setName('');
    setCopyFrom(String(current));
    setUseNow(true);
  }, [open, current]);

  const done = () => invalidateCategorisation(qc);
  const create = useMutation({
    mutationFn: async () => {
      const plan = await api.createBudgetPlan({
        name,
        copyFromPlanId: copyFrom ? Number(copyFrom) : undefined,
      });
      if (useNow) await api.setMonthPlan(month, plan.id);
      return plan;
    },
    onSuccess: async () => {
      setName('');
      await done();
    },
  });
  const error = create.error;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title="Budget plans"
        description="Each plan is its own set of budgets. Every month uses the default plan unless you pick another for it."
      >
        <ul className="mb-6 grid gap-2">
          {plans.map((p) => (
            <li key={p.id}>
              <PlanRow plan={p} onChanged={done} />
            </li>
          ))}
        </ul>

        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <p className="text-sm font-medium">New plan</p>
          <Field label="Name" htmlFor="plan-name">
            <Input
              id="plan-name"
              placeholder="e.g. Christmas"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              required
            />
          </Field>
          <Field label="Start with" htmlFor="plan-copy">
            <NativeSelect
              id="plan-copy"
              value={copyFrom}
              onChange={(e) => setCopyFrom(e.target.value)}
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  A copy of {p.name}
                </option>
              ))}
              <option value="">No budgets</option>
            </NativeSelect>
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={useNow}
              onChange={(e) => setUseNow(e.target.checked)}
            />
            Use it for {monthLabel(month)}
          </label>
          {error && <p className="text-destructive text-sm">{error.message}</p>}
          <SheetFooter>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? 'Creating…' : 'Create plan'}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function PlanRow({ plan, onChanged }: { plan: BudgetPlan; onChanged: () => Promise<unknown> }) {
  const [name, setName] = useState(plan.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setName(plan.name), [plan.name]);
  const rename = useMutation({
    mutationFn: () => api.updateBudgetPlan(plan.id, { name }),
    onSuccess: onChanged,
  });
  const makeDefault = useMutation({
    mutationFn: () => api.updateBudgetPlan(plan.id, { isDefault: true }),
    onSuccess: onChanged,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteBudgetPlan(plan.id),
    onSuccess: onChanged,
  });
  const error = rename.error ?? makeDefault.error ?? remove.error;
  const count = `${plan.budgetCount} budget${plan.budgetCount === 1 ? '' : 's'}`;

  return (
    <div className="rounded-xl border px-3 py-3">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && name !== plan.name) rename.mutate();
        }}
      >
        <div className="grid min-w-0 flex-1 gap-1">
          <p className="text-muted-foreground text-xs">
            {plan.isDefault ? 'Default · ' : ''}
            {count}
          </p>
          <Input
            aria-label={`${plan.name} plan name`}
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        {name.trim() && name !== plan.name && (
          <Button type="submit" variant="outline" className="h-10" disabled={rename.isPending}>
            Rename
          </Button>
        )}
      </form>
      {!plan.isDefault && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={makeDefault.isPending}
            onClick={() => makeDefault.mutate()}
          >
            Make default
          </Button>
          <Button
            size="sm"
            variant={confirmDelete ? 'destructive' : 'outline'}
            className={confirmDelete ? undefined : 'text-destructive'}
            disabled={remove.isPending}
            onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
          >
            {confirmDelete ? `Delete ${plan.name} and its ${count}` : 'Delete'}
          </Button>
        </div>
      )}
      {error && <p className="text-destructive mt-2 text-sm">{error.message}</p>}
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
  planId,
  budgeted,
  onClose,
}: {
  editing: Editing | null;
  tree: CategoryTree;
  month: string;
  planId?: number;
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
            planId,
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
          description={
            budget?.rollover ? `Rollover counts from ${monthLabel(budget.startMonth)}` : undefined
          }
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
