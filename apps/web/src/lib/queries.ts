import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { Category, Tag } from '@finance/shared';
import { useMemo } from 'react';
import { api } from './api';

export const keys = {
  accounts: ['accounts'] as const,
  categories: ['categories'] as const,
  rules: ['rules'] as const,
  tags: ['tags'] as const,
  budgets: ['budgets'] as const,
  dashboard: ['dashboard'] as const,
  auth: ['auth'] as const,
  account: ['account'] as const,
  recurring: ['recurring'] as const,
  forecast: ['forecast'] as const,
  networth: ['networth'] as const,
  reports: ['reports'] as const,
  push: ['push'] as const,
  transactions: ['transactions'] as const,
  syncStatus: ['sync-status'] as const,
};

/** After anything that can change categorisation, refresh every view that shows it. */
export function invalidateCategorisation(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.transactions }),
    qc.invalidateQueries({ queryKey: keys.categories }),
    qc.invalidateQueries({ queryKey: keys.rules }),
    qc.invalidateQueries({ queryKey: keys.tags }),
    qc.invalidateQueries({ queryKey: keys.budgets }),
    qc.invalidateQueries({ queryKey: keys.dashboard }),
    qc.invalidateQueries({ queryKey: keys.recurring }),
    qc.invalidateQueries({ queryKey: keys.forecast }),
    qc.invalidateQueries({ queryKey: keys.reports }),
  ]);
}

export function useAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: api.accounts });
}

export function useTags() {
  const query = useQuery({ queryKey: keys.tags, queryFn: api.tags });
  const byId = useMemo(
    () => new Map<number, Tag>((query.data ?? []).map((t) => [t.id, t])),
    [query.data],
  );
  return { ...query, tags: query.data ?? [], byId };
}

export function useRules() {
  return useQuery({ queryKey: keys.rules, queryFn: api.rules });
}

export interface CategoryTree {
  list: Category[];
  byId: Map<number, Category>;
  /** Top-level categories, each with its children, in display order. */
  groups: Array<{ parent: Category; children: Category[] }>;
  /** "Parent › Child" or "Parent". */
  label: (id: number | null) => string;
}

export function useCategories() {
  const query = useQuery({ queryKey: keys.categories, queryFn: api.categories });
  const tree = useMemo<CategoryTree>(() => buildTree(query.data ?? []), [query.data]);
  return { ...query, tree };
}

export function buildTree(list: Category[]): CategoryTree {
  const byId = new Map(list.map((c) => [c.id, c]));
  const groups = list
    .filter((c) => c.parentId === null)
    .map((parent) => ({ parent, children: list.filter((c) => c.parentId === parent.id) }));
  const label = (id: number | null) => {
    if (id === null) return 'Uncategorised';
    const c = byId.get(id);
    if (!c) return 'Unknown';
    const p = c.parentId !== null ? byId.get(c.parentId) : undefined;
    return p ? `${p.name} › ${c.name}` : c.name;
  };
  return { list, byId, groups, label };
}
