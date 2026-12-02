import { cn } from '@/lib/utils';

/**
 * Budget progress bar. `value` is spent/available (1 = fully used). `marker` (0..1) draws the
 * "expected by today" pace line.
 */
export function BudgetBar({
  value,
  marker,
  label,
  className,
}: {
  value: number;
  marker?: number;
  label: string;
  className?: string;
}) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const tone = value > 1 ? 'bg-destructive' : value >= 0.85 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      className={cn('bg-muted relative h-2 w-full overflow-hidden rounded-full', className)}
    >
      <div
        className={cn('h-full rounded-full transition-[width]', tone)}
        style={{ width: `${pct}%` }}
      />
      {marker !== undefined && marker > 0 && marker < 1 && (
        <div
          aria-hidden
          className="bg-foreground/50 absolute top-0 h-full w-0.5"
          style={{ left: `${marker * 100}%` }}
        />
      )}
    </div>
  );
}
