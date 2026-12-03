import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import { Link } from 'react-router';
import type { Category, CategoryType } from '@finance/shared';
import { PageHeader } from '@/components/Layout';
import { ManageTabs } from '@/components/PlanTabs';
import { CategoryDot, CategorySelect } from '@/components/CategorySelect';
import { TagsSection } from '@/components/TagsSection';
import { Button } from '@/components/ui/button';
import { Field, Input, NativeSelect } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { invalidateCategorisation, useCategories, type CategoryTree } from '@/lib/queries';

const TYPE_LABELS: Record<CategoryType, string> = {
  expense: 'Expenses',
  income: 'Income',
  transfer: 'Transfers',
};

type Editing = { mode: 'new'; parentId: number | null } | { mode: 'edit'; category: Category };

export function CategoriesPage() {
  const { tree, isPending, isError, error } = useCategories();
  const [editing, setEditing] = useState<Editing | null>(null);

  return (
    <div>
      <PageHeader
        title="Categories"
        subtitle={`${tree.list.length} categories`}
        actions={
          <Button size="sm" onClick={() => setEditing({ mode: 'new', parentId: null })}>
            <Plus aria-hidden />
            New
          </Button>
        }
      />
      <ManageTabs />

      {isPending && <p className="text-muted-foreground py-8 text-center text-sm">Loading…</p>}
      {isError && <p className="text-destructive text-sm">{error.message}</p>}

      <div className="space-y-6">
        {(['expense', 'income', 'transfer'] as const).map((type) => {
          const groups = tree.groups.filter((g) => g.parent.type === type);
          if (groups.length === 0) return null;
          return (
            <section key={type} aria-label={TYPE_LABELS[type]}>
              <h2 className="text-muted-foreground mb-2 px-1 text-xs font-medium tracking-wide uppercase">
                {TYPE_LABELS[type]}
              </h2>
              <div className="space-y-3">
                {groups.map(({ parent, children }) => (
                  <ul
                    key={parent.id}
                    className="bg-card divide-y overflow-hidden rounded-xl border"
                  >
                    <CategoryRow
                      category={parent}
                      bold
                      onClick={() => setEditing({ mode: 'edit', category: parent })}
                    />
                    {children.map((c) => (
                      <CategoryRow
                        key={c.id}
                        category={c}
                        indent
                        onClick={() => setEditing({ mode: 'edit', category: c })}
                      />
                    ))}
                    <li>
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground flex w-full items-center gap-2 py-2 pr-3 pl-9 text-left text-xs"
                        onClick={() => setEditing({ mode: 'new', parentId: parent.id })}
                      >
                        <Plus className="size-3.5" aria-hidden />
                        Add to {parent.name}
                      </button>
                    </li>
                  </ul>
                ))}
              </div>
            </section>
          );
        })}
      </div>

      <TagsSection />

      <CategorySheet editing={editing} tree={tree} onClose={() => setEditing(null)} />
    </div>
  );
}

function CategoryRow({
  category: c,
  bold,
  indent,
  onClick,
}: {
  category: Category;
  bold?: boolean;
  indent?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="hover:bg-accent/60 flex w-full items-center gap-3 px-3 py-2.5 text-left"
      >
        <CategoryDot colour={c.colour} className={indent ? 'ml-6' : undefined} />
        <span className={bold ? 'flex-1 text-sm font-medium' : 'flex-1 text-sm'}>{c.name}</span>
        {c.transactionCount > 0 && (
          <span className="text-muted-foreground text-xs tabular-nums">{c.transactionCount}</span>
        )}
        <ChevronRight className="text-muted-foreground size-4" aria-hidden />
      </button>
    </li>
  );
}

function CategorySheet({
  editing,
  tree,
  onClose,
}: {
  editing: Editing | null;
  tree: CategoryTree;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const existing = editing?.mode === 'edit' ? editing.category : null;
  const hasChildren = existing ? tree.list.some((c) => c.parentId === existing.id) : false;

  const [name, setName] = useState('');
  const [parentId, setParentId] = useState('');
  const [type, setType] = useState<CategoryType>('expense');
  const [colour, setColour] = useState('#64748b');
  const [mergeTarget, setMergeTarget] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'merge' | null>(null);

  useEffect(() => {
    if (!editing) return;
    setConfirm(null);
    setMergeTarget('');
    if (editing.mode === 'edit') {
      const c = editing.category;
      setName(c.name);
      setParentId(c.parentId === null ? '' : String(c.parentId));
      setType(c.type);
      setColour(c.colour);
    } else {
      const parent = editing.parentId !== null ? tree.byId.get(editing.parentId) : undefined;
      setName('');
      setParentId(editing.parentId === null ? '' : String(editing.parentId));
      setType(parent?.type ?? 'expense');
      setColour(parent?.colour ?? '#64748b');
    }
  }, [editing, tree.byId]);

  const done = async () => {
    await invalidateCategorisation(qc);
    onClose();
  };

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        parentId: parentId === '' ? null : Number(parentId),
        type,
        colour,
      };
      return existing ? api.updateCategory(existing.id, body) : api.createCategory(body);
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteCategory(existing!.id),
    onSuccess: done,
  });
  const merge = useMutation({
    mutationFn: () => api.mergeCategory(existing!.id, Number(mergeTarget)),
    onSuccess: done,
  });

  const error = save.error ?? remove.error ?? merge.error;
  const isTopLevel = parentId === '';

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      {editing && (
        <SheetContent title={existing ? 'Edit category' : 'New category'}>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label="Name" htmlFor="cat-name">
              <Input
                id="cat-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                required
                autoFocus={!existing}
              />
            </Field>

            <Field
              label="Parent"
              htmlFor="cat-parent"
              hint={hasChildren ? 'Has sub-categories, so it must stay top-level.' : undefined}
            >
              <CategorySelect
                id="cat-parent"
                tree={tree}
                topLevelOnly
                excludeId={existing?.id}
                value={parentId}
                onChange={(v) => {
                  setParentId(v);
                  const p = v ? tree.byId.get(Number(v)) : undefined;
                  if (p) setType(p.type);
                }}
                disabled={hasChildren}
                extraOptions={[{ value: '', label: 'None (top-level)' }]}
              />
            </Field>

            <div className="grid grid-cols-[1fr_auto] gap-3">
              <Field
                label="Type"
                htmlFor="cat-type"
                hint={!isTopLevel ? 'Inherited from the parent.' : undefined}
              >
                <NativeSelect
                  id="cat-type"
                  value={type}
                  disabled={!isTopLevel}
                  onChange={(e) => setType(e.target.value as CategoryType)}
                >
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                  <option value="transfer">Transfer</option>
                </NativeSelect>
              </Field>
              <Field label="Colour" htmlFor="cat-colour">
                <Input
                  id="cat-colour"
                  type="color"
                  className="w-16 p-1"
                  value={colour}
                  onChange={(e) => setColour(e.target.value)}
                />
              </Field>
            </div>

            {error && <p className="text-destructive text-sm">{error.message}</p>}

            <SheetFooter>
              {existing && (
                <Button asChild variant="outline">
                  <Link to={`/transactions?categoryId=${existing.id}`} onClick={onClose}>
                    View {existing.transactionCount} transactions
                  </Link>
                </Button>
              )}
              <Button type="submit" disabled={save.isPending || !name.trim()}>
                {save.isPending ? 'Saving…' : existing ? 'Save' : 'Create'}
              </Button>
            </SheetFooter>
          </form>

          {existing && (
            <div className="mt-6 grid gap-4 border-t pt-5">
              <div className="grid gap-2">
                <p className="text-sm font-medium">Merge into another category</p>
                <p className="text-muted-foreground text-xs">
                  Moves its {existing.transactionCount} transactions, {existing.ruleCount} rules
                  {hasChildren ? ' and sub-categories' : ''}, then deletes “{existing.name}”.
                </p>
                <div className="flex gap-2">
                  <CategorySelect
                    aria-label="Merge target"
                    tree={tree}
                    topLevelOnly={hasChildren}
                    excludeId={existing.id}
                    value={mergeTarget}
                    onChange={(v) => {
                      setMergeTarget(v);
                      setConfirm(null);
                    }}
                    extraOptions={[{ value: '', label: 'Choose…' }]}
                  />
                  <Button
                    variant={confirm === 'merge' ? 'destructive' : 'outline'}
                    disabled={!mergeTarget || merge.isPending}
                    onClick={() => (confirm === 'merge' ? merge.mutate() : setConfirm('merge'))}
                  >
                    {confirm === 'merge' ? 'Confirm' : 'Merge'}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <p className="text-muted-foreground text-xs">
                  {hasChildren
                    ? 'Delete or move its sub-categories before deleting it.'
                    : `Deleting leaves its ${existing.transactionCount} transactions uncategorised and removes its ${existing.ruleCount} rules.`}
                </p>
                <Button
                  variant={confirm === 'delete' ? 'destructive' : 'outline'}
                  className="text-destructive shrink-0 data-[confirm=true]:text-white"
                  data-confirm={confirm === 'delete'}
                  disabled={hasChildren || remove.isPending}
                  onClick={() => (confirm === 'delete' ? remove.mutate() : setConfirm('delete'))}
                >
                  {confirm === 'delete' ? 'Confirm delete' : 'Delete'}
                </Button>
              </div>
            </div>
          )}
        </SheetContent>
      )}
    </Sheet>
  );
}
