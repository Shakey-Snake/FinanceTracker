import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Sparkles, X } from 'lucide-react';
import type {
  Recurring,
  RecurringFrequency,
  RecurringInput,
  RecurringSuggestion,
} from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { PlanTabs } from '@/components/PlanTabs';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import {
  centsToDollarInput,
  dayLabel,
  formatCents,
  formatSignedCents,
  nzToday,
  parseDollarsToCents,
} from '@/lib/format';
import {
  invalidateCategorisation,
  keys,
  useAccounts,
  useCategories,
  type CategoryTree,
} from '@/lib/queries';
import { cn } from '@/lib/utils';

const FREQUENCY_LABEL: Record<RecurringFrequency, string> = {
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
};

type Editing = { item: Recurring | null; prefill?: Partial<RecurringInput> };

export function RecurringPage() {
  const qc = useQueryClient();
  const { tree } = useCategories();
  const list = useQuery({ queryKey: keys.recurring, queryFn: api.recurring });
  const suggestions = useQuery({
    queryKey: [...keys.recurring, 'suggestions'],
    queryFn: api.recurringSuggestions,
  });
  const [editing, setEditing] = useState<Editing | null>(null);

  const dismiss = useMutation({
    mutationFn: api.dismissSuggestion,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.recurring }),
  });

  const items = list.data ?? [];
  const active = items.filter((i) => i.isActive);
  const bills = items.filter((i) => i.amountCents < 0);
  const income = items.filter((i) => i.amountCents > 0);
  const monthlyBills = -active
    .filter((i) => i.amountCents < 0)
    .reduce((s, i) => s + i.monthlyEquivalentCents, 0);
  const monthlyIncome = active
    .filter((i) => i.amountCents > 0)
    .reduce((s, i) => s + i.monthlyEquivalentCents, 0);

  return (
    <div>
      <PageHeader
        title="Plan"
        subtitle="Regular bills and income: what’s coming and what it costs per month."
        actions={
          <Button size="sm" onClick={() => setEditing({ item: null })}>
            <Plus aria-hidden />
            New
          </Button>
        }
      />
      <PlanTabs />

      {items.length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-3">
          <div className="bg-card rounded-xl border px-3 py-2.5">
            <p className="text-muted-foreground text-xs">Bills per month</p>
            <p className="text-lg font-semibold tabular-nums">{formatCents(monthlyBills)}</p>
          </div>
          <div className="bg-card rounded-xl border px-3 py-2.5">
            <p className="text-muted-foreground text-xs">Income per month</p>
            <p className="text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
              {formatCents(monthlyIncome)}
            </p>
          </div>
        </div>
      )}

      {(suggestions.data?.length ?? 0) > 0 && (
        <section aria-label="Suggestions" className="mb-6">
          <h2 className="text-muted-foreground mb-2 flex items-center gap-1.5 px-1 text-xs font-medium tracking-wide uppercase">
            <Sparkles className="size-3.5" aria-hidden />
            Found in your transactions
          </h2>
          <ul className="space-y-2">
            {suggestions.data!.map((s) => (
              <SuggestionRow
                key={s.matchKey}
                s={s}
                tree={tree}
                onAdd={() =>
                  setEditing({
                    item: null,
                    prefill: {
                      name: s.name,
                      amountCents: s.amountCents,
                      frequency: s.frequency,
                      anchorDate: s.nextDate,
                      categoryId: s.categoryId,
                      accountId: s.accountId,
                      matchKey: s.matchKey,
                      source: 'detected',
                    },
                  })
                }
                onDismiss={() => dismiss.mutate(s.matchKey)}
              />
            ))}
          </ul>
        </section>
      )}

      {list.isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}
      {list.isSuccess && items.length === 0 && (suggestions.data?.length ?? 0) === 0 && (
        <p className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
          No recurring items yet. Add your rent, power, subscriptions and pay so you can see what’s
          coming up. After a few months of history, regular payments are suggested here
          automatically.
        </p>
      )}

      {[
        { label: 'Bills', rows: bills },
        { label: 'Income', rows: income },
      ].map(
        ({ label, rows }) =>
          rows.length > 0 && (
            <section key={label} aria-label={label} className="mb-6">
              <h2 className="text-muted-foreground mb-2 px-1 text-xs font-medium tracking-wide uppercase">
                {label}
              </h2>
              <ul className="bg-card divide-y overflow-hidden rounded-xl border">
                {rows
                  .slice()
                  .sort((a, b) => (a.nextDate ?? '9999').localeCompare(b.nextDate ?? '9999'))
                  .map((r) => (
                    <li key={r.id}>
                      <button
                        type="button"
                        onClick={() => setEditing({ item: r })}
                        className={cn(
                          'hover:bg-accent/60 flex w-full items-center gap-3 px-3 py-2.5 text-left',
                          !r.isActive && 'opacity-60',
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{r.name}</p>
                          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                            {r.categoryId !== null && (
                              <CategoryDot colour={tree.byId.get(r.categoryId)?.colour} />
                            )}
                            {FREQUENCY_LABEL[r.frequency]}
                            {' · '}
                            {r.nextDate
                              ? `next ${dayLabel(r.nextDate)}`
                              : r.isActive
                                ? 'ended'
                                : 'paused'}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p
                            className={cn(
                              'text-sm font-medium tabular-nums',
                              r.amountCents > 0 && 'text-emerald-600 dark:text-emerald-400',
                            )}
                          >
                            {formatSignedCents(r.amountCents)}
                          </p>
                          {r.frequency !== 'monthly' && (
                            <p className="text-muted-foreground text-[11px] tabular-nums">
                              ≈ {formatCents(Math.abs(r.monthlyEquivalentCents))}/mo
                            </p>
                          )}
                        </div>
                      </button>
                    </li>
                  ))}
              </ul>
            </section>
          ),
      )}

      <RecurringSheet
        editing={editing}
        tree={tree}
        onClose={() => setEditing(null)}
        onSaved={() => invalidateCategorisation(qc)}
      />
    </div>
  );
}

function SuggestionRow({
  s,
  tree,
  onAdd,
  onDismiss,
}: {
  s: RecurringSuggestion;
  tree: CategoryTree;
  onAdd: () => void;
  onDismiss: () => void;
}) {
  return (
    <li className="bg-card flex items-center gap-3 rounded-xl border border-dashed px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{s.name}</p>
        <p className="text-muted-foreground text-xs">
          {FREQUENCY_LABEL[s.frequency]} {formatSignedCents(s.amountCents)} · seen {s.occurrences}×
          {s.categoryId !== null && ` · ${tree.label(s.categoryId)}`}
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={onAdd}>
        Add
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className="size-8"
        aria-label={`Dismiss ${s.name}`}
        onClick={onDismiss}
      >
        <X className="size-4" />
      </Button>
    </li>
  );
}

function RecurringSheet({
  editing,
  tree,
  onClose,
  onSaved,
}: {
  editing: Editing | null;
  tree: CategoryTree;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const accounts = useAccounts();
  const item = editing?.item ?? null;
  const [name, setName] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly');
  const [anchorDate, setAnchorDate] = useState(nzToday());
  const [endDate, setEndDate] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!editing) return;
    const src = editing.item ?? editing.prefill ?? {};
    const cents = src.amountCents ?? -0;
    setName(src.name ?? '');
    setDirection(cents > 0 ? 'in' : 'out');
    setAmount(src.amountCents ? centsToDollarInput(cents) : '');
    setFrequency(src.frequency ?? 'monthly');
    // When editing, show the next due date: easier to reason about than the original anchor.
    setAnchorDate(editing.item?.nextDate ?? src.anchorDate ?? nzToday());
    setEndDate(src.endDate ?? '');
    setCategoryId(src.categoryId != null ? String(src.categoryId) : '');
    setAccountId(src.accountId != null ? String(src.accountId) : '');
    setIsActive(src.isActive ?? true);
    setConfirmDelete(false);
  }, [editing]);

  const cents = parseDollarsToCents(amount);
  const signed = cents ? (direction === 'out' ? -cents : cents) : null;

  const done = async () => {
    await onSaved();
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        amountCents: signed!,
        frequency,
        anchorDate,
        endDate: endDate || null,
        categoryId: categoryId ? Number(categoryId) : null,
        accountId: accountId ? Number(accountId) : null,
        isActive,
      };
      return item
        ? api.updateRecurring(item.id, body)
        : api.createRecurring({
            ...body,
            matchKey: editing?.prefill?.matchKey ?? null,
            source: editing?.prefill?.source ?? 'manual',
          });
    },
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api.deleteRecurring(item!.id), onSuccess: done });
  const error = save.error ?? remove.error;

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      {editing && (
        <SheetContent
          title={item ? 'Edit recurring item' : 'New recurring item'}
          description={item?.lastSeen ? `Last seen ${dayLabel(item.lastSeen)}` : undefined}
        >
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (signed && name.trim()) save.mutate();
            }}
          >
            <Field label="Name" htmlFor="rec-name">
              <Input
                id="rec-name"
                value={name}
                maxLength={80}
                required
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rent"
              />
            </Field>
            <div className="grid grid-cols-[auto_1fr] gap-3">
              <Field label="Type" htmlFor="rec-direction">
                <NativeSelect
                  id="rec-direction"
                  value={direction}
                  onChange={(e) => setDirection(e.target.value as 'out' | 'in')}
                >
                  <option value="out">Bill (out)</option>
                  <option value="in">Income (in)</option>
                </NativeSelect>
              </Field>
              <Field label="Amount ($)" htmlFor="rec-amount">
                <Input
                  id="rec-amount"
                  inputMode="decimal"
                  value={amount}
                  required
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="How often" htmlFor="rec-frequency">
                <NativeSelect
                  id="rec-frequency"
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as RecurringFrequency)}
                >
                  {Object.entries(FREQUENCY_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Next due" htmlFor="rec-anchor">
                <Input
                  id="rec-anchor"
                  type="date"
                  value={anchorDate}
                  required
                  onChange={(e) => setAnchorDate(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Category" htmlFor="rec-category">
              <CategorySelect
                id="rec-category"
                tree={tree}
                value={categoryId}
                onChange={setCategoryId}
                extraOptions={[{ value: '', label: 'None' }]}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Account" htmlFor="rec-account">
                <NativeSelect
                  id="rec-account"
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                >
                  <option value="">Any</option>
                  {(accounts.data ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Ends (optional)" htmlFor="rec-end">
                <Input
                  id="rec-end"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </Field>
            </div>
            {item && (
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary size-4"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                Active (untick to pause without deleting)
              </label>
            )}

            {error && <p className="text-destructive text-sm">{error.message}</p>}

            <SheetFooter>
              {item && (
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
              <Button type="submit" disabled={!signed || !name.trim() || save.isPending}>
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      )}
    </Sheet>
  );
}
