import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Link } from 'react-router';
import type { Tag } from '@finance/shared';
import { TagChip } from '@/components/TagPicker';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Sheet, SheetContent, SheetFooter } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { invalidateCategorisation, useTags } from '@/lib/queries';

const PALETTE = ['#0ea5e9', '#f97316', '#16a34a', '#a855f7', '#e11d48', '#ca8a04', '#64748b'];

type Editing = { tag: Tag | null };

/** Tags are free-form labels that cut across categories (a trip, a project, tax-deductible…). */
export function TagsSection() {
  const { tags, isPending } = useTags();
  const [editing, setEditing] = useState<Editing | null>(null);

  return (
    <section aria-label="Tags" className="mt-8">
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Tags</h2>
        <Button variant="ghost" size="sm" onClick={() => setEditing({ tag: null })}>
          <Plus aria-hidden />
          New tag
        </Button>
      </div>
      {!isPending && tags.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border border-dashed p-4 text-center text-sm">
          Tags label transactions across categories, like a trip or “tax deductible”. Add them here
          or from any transaction.
        </p>
      ) : (
        <ul className="bg-card divide-y overflow-hidden rounded-xl border">
          {tags.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setEditing({ tag: t })}
                className="hover:bg-accent/60 flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left"
              >
                <TagChip tag={t} className="text-xs" />
                <span className="text-muted-foreground text-xs tabular-nums">
                  {t.transactionCount}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <TagSheet editing={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function TagSheet({ editing, onClose }: { editing: Editing | null; onClose: () => void }) {
  const qc = useQueryClient();
  const tag = editing?.tag ?? null;
  const [name, setName] = useState('');
  const [colour, setColour] = useState(PALETTE[0]!);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!editing) return;
    setName(editing.tag?.name ?? '');
    setColour(editing.tag?.colour ?? PALETTE[0]!);
    setConfirmDelete(false);
  }, [editing]);

  const done = async () => {
    await invalidateCategorisation(qc);
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      tag
        ? api.updateTag(tag.id, { name: name.trim(), colour })
        : api.createTag({ name: name.trim(), colour }),
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api.deleteTag(tag!.id), onSuccess: done });
  const error = save.error ?? remove.error;

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      {editing && (
        <SheetContent title={tag ? 'Edit tag' : 'New tag'}>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label="Name" htmlFor="tag-name">
              <Input
                id="tag-name"
                value={name}
                maxLength={40}
                required
                autoFocus={!tag}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field label="Colour" htmlFor="tag-colour">
              <div className="flex flex-wrap items-center gap-2">
                {PALETTE.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Colour ${c}`}
                    aria-pressed={colour === c}
                    onClick={() => setColour(c)}
                    className="size-7 rounded-full border-2 border-transparent aria-pressed:border-foreground"
                    style={{ background: c }}
                  />
                ))}
                <Input
                  id="tag-colour"
                  type="color"
                  className="h-8 w-12 p-1"
                  value={colour}
                  onChange={(e) => setColour(e.target.value)}
                />
              </div>
            </Field>

            {error && <p className="text-destructive text-sm">{error.message}</p>}

            <SheetFooter>
              {tag && (
                <Button asChild variant="outline">
                  <Link to={`/transactions?tagId=${tag.id}`} onClick={onClose}>
                    View {tag.transactionCount} transactions
                  </Link>
                </Button>
              )}
              <Button type="submit" disabled={save.isPending || !name.trim()}>
                {save.isPending ? 'Saving…' : tag ? 'Save' : 'Create'}
              </Button>
            </SheetFooter>
          </form>

          {tag && (
            <div className="mt-6 flex items-center justify-between gap-3 border-t pt-5">
              <p className="text-muted-foreground text-xs">
                Removes “{tag.name}” from {tag.transactionCount} transactions. The transactions
                themselves are kept.
              </p>
              <Button
                variant={confirmDelete ? 'destructive' : 'outline'}
                className={confirmDelete ? 'shrink-0' : 'text-destructive shrink-0'}
                disabled={remove.isPending}
                onClick={() => (confirmDelete ? remove.mutate() : setConfirmDelete(true))}
              >
                {confirmDelete ? 'Confirm delete' : 'Delete'}
              </Button>
            </div>
          )}
        </SheetContent>
      )}
    </Sheet>
  );
}
