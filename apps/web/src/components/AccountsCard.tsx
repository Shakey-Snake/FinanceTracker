import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/format';

export function AccountsCard() {
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: api.accounts });
  const visible = accounts.data?.filter((a) => !a.isHidden) ?? [];
  const nzdTotal = visible
    .filter((a) => a.currency === 'NZD' && a.balanceCents !== null)
    .reduce((sum, a) => sum + (a.balanceCents ?? 0), 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts</CardTitle>
        <CardDescription>
          {visible.length > 0 ? `Net position ${formatCents(nzdTotal)}` : 'No accounts synced yet'}
        </CardDescription>
      </CardHeader>
      {visible.length > 0 && (
        <CardContent>
          <ul className="divide-y">
            {visible.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{a.name}</p>
                  <p className="text-muted-foreground truncate text-xs">
                    {a.institution} · {a.transactionCount} transactions
                  </p>
                </div>
                <span
                  className={
                    (a.balanceCents ?? 0) < 0
                      ? 'text-destructive text-sm font-medium tabular-nums'
                      : 'text-sm font-medium tabular-nums'
                  }
                >
                  {formatCents(a.balanceCents, a.currency)}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}
