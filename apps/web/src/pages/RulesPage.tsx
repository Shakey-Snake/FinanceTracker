import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeftRight, ArrowUp, Play, Plus } from 'lucide-react';
import { useSearchParams } from 'react-router';
import type {
  ApplyRulesResult,
  Rule,
  RuleInput,
  RuleMatchField,
  RuleMatchType,
} from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { ManageTabs } from '@/components/PlanTabs';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { dayLabel, formatSignedCents } from '@/lib/format';
import {
  invalidateCategorisation,
  useCategories,
  useRules,
  type CategoryTree,
} from '@/lib/queries';
import {
  describeRange,
  fromSignedRange,
  toSignedRange,
  type RuleDirection,
} from '@/lib/rule-range';
import { cn } from '@/lib/utils';

const FIELD_LABEL: Record<RuleMatchField, string> = {
  description: 'Description',
  merchant: 'Merchant',
  any: 'Description or merchant',
};
const TYPE_LABEL: Record<RuleMatchType, string> = {
  contains: 'contains',
  equals: 'is exactly',
  regex: 'matches regex',
};

type Editing = { rule: Rule | null; prefill?: Partial<Draft> };

interface Draft {
  matchField: RuleMatchField;
  matchType: RuleMatchType;
  matchValue: string;
  direction: RuleDirection;
  from: string;
  to: string;
  categoryId: string;
  isActive: boolean;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function RulesPage() {
  const qc = useQueryClient();
  const rules = useRules();
  const { tree } = useCategories();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [transfersOpen, setTransfersOpen] = useState(false);

  // "Create rule…" from a transaction arrives as ?new=1&field=…&value=…
  useEffect(() => {
    if (params.get('new') !== '1') return;
    setEditing({
      rule: null,
      prefill: {
        matchField: (params.get('field') as RuleMatchField) ?? 'description',
        matchValue: params.get('value') ?? '',
        direction: (params.get('direction') as RuleDirection) ?? '',
        categoryId: params.get('categoryId') ?? '',
      },
    });
    setParams({}, { replace: true });
  }, [params, setParams]);

  const reorder = useMutation({
    mutationFn: api.reorderRules,
    onSuccess: () => invalidateCategorisation(qc),
  });
  const move = (index: number, delta: -1 | 1) => {
    const ids = (rules.data ?? []).map((r) => r.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    reorder.mutate(ids);
  };

  const list = rules.data ?? [];

  return (
    <div>
      <PageHeader
        title="Rules"
        subtitle="Checked top to bottom; the first match wins. Your manual choices are never changed."
        actions={
          <Button size="sm" onClick={() => setEditing({ rule: null })}>
            <Plus aria-hidden />
            New
          </Button>
        }
      />
      <ManageTabs />

      <Button variant="outline" className="mb-4 w-full" onClick={() => setApplyOpen(true)}>
        <Play aria-hidden />
        Apply rules to existing transactions…
      </Button>
      <Button
        variant="outline"
        className="mb-4 -mt-2 w-full"
        onClick={() => setTransfersOpen(true)}
      >
        <ArrowLeftRight aria-hidden />
        Find transfers between my accounts…
      </Button>

      {rules.isPending && (
        <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>
      )}
      {rules.isSuccess && list.length === 0 && (
        <div className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
          <p>No rules yet.</p>
          <p className="mt-1">
            Tip: open a transaction and tap <strong>Create rule…</strong> to start from it.
          </p>
        </div>
      )}

      <ol className="space-y-2">
        {list.map((rule, i) => (
          <li
            key={rule.id}
            className={cn(
              'bg-card flex items-stretch overflow-hidden rounded-xl border',
              !rule.isActive && 'opacity-60',
            )}
          >
            <button
              type="button"
              className="hover:bg-accent/60 min-w-0 flex-1 px-3 py-2.5 text-left"
              onClick={() => setEditing({ rule })}
            >
              <RuleSentence rule={rule} tree={tree} />
              <p className="text-muted-foreground mt-1 text-xs">
                {rule.matchCount} transactions
                {!rule.isActive && ' · off'}
              </p>
            </button>
            <div className="flex flex-col border-l">
              <button
                type="button"
                aria-label="Move up"
                className="hover:bg-accent text-muted-foreground flex-1 px-2.5 disabled:opacity-30"
                disabled={i === 0 || reorder.isPending}
                onClick={() => move(i, -1)}
              >
                <ArrowUp className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Move down"
                className="hover:bg-accent text-muted-foreground flex-1 border-t px-2.5 disabled:opacity-30"
                disabled={i === list.length - 1 || reorder.isPending}
                onClick={() => move(i, 1)}
              >
                <ArrowDown className="size-4" />
              </button>
            </div>
          </li>
        ))}
      </ol>

      <RuleSheet
        editing={editing}
        tree={tree}
        onClose={() => setEditing(null)}
        onApplyNow={() => setApplyOpen(true)}
      />
      <ApplyRulesSheet open={applyOpen} onOpenChange={setApplyOpen} tree={tree} />
      <FindTransfersSheet open={transfersOpen} onOpenChange={setTransfersOpen} />
    </div>
  );
}

function RuleSentence({ rule, tree }: { rule: Rule; tree: CategoryTree }) {
  const category = tree.byId.get(rule.categoryId);
  const range = describeRange(rule.amountMinCents, rule.amountMaxCents);
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">
        {FIELD_LABEL[rule.matchField]} {TYPE_LABEL[rule.matchType]}{' '}
      </span>
      <span className="font-medium break-all">“{rule.matchValue}”</span>
      {range && <span className="text-muted-foreground"> · {range}</span>}
      <span className="text-muted-foreground"> → </span>
      <span className="inline-flex items-center gap-1.5 font-medium">
        <CategoryDot colour={category?.colour} />
        {tree.label(rule.categoryId)}
      </span>
    </p>
  );
}

const emptyDraft: Draft = {
  matchField: 'description',
  matchType: 'contains',
  matchValue: '',
  direction: '',
  from: '',
  to: '',
  categoryId: '',
  isActive: true,
};

function toInput(d: Draft): RuleInput | null {
  if (!d.matchValue.trim() || !d.categoryId) return null;
  if (d.matchType === 'regex') {
    try {
      new RegExp(d.matchValue, 'i');
    } catch {
      return null;
    }
  }
  return {
    matchField: d.matchField,
    matchType: d.matchType,
    matchValue: d.matchValue.trim(),
    categoryId: Number(d.categoryId),
    isActive: d.isActive,
    ...toSignedRange(d),
  };
}

function RuleSheet({
  editing,
  tree,
  onClose,
  onApplyNow,
}: {
  editing: Editing | null;
  tree: CategoryTree;
  onClose: () => void;
  onApplyNow: () => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saved, setSaved] = useState(false);
  const rule = editing?.rule ?? null;

  useEffect(() => {
    if (!editing) return;
    setConfirmDelete(false);
    setSaved(false);
    if (editing.rule) {
      const r = editing.rule;
      setDraft({
        matchField: r.matchField,
        matchType: r.matchType,
        matchValue: r.matchValue,
        categoryId: String(r.categoryId),
        isActive: r.isActive,
        ...fromSignedRange(r.amountMinCents, r.amountMaxCents),
      });
    } else {
      setDraft({ ...emptyDraft, ...editing.prefill });
    }
  }, [editing]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const regexError = useMemo(() => {
    if (draft.matchType !== 'regex' || !draft.matchValue) return null;
    try {
      new RegExp(draft.matchValue, 'i');
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }, [draft.matchType, draft.matchValue]);

  const input = toInput(draft);
  const debounced = useDebounced(input, 350);
  const preview = useQuery({
    queryKey: ['rule-preview', debounced],
    queryFn: () => api.previewRule(debounced!),
    enabled: editing !== null && debounced !== null,
    placeholderData: (prev) => prev,
  });

  const save = useMutation({
    mutationFn: () => (rule ? api.updateRule(rule.id, input!) : api.createRule(input!)),
    onSuccess: async () => {
      await invalidateCategorisation(qc);
      setSaved(true);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteRule(rule!.id),
    onSuccess: async () => {
      await invalidateCategorisation(qc);
      onClose();
    },
  });

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      {editing && (
        <SheetContent title={rule ? 'Edit rule' : 'New rule'}>
          {saved ? (
            <div className="grid gap-4">
              <p className="text-sm">
                Rule saved. It will categorise new transactions from the next sync. Apply it to the
                transactions you already have?
              </p>
              <SheetFooter>
                <Button variant="outline" onClick={onClose}>
                  Not now
                </Button>
                <Button
                  onClick={() => {
                    onClose();
                    onApplyNow();
                  }}
                >
                  Preview changes…
                </Button>
              </SheetFooter>
            </div>
          ) : (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (input) save.mutate();
              }}
            >
              <div className="grid grid-cols-2 gap-3">
                <Field label="If" htmlFor="rule-field">
                  <NativeSelect
                    id="rule-field"
                    value={draft.matchField}
                    onChange={(e) => set('matchField', e.target.value as RuleMatchField)}
                  >
                    <option value="description">Description</option>
                    <option value="merchant">Merchant</option>
                    <option value="any">Description or merchant</option>
                  </NativeSelect>
                </Field>
                <Field label="Match" htmlFor="rule-type">
                  <NativeSelect
                    id="rule-type"
                    value={draft.matchType}
                    onChange={(e) => set('matchType', e.target.value as RuleMatchType)}
                  >
                    <option value="contains">contains</option>
                    <option value="equals">is exactly</option>
                    <option value="regex">matches regex</option>
                  </NativeSelect>
                </Field>
              </div>

              <Field
                label="Text"
                htmlFor="rule-value"
                error={regexError}
                hint="Not case-sensitive. Extra spaces are ignored for contains / is exactly."
              >
                <Input
                  id="rule-value"
                  value={draft.matchValue}
                  onChange={(e) => set('matchValue', e.target.value)}
                  maxLength={200}
                  required
                  aria-invalid={regexError ? true : undefined}
                  className={draft.matchType === 'regex' ? 'font-mono' : undefined}
                />
              </Field>

              <Field label="Only for" htmlFor="rule-direction">
                <NativeSelect
                  id="rule-direction"
                  value={draft.direction}
                  onChange={(e) => set('direction', e.target.value as RuleDirection)}
                >
                  <option value="">Any amount</option>
                  <option value="out">Money out</option>
                  <option value="in">Money in</option>
                </NativeSelect>
              </Field>

              {draft.direction && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="From ($)" htmlFor="rule-from">
                    <Input
                      id="rule-from"
                      inputMode="decimal"
                      placeholder="0"
                      value={draft.from}
                      onChange={(e) => set('from', e.target.value)}
                    />
                  </Field>
                  <Field label="To ($)" htmlFor="rule-to">
                    <Input
                      id="rule-to"
                      inputMode="decimal"
                      placeholder="Any"
                      value={draft.to}
                      onChange={(e) => set('to', e.target.value)}
                    />
                  </Field>
                </div>
              )}

              <Field label="Then categorise as" htmlFor="rule-category">
                <CategorySelect
                  id="rule-category"
                  tree={tree}
                  value={draft.categoryId}
                  onChange={(v) => set('categoryId', v)}
                  extraOptions={[{ value: '', label: 'Choose a category…' }]}
                  required
                />
              </Field>

              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary size-4"
                  checked={draft.isActive}
                  onChange={(e) => set('isActive', e.target.checked)}
                />
                Rule is on
              </label>

              <RulePreviewPanel
                enabled={input !== null}
                loading={preview.isFetching}
                data={preview.data}
                error={preview.error?.message}
              />

              {(save.error ?? remove.error) && (
                <p className="text-destructive text-sm">{(save.error ?? remove.error)!.message}</p>
              )}

              <SheetFooter>
                {rule && (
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
                <Button type="submit" disabled={!input || save.isPending}>
                  {save.isPending ? 'Saving…' : 'Save rule'}
                </Button>
              </SheetFooter>
            </form>
          )}
        </SheetContent>
      )}
    </Sheet>
  );
}

function RulePreviewPanel({
  enabled,
  loading,
  data,
  error,
}: {
  enabled: boolean;
  loading: boolean;
  data?: {
    matched: number;
    manual: number;
    alreadyInCategory: number;
    sample: Array<{
      id: number;
      postedOn: string;
      description: string;
      merchant: string | null;
      amountCents: number;
    }>;
  };
  error?: string;
}) {
  if (!enabled) {
    return (
      <p className="text-muted-foreground rounded-lg bg-muted px-3 py-2 text-xs">
        Enter text and a category to preview matches.
      </p>
    );
  }
  if (error) return <p className="text-destructive text-xs">{error}</p>;
  if (!data) return <p className="text-muted-foreground text-xs">Checking matches…</p>;
  return (
    <div
      className={cn('bg-muted rounded-lg px-3 py-2.5 transition-opacity', loading && 'opacity-60')}
      aria-live="polite"
    >
      <p className="text-sm font-medium">
        Matches {data.matched} transaction{data.matched === 1 ? '' : 's'}
      </p>
      {data.matched > 0 && (
        <p className="text-muted-foreground text-xs">
          {data.alreadyInCategory > 0 && `${data.alreadyInCategory} already in this category. `}
          {data.manual > 0 && `${data.manual} set by you will be left alone.`}
        </p>
      )}
      {data.sample.length > 0 && (
        <ul className="mt-2 space-y-1">
          {data.sample.slice(0, 5).map((s) => (
            <li key={s.id} className="flex justify-between gap-3 text-xs">
              <span className="truncate">
                <span className="text-muted-foreground">{dayLabel(s.postedOn)} · </span>
                {s.merchant ?? s.description}
              </span>
              <span className="shrink-0 tabular-nums">{formatSignedCents(s.amountCents)}</span>
            </li>
          ))}
          {data.matched > 5 && (
            <li className="text-muted-foreground text-xs">…and {data.matched - 5} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

function ApplyRulesSheet({
  open,
  onOpenChange,
  tree,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tree: CategoryTree;
}) {
  const qc = useQueryClient();
  const [result, setResult] = useState<ApplyRulesResult | null>(null);

  const dryRun = useQuery({
    queryKey: ['rules-apply-preview'],
    queryFn: () => api.applyRules(true),
    enabled: open,
    gcTime: 0,
    staleTime: 0,
  });
  useEffect(() => {
    if (open) setResult(null);
  }, [open]);

  const apply = useMutation({
    mutationFn: () => api.applyRules(false),
    onSuccess: async (r) => {
      setResult(r);
      await invalidateCategorisation(qc);
    },
  });

  const data = dryRun.data;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title="Apply rules to existing transactions"
        description="Manually categorised transactions are never changed."
      >
        {result ? (
          <div className="grid gap-4">
            <p className="text-sm">
              Done: {result.changed} transaction{result.changed === 1 ? '' : 's'} re-categorised.
            </p>
            <SheetFooter>
              <Button onClick={() => onOpenChange(false)}>Close</Button>
            </SheetFooter>
          </div>
        ) : dryRun.isFetching ? (
          <p className="text-muted-foreground text-sm">Working out what would change…</p>
        ) : dryRun.error ? (
          <p className="text-destructive text-sm">{dryRun.error.message}</p>
        ) : data ? (
          <div className="grid gap-4">
            <p className="text-sm font-medium">
              {data.changed === 0
                ? 'Everything is already up to date.'
                : `${data.changed} of ${data.examined} transactions would change:`}
            </p>
            {data.changes.length > 0 && (
              <ul className="divide-y rounded-lg border text-sm">
                {data.changes.map((c) => (
                  <li key={c.id} className="px-3 py-2">
                    <div className="flex justify-between gap-3">
                      <span className="truncate font-medium">{c.merchant ?? c.description}</span>
                      <span className="shrink-0 tabular-nums">
                        {formatSignedCents(c.amountCents)}
                      </span>
                    </div>
                    <p className="text-muted-foreground text-xs">
                      {tree.label(c.categoryId)} →{' '}
                      <span className="text-foreground">{tree.label(c.toCategoryId)}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {data.changed > data.changes.length && (
              <p className="text-muted-foreground text-xs">
                Showing the first {data.changes.length}.
              </p>
            )}
            {apply.error && <p className="text-destructive text-sm">{apply.error.message}</p>}
            <SheetFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                disabled={data.changed === 0 || apply.isPending}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? 'Applying…' : `Apply ${data.changed} changes`}
              </Button>
            </SheetFooter>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function FindTransfersSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const [done, setDone] = useState<number | null>(null);
  const preview = useQuery({
    queryKey: ['transfers-preview'],
    queryFn: () => api.detectTransfers(true),
    enabled: open,
    gcTime: 0,
    staleTime: 0,
  });
  useEffect(() => {
    if (open) setDone(null);
  }, [open]);
  const apply = useMutation({
    mutationFn: () => api.detectTransfers(false),
    onSuccess: async (r) => {
      setDone(r.pairs.length);
      await invalidateCategorisation(qc);
    },
  });
  const pairs = preview.data?.pairs ?? [];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title="Transfers between your accounts"
        description="Matches money out of one account with the same amount into another within 3 days, so it isn’t counted as spending or income. New syncs do this automatically."
      >
        {done !== null ? (
          <div className="grid gap-4">
            <p className="text-sm">
              Marked {done} pair{done === 1 ? '' : 's'} as transfers.
            </p>
            <SheetFooter>
              <Button onClick={() => onOpenChange(false)}>Close</Button>
            </SheetFooter>
          </div>
        ) : preview.isFetching ? (
          <p className="text-muted-foreground text-sm">Looking for matching pairs…</p>
        ) : preview.error ? (
          <p className="text-destructive text-sm">{preview.error.message}</p>
        ) : (
          <div className="grid gap-4">
            <p className="text-sm font-medium">
              {pairs.length === 0
                ? 'No unmatched transfers found.'
                : `${pairs.length} pair${pairs.length === 1 ? '' : 's'} found:`}
            </p>
            {pairs.length > 0 && (
              <ul className="divide-y rounded-lg border text-sm">
                {pairs.map((p) => (
                  <li key={`${p.outId}-${p.inId}`} className="px-3 py-2">
                    <div className="flex justify-between gap-3">
                      <span className="truncate">
                        {p.outAccount} → {p.inAccount}
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {formatSignedCents(p.amountCents)}
                      </span>
                    </div>
                    <p className="text-muted-foreground text-xs">
                      {dayLabel(p.outDate)}
                      {p.inDate !== p.outDate && ` / ${dayLabel(p.inDate)}`} · {p.description}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {apply.error && <p className="text-destructive text-sm">{apply.error.message}</p>}
            <SheetFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                disabled={pairs.length === 0 || apply.isPending}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? 'Marking…' : `Mark ${pairs.length} as transfers`}
              </Button>
            </SheetFooter>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
