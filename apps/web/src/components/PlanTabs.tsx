import { NavLink } from 'react-router';
import { cn } from '@/lib/utils';

const items = [
  { to: '/budgets', label: 'Budgets' },
  { to: '/recurring', label: 'Recurring' },
];

/** Segmented switch between the planning views (budgets, recurring bills & income). */
export function PlanTabs() {
  return (
    <nav aria-label="Plan" className="bg-muted mb-4 grid grid-cols-2 gap-1 rounded-lg p-1">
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
