import type * as React from 'react';
import { NativeSelect } from '@/components/ui/input';
import type { CategoryTree } from '@/lib/queries';
import { cn } from '@/lib/utils';

/**
 * Category picker grouped by top-level category. Value is a category id as a string, or one
 * of the extra options' values (e.g. "" for none / "auto").
 */
export function CategorySelect({
  tree,
  value,
  onChange,
  extraOptions = [],
  topLevelOnly = false,
  excludeId,
  ...props
}: Omit<React.ComponentProps<'select'>, 'onChange' | 'value'> & {
  tree: CategoryTree;
  value: string;
  onChange: (value: string) => void;
  extraOptions?: Array<{ value: string; label: string }>;
  topLevelOnly?: boolean;
  excludeId?: number;
}) {
  return (
    <NativeSelect value={value} onChange={(e) => onChange(e.target.value)} {...props}>
      {extraOptions.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
      {topLevelOnly
        ? tree.groups
            .filter((g) => g.parent.id !== excludeId)
            .map((g) => (
              <option key={g.parent.id} value={g.parent.id}>
                {g.parent.name}
              </option>
            ))
        : tree.groups.map((g) => (
            <optgroup key={g.parent.id} label={g.parent.name}>
              {g.parent.id !== excludeId && (
                <option value={g.parent.id}>{g.parent.name} (general)</option>
              )}
              {g.children
                .filter((c) => c.id !== excludeId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </optgroup>
          ))}
    </NativeSelect>
  );
}

export function CategoryDot({ colour, className }: { colour?: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2.5 shrink-0 rounded-full', className)}
      style={{ backgroundColor: colour ?? 'var(--muted-foreground)' }}
    />
  );
}
