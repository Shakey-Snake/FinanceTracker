import { useEffect, useState } from 'react';
import type { Account, Tag } from '@finance/shared';
import { CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import type { CategoryTree } from '@/lib/queries';
import { FILTER_KEYS, type FilterValues } from '@/lib/transaction-filters';

export function TransactionFilters({
  open,
  onOpenChange,
  values,
  onApply,
  accounts,
  tree,
  tags,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  values: FilterValues;
  onApply: (values: FilterValues) => void;
  accounts: Account[];
  tree: CategoryTree;
  tags: Tag[];
}) {
  const [draft, setDraft] = useState(values);
  useEffect(() => {
    if (open) setDraft(values);
  }, [open, values]);

  const set = (k: keyof FilterValues) => (v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const empty = Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])) as unknown as FilterValues;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Filter transactions">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onApply(draft);
          }}
        >
          <Field label="Account" htmlFor="f-account">
            <NativeSelect
              id="f-account"
              value={draft.accountId}
              onChange={(e) => set('accountId')(e.target.value)}
            >
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </NativeSelect>
          </Field>

          <Field
            label="Category"
            htmlFor="f-category"
            hint="A top-level category includes its sub-categories."
          >
            <CategorySelect
              id="f-category"
              tree={tree}
              value={draft.categoryId}
              onChange={set('categoryId')}
              extraOptions={[
                { value: '', label: 'All categories' },
                { value: 'none', label: 'Uncategorised' },
              ]}
            />
          </Field>

          {tags.length > 0 && (
            <Field label="Tag" htmlFor="f-tag">
              <NativeSelect
                id="f-tag"
                value={draft.tagId}
                onChange={(e) => set('tagId')(e.target.value)}
              >
                <option value="">Any tag</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="From" htmlFor="f-from">
              <Input
                id="f-from"
                type="date"
                value={draft.from}
                onChange={(e) => set('from')(e.target.value)}
              />
            </Field>
            <Field label="To" htmlFor="f-to">
              <Input
                id="f-to"
                type="date"
                value={draft.to}
                onChange={(e) => set('to')(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Direction" htmlFor="f-direction">
            <NativeSelect
              id="f-direction"
              value={draft.direction}
              onChange={(e) => set('direction')(e.target.value)}
            >
              <option value="">Money in and out</option>
              <option value="out">Money out</option>
              <option value="in">Money in</option>
            </NativeSelect>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount from ($)" htmlFor="f-min">
              <Input
                id="f-min"
                inputMode="decimal"
                placeholder="0"
                value={draft.minAbs}
                onChange={(e) => set('minAbs')(e.target.value)}
              />
            </Field>
            <Field label="Amount to ($)" htmlFor="f-max">
              <Input
                id="f-max"
                inputMode="decimal"
                placeholder="Any"
                value={draft.maxAbs}
                onChange={(e) => set('maxAbs')(e.target.value)}
              />
            </Field>
          </div>

          <Field label="Pending" htmlFor="f-pending">
            <NativeSelect
              id="f-pending"
              value={draft.pending}
              onChange={(e) => set('pending')(e.target.value)}
            >
              <option value="">Include pending</option>
              <option value="exclude">Settled only</option>
              <option value="only">Pending only</option>
            </NativeSelect>
          </Field>

          <SheetFooter>
            <Button type="button" variant="outline" onClick={() => onApply(empty)}>
              Clear all
            </Button>
            <Button type="submit">Show results</Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
