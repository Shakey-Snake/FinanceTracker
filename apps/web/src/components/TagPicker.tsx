import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import type { Tag } from '@finance/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { keys } from '@/lib/queries';
import { cn } from '@/lib/utils';

/** A small coloured pill for a tag. */
export function TagChip({
  tag,
  className,
}: {
  tag: Pick<Tag, 'name' | 'colour'>;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-tight font-medium',
        className,
      )}
      style={{ borderColor: `${tag.colour}66`, backgroundColor: `${tag.colour}1a` }}
    >
      <span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full"
        style={{ background: tag.colour }}
      />
      <span className="truncate">{tag.name}</span>
    </span>
  );
}

/**
 * Toggleable tag chips plus an inline "new tag" box. Creating a tag selects it.
 */
export function TagPicker({
  tags,
  selected,
  onChange,
  idPrefix = 'tag',
}: {
  tags: Tag[];
  selected: number[];
  onChange: (ids: number[]) => void;
  idPrefix?: string;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: (n: string) => api.createTag({ name: n }),
    onSuccess: async (tag) => {
      setName('');
      onChange([...selected, tag.id]);
      await qc.invalidateQueries({ queryKey: keys.tags });
    },
  });

  const toggle = (id: number) =>
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);

  const submit = () => {
    const n = name.trim();
    if (!n) return;
    const existing = tags.find((t) => t.name.toLowerCase() === n.toLowerCase());
    if (existing) {
      if (!selected.includes(existing.id)) onChange([...selected, existing.id]);
      setName('');
    } else {
      create.mutate(n);
    }
  };

  return (
    <div className="grid gap-2">
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tags">
          {tags.map((t) => {
            const on = selected.includes(t.id);
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(t.id)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                  on ? 'font-medium' : 'text-muted-foreground hover:text-foreground',
                )}
                style={on ? { borderColor: t.colour, backgroundColor: `${t.colour}22` } : undefined}
              >
                {on ? (
                  <Check className="size-3" aria-hidden />
                ) : (
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ background: t.colour }}
                  />
                )}
                {t.name}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-2">
        <Input
          id={`${idPrefix}-new`}
          aria-label="New tag name"
          placeholder={tags.length > 0 ? 'Add a new tag' : 'Create your first tag, e.g. Holiday'}
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          className="h-10"
          onClick={submit}
          disabled={!name.trim() || create.isPending}
          aria-label="Add tag"
        >
          <Plus aria-hidden />
        </Button>
      </div>
      {create.error && <p className="text-destructive text-xs">{create.error.message}</p>}
    </div>
  );
}
