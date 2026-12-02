import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckSquare, Search, SlidersHorizontal, X } from 'lucide-react';
import { useSearchParams } from 'react-router';
import type { Tag, Transaction, TransactionQuery } from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { TagChip } from '@/components/TagPicker';
import { TransactionEditSheet } from '@/components/TransactionEditSheet';
import { TransactionFilters } from '@/components/TransactionFilters';
import { FILTER_KEYS, type FilterValues } from '@/lib/transaction-filters';
import { Button } from '@/components/ui/button';
import { Input, NativeSelect } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { dayLabel, formatSignedCents, parseDollarsToCents } from '@/lib/format';
import {
  invalidateCategorisation,
  keys,
  useAccounts,
  useCategories,
  useTags,
  type CategoryTree,
} from '@/lib/queries';
import { cn } from '@/lib/utils';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function toQuery(q: string, f: FilterValues): TransactionQuery {
  return {
    q: q || undefined,
    accountId: f.accountId ? Number(f.accountId) : undefined,
    categoryId: f.categoryId === 'none' ? 'none' : f.categoryId ? Number(f.categoryId) : undefined,
    from: f.from || undefined,
    to: f.to || undefined,
    direction: (f.direction || undefined) as TransactionQuery['direction'],
    minAbsCents: parseDollarsToCents(f.minAbs) ?? undefined,
    maxAbsCents: parseDollarsToCents(f.maxAbs) ?? undefined,
    pending: (f.pending || undefined) as TransactionQuery['pending'],
    tagId: f.tagId ? Number(f.tagId) : undefined,
    limit: 50,
  };
}

export function TransactionsPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const { tree } = useCategories();
  const accounts = useAccounts();
  const { tags, byId: tagsById } = useTags();

  const filters = useMemo(
    () =>
      Object.fromEntries(
        FILTER_KEYS.map((k) => [k, params.get(k) ?? '']),
      ) as unknown as FilterValues,
    [params],
  );
  const activeFilters = FILTER_KEYS.filter((k) => filters[k] !== '');

  const [search, setSearch] = useState(params.get('q') ?? '');
  const debouncedSearch = useDebounced(search.trim(), 300);
  useEffect(() => {
    setParams(
      (p) => {
        if (debouncedSearch) p.set('q', debouncedSearch);
        else p.delete('q');
        return p;
      },
      { replace: true },
    );
  }, [debouncedSearch, setParams]);

  const query = toQuery(params.get('q') ?? '', filters);
  const list = useInfiniteQuery({
    queryKey: [...keys.transactions, query],
    queryFn: ({ pageParam }) => api.transactions({ ...query, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const first = list.data?.pages[0];

  // Infinite scroll: load the next page when the sentinel scrolls into view.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && list.hasNextPage && !list.isFetchingNextPage) {
          void list.fetchNextPage();
        }
      },
      { rootMargin: '600px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [list]);

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  const toggle = (id: number) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const exitSelect = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const applyFilters = (values: FilterValues) => {
    setParams((p) => {
      for (const k of FILTER_KEYS) {
        if (values[k]) p.set(k, values[k]);
        else p.delete(k);
      }
      return p;
    });
    setFiltersOpen(false);
  };

  const groups = useMemo(() => {
    const out: Array<{ day: string; items: Transaction[] }> = [];
    for (const t of items) {
      const last = out[out.length - 1];
      if (last && last.day === t.postedOn) last.items.push(t);
      else out.push({ day: t.postedOn, items: [t] });
    }
    return out;
  }, [items]);

  return (
    <div>
      <PageHeader
        title="Transactions"
        subtitle={
          first && first.total !== null
            ? `${first.total.toLocaleString('en-NZ')} transactions · net ${formatSignedCents(first.sumCents ?? 0)}`
            : ' '
        }
        actions={
          selecting ? (
            <Button variant="ghost" size="sm" onClick={exitSelect}>
              Done
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelecting(true)}
              disabled={items.length === 0}
            >
              <CheckSquare aria-hidden />
              Select
            </Button>
          )
        }
      />

      <div className="bg-background sticky top-0 z-10 -mx-4 mb-3 flex gap-2 px-4 py-2">
        <div className="relative flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            type="search"
            aria-label="Search transactions"
            placeholder="Search description, merchant, notes"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button
          variant={activeFilters.length > 0 ? 'secondary' : 'outline'}
          className="h-10"
          onClick={() => setFiltersOpen(true)}
          aria-label={`Filters${activeFilters.length ? ` (${activeFilters.length} active)` : ''}`}
        >
          <SlidersHorizontal aria-hidden />
          {activeFilters.length > 0 && <span className="tabular-nums">{activeFilters.length}</span>}
        </Button>
      </div>

      {activeFilters.length > 0 && (
        <FilterChips
          filters={filters}
          tree={tree}
          tagsById={tagsById}
          accounts={accounts.data ?? []}
          onRemove={(k) => applyFilters({ ...filters, [k]: '' })}
        />
      )}

      {list.isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}
      {list.isError && (
        <p role="alert" className="text-destructive py-8 text-center text-sm">
          Couldn’t load transactions: {list.error.message}
        </p>
      )}
      {list.isSuccess && items.length === 0 && (
        <p className="text-muted-foreground py-12 text-center text-sm">
          {params.get('q') || activeFilters.length > 0
            ? 'No transactions match.'
            : 'No transactions yet. Run a sync from Home.'}
        </p>
      )}

      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g.day} aria-label={dayLabel(g.day)}>
            <h2 className="text-muted-foreground mb-1 px-1 text-xs font-medium tracking-wide uppercase">
              {dayLabel(g.day)}
            </h2>
            <ul className="bg-card divide-y overflow-hidden rounded-xl border">
              {g.items.map((t) => (
                <TransactionRow
                  key={t.id}
                  t={t}
                  tree={tree}
                  tagsById={tagsById}
                  selecting={selecting}
                  selected={selected.has(t.id)}
                  onClick={() => (selecting ? toggle(t.id) : setEditing(t))}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      <div ref={sentinel} />
      {list.hasNextPage && (
        <div className="py-4 text-center">
          <Button
            variant="outline"
            onClick={() => list.fetchNextPage()}
            disabled={list.isFetchingNextPage}
          >
            {list.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      {selecting && (
        <div className="bg-background fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-30 border-t px-4 py-3 shadow-lg">
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-2">
            <span className="text-sm font-medium">{selected.size} selected</span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelected(new Set(items.map((i) => i.id)))}
              >
                Select loaded
              </Button>
              <Button size="sm" disabled={selected.size === 0} onClick={() => setBulkOpen(true)}>
                Edit {selected.size || ''}
              </Button>
            </div>
          </div>
        </div>
      )}

      <TransactionFilters
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        values={filters}
        onApply={applyFilters}
        accounts={accounts.data ?? []}
        tree={tree}
        tags={tags}
      />
      <TransactionEditSheet transaction={editing} tree={tree} onClose={() => setEditing(null)} />
      <BulkEditSheet
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        ids={[...selected]}
        tree={tree}
        tags={tags}
        onDone={async () => {
          await invalidateCategorisation(qc);
          setBulkOpen(false);
          exitSelect();
        }}
      />
    </div>
  );
}

function TransactionRow({
  t,
  tree,
  tagsById,
  selecting,
  selected,
  onClick,
}: {
  t: Transaction;
  tree: CategoryTree;
  tagsById: Map<number, Tag>;
  selecting: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  const category = t.categoryId !== null ? tree.byId.get(t.categoryId) : undefined;
  const rowTags = t.tagIds.map((id) => tagsById.get(id)).filter((x): x is Tag => !!x);
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-pressed={selecting ? selected : undefined}
        className={cn(
          'hover:bg-accent/60 flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors',
          selected && 'bg-accent',
        )}
      >
        {selecting && (
          <input
            type="checkbox"
            tabIndex={-1}
            readOnly
            checked={selected}
            className="accent-primary pointer-events-none size-4 shrink-0"
            aria-hidden
          />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{t.merchant ?? t.description}</p>
          <p className="text-muted-foreground flex items-center gap-1.5 truncate text-xs">
            <CategoryDot colour={category?.colour} />
            <span className={cn('truncate', !category && 'italic')}>
              {category ? category.name : 'Uncategorised'}
            </span>
            {t.isPending && <span className="text-amber-600 dark:text-amber-400">· pending</span>}
            {t.isTransfer && <span>· transfer</span>}
            {t.notes && <span>· 📝</span>}
          </p>
          {rowTags.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {rowTags.slice(0, 3).map((tag) => (
                <TagChip key={tag.id} tag={tag} />
              ))}
              {rowTags.length > 3 && (
                <span className="text-muted-foreground text-[11px]">+{rowTags.length - 3}</span>
              )}
            </div>
          )}
        </div>
        <span
          className={cn(
            'shrink-0 text-sm font-medium tabular-nums',
            t.amountCents > 0 && 'text-emerald-600 dark:text-emerald-400',
            t.isPending && 'opacity-70',
          )}
        >
          {formatSignedCents(t.amountCents)}
        </span>
      </button>
    </li>
  );
}

function FilterChips({
  filters,
  tree,
  tagsById,
  accounts,
  onRemove,
}: {
  filters: FilterValues;
  tree: CategoryTree;
  tagsById: Map<number, Tag>;
  accounts: Array<{ id: number; name: string }>;
  onRemove: (k: keyof FilterValues) => void;
}) {
  const label = (k: keyof FilterValues): string => {
    const v = filters[k];
    switch (k) {
      case 'accountId':
        return accounts.find((a) => String(a.id) === v)?.name ?? 'Account';
      case 'categoryId':
        return v === 'none' ? 'Uncategorised' : tree.label(Number(v));
      case 'from':
        return `From ${v}`;
      case 'to':
        return `To ${v}`;
      case 'direction':
        return v === 'in' ? 'Money in' : 'Money out';
      case 'minAbs':
        return `≥ $${v}`;
      case 'maxAbs':
        return `≤ $${v}`;
      case 'pending':
        return v === 'only' ? 'Pending only' : 'Settled only';
      case 'tagId':
        return `Tag: ${tagsById.get(Number(v))?.name ?? 'unknown'}`;
    }
  };
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {FILTER_KEYS.filter((k) => filters[k]).map((k) => (
        <button
          key={k}
          type="button"
          onClick={() => onRemove(k)}
          className="bg-secondary text-secondary-foreground hover:bg-secondary/80 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs"
          aria-label={`Remove filter ${label(k)}`}
        >
          {label(k)}
          <X className="size-3" aria-hidden />
        </button>
      ))}
    </div>
  );
}

function BulkEditSheet({
  open,
  onOpenChange,
  ids,
  tree,
  tags,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ids: number[];
  tree: CategoryTree;
  tags: Tag[];
  onDone: () => Promise<void>;
}) {
  const [category, setCategory] = useState('');
  const [transfer, setTransfer] = useState('');
  const [addTag, setAddTag] = useState('');
  const [removeTag, setRemoveTag] = useState('');
  useEffect(() => {
    if (open) {
      setCategory('');
      setTransfer('');
      setAddTag('');
      setRemoveTag('');
    }
  }, [open]);
  const nothingChosen = category === '' && transfer === '' && addTag === '' && removeTag === '';

  const save = useMutation({
    mutationFn: () =>
      api.bulkUpdateTransactions({
        ids,
        categoryId: category === '' ? undefined : category === 'auto' ? null : Number(category),
        isTransfer: transfer === '' ? undefined : transfer === 'yes',
        addTagIds: addTag ? [Number(addTag)] : undefined,
        removeTagIds: removeTag ? [Number(removeTag)] : undefined,
      }),
    onSuccess: onDone,
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title={`Edit ${ids.length} transactions`}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor="bulk-category" className="text-sm font-medium">
              Category
            </label>
            <CategorySelect
              id="bulk-category"
              tree={tree}
              value={category}
              onChange={setCategory}
              extraOptions={[
                { value: '', label: 'Leave unchanged' },
                { value: 'auto', label: 'Automatic (rules / Akahu)' },
              ]}
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="bulk-transfer" className="text-sm font-medium">
              Transfer
            </label>
            <NativeSelect
              id="bulk-transfer"
              value={transfer}
              onChange={(e) => setTransfer(e.target.value)}
            >
              <option value="">Leave unchanged</option>
              <option value="yes">Mark as transfer</option>
              <option value="no">Not a transfer</option>
            </NativeSelect>
          </div>
          {tags.length > 0 && (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <label htmlFor="bulk-add-tag" className="text-sm font-medium">
                  Add tag
                </label>
                <NativeSelect
                  id="bulk-add-tag"
                  value={addTag}
                  onChange={(e) => setAddTag(e.target.value)}
                >
                  <option value="">None</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="grid gap-1.5">
                <label htmlFor="bulk-remove-tag" className="text-sm font-medium">
                  Remove tag
                </label>
                <NativeSelect
                  id="bulk-remove-tag"
                  value={removeTag}
                  onChange={(e) => setRemoveTag(e.target.value)}
                >
                  <option value="">None</option>
                  {tags.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
          )}
          {save.error && <p className="text-destructive text-sm">{save.error.message}</p>}
          <SheetFooter>
            <Button type="submit" disabled={save.isPending || nothingChosen}>
              {save.isPending ? 'Saving…' : `Apply to ${ids.length}`}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
