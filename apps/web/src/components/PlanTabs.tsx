import { NavLink } from 'react-router';
import { cn } from '@/lib/utils';

function Segmented({
  label,
  items,
}: {
  label: string;
  items: Array<{ to: string; label: string }>;
}) {
  return (
    <nav
      aria-label={label}
      className="bg-muted mb-4 grid gap-1 rounded-lg p-1"
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((i) => (
        <NavLink
          key={i.to}
          to={i.to}
          end
          className={({ isActive }) =>
            cn(
              'rounded-md py-1.5 text-center text-sm font-medium transition-colors',
              isActive
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )
          }
        >
          {i.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Planning views: budgets, recurring bills & income, balance forecast. */
export function PlanTabs() {
  return (
    <Segmented
      label="Plan"
      items={[
        { to: '/budgets', label: 'Budgets' },
        { to: '/recurring', label: 'Recurring' },
        { to: '/forecast', label: 'Forecast' },
      ]}
    />
  );
}

/** Set-up views: categories (and tags), rules, settings. */
export function ManageTabs() {
  return (
    <Segmented
      label="Manage"
      items={[
        { to: '/categories', label: 'Categories & tags' },
        { to: '/rules', label: 'Rules' },
        { to: '/settings', label: 'Settings' },
      ]}
    />
  );
}
