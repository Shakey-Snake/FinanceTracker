import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Wand2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { Transaction } from '@finance/shared';
import { CategorySelect } from '@/components/CategorySelect';
import { TagPicker } from '@/components/TagPicker';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { dayLabel, formatCents, formatSignedCents } from '@/lib/format';
import { invalidateCategorisation, useTags, type CategoryTree } from '@/lib/queries';

const AUTO = 'auto';

const sameSet = (a: number[], b: number[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

const sourceLabel: Record<string, string> = {
  manual: 'Set by you',
  rule: 'Set by a rule',
  akahu: 'Suggested by Akahu',
};

export function TransactionEditSheet({
  transaction: t,
  tree,
  onClose,
}: {
  transaction: Transaction | null;
  tree: CategoryTree;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [category, setCategory] = useState(AUTO);
  const [notes, setNotes] = useState('');
  const [isTransfer, setIsTransfer] = useState(false);
  const [tagIds, setTagIds] = useState<number[]>([]);
  const { tags } = useTags();
  const pair = useQuery({
    queryKey: ['transaction', t?.transferPairId],
    queryFn: () => api.transaction(t!.transferPairId!),
    enabled: !!t?.transferPairId,
  });

  useEffect(() => {
    if (!t) return;
    setCategory(
      t.categorySource === 'manual' && t.categoryId !== null ? String(t.categoryId) : AUTO,
    );
    setNotes(t.notes ?? '');
    setIsTransfer(t.isTransfer);
    setTagIds(t.tagIds);
  }, [t]);

  const save = useMutation({
    mutationFn: () => {
      if (!t) throw new Error('No transaction');
      const wasManual = t.categorySource === 'manual';
      const categoryId = category === AUTO ? (wasManual ? null : undefined) : Number(category);
      return api.updateTransaction(t.id, {
        categoryId,
        notes: notes.trim() === (t.notes ?? '') ? undefined : notes,
        isTransfer: isTransfer === t.isTransfer ? undefined : isTransfer,
        tagIds: sameSet(tagIds, t.tagIds) ? undefined : tagIds,
      });
    },
    onSuccess: async () => {
      await invalidateCategorisation(qc);
      onClose();
    },
  });

  const createRule = () => {
    if (!t) return;
    const params = new URLSearchParams({
      new: '1',
      field: t.merchant ? 'merchant' : 'description',
      value: t.merchant ?? t.description,
      direction: t.amountCents < 0 ? 'out' : 'in',
    });
    const chosen = category !== AUTO ? category : t.categoryId !== null ? String(t.categoryId) : '';
    if (chosen) params.set('categoryId', chosen);
    navigate(`/rules?${params}`);
  };

  const autoLabel =
    t && t.categorySource !== 'manual' && t.categoryId !== null
      ? `Automatic (${tree.label(t.categoryId)})`
      : 'Automatic (rules / Akahu)';

  return (
    <Sheet open={t !== null} onOpenChange={(open) => !open && onClose()}>
      {t && (
        <SheetContent title={t.merchant ?? t.description} description={dayLabel(t.postedOn)}>
          <div className="mb-5 flex items-baseline justify-between gap-3">
            <span
              className={
                t.amountCents > 0
                  ? 'text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400'
                  : 'text-2xl font-semibold tabular-nums'
              }
            >
              {formatSignedCents(t.amountCents)}
            </span>
            {t.isPending && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                Pending
              </span>
            )}
          </div>

          <dl className="text-muted-foreground mb-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt>Description</dt>
            <dd className="text-foreground break-words">{t.description}</dd>
            <dt>Account</dt>
            <dd className="text-foreground">{t.accountName}</dd>
            {t.balanceAfterCents !== null && (
              <>
                <dt>Balance after</dt>
                <dd className="text-foreground tabular-nums">{formatCents(t.balanceAfterCents)}</dd>
              </>
            )}
            {t.akahuCategory && (
              <>
                <dt>Akahu category</dt>
                <dd className="text-foreground">{t.akahuCategory}</dd>
              </>
            )}
          </dl>

          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field
              label="Category"
              htmlFor="txn-category"
              hint={
                t.isPending && category !== AUTO
                  ? 'Pending transactions are replaced when they settle, so this choice may not stick.'
                  : t.categorySource
                    ? `Currently: ${sourceLabel[t.categorySource]}`
                    : undefined
              }
            >
              <CategorySelect
                id="txn-category"
                tree={tree}
                value={category}
                onChange={setCategory}
                extraOptions={[{ value: AUTO, label: autoLabel }]}
              />
            </Field>

            <Field label="Notes" htmlFor="txn-notes">
              <Textarea
                id="txn-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={1000}
                placeholder="Add a note"
              />
            </Field>

            <div className="grid gap-1.5">
              <span className="text-sm font-medium">Tags</span>
              <TagPicker tags={tags} selected={tagIds} onChange={setTagIds} idPrefix="txn-tag" />
              {t.isPending && tagIds.length > 0 && (
                <p className="text-muted-foreground text-xs">
                  Tags on a pending transaction are lost when it settles.
                </p>
              )}
            </div>

            <label className="flex items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-primary size-4"
                checked={isTransfer}
                onChange={(e) => setIsTransfer(e.target.checked)}
              />
              Transfer between my accounts (not spending)
            </label>
            {t.transferPairId !== null && pair.data && (
              <p className="text-muted-foreground -mt-2 flex items-start gap-2 text-xs">
                <ArrowLeftRight className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  {t.transferSource === 'auto' ? 'Matched automatically with' : 'Paired with'}{' '}
                  {formatSignedCents(pair.data.amountCents)} in {pair.data.accountName} on{' '}
                  {dayLabel(pair.data.postedOn)}. Untick to un-pair both.
                </span>
              </p>
            )}

            {save.error && <p className="text-destructive text-sm">{save.error.message}</p>}

            <SheetFooter>
              <Button type="button" variant="outline" onClick={createRule}>
                <Wand2 aria-hidden />
                Create rule…
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      )}
    </Sheet>
  );
}
