import { useQuery } from '@tanstack/react-query';
import { Activity, Database, KeyRound, RefreshCw, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AccountsCard } from '@/components/AccountsCard';
import { SyncCard } from '@/components/SyncCard';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

function StatusRow({
  icon: Icon,
  label,
  value,
  ok,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  ok: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="flex items-center gap-2.5 text-sm">
        <Icon className="text-muted-foreground size-4" aria-hidden />
        {label}
      </div>
      <span
        className={cn(
          'rounded-full px-2.5 py-0.5 text-xs font-medium',
          ok
            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
        )}
      >
        {value}
      </span>
    </div>
  );
}

export default function App() {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });

  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col gap-6 px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-8">
      <header className="flex items-center gap-3">
        <div className="bg-primary text-primary-foreground grid size-10 place-items-center rounded-xl">
          <Wallet className="size-5" aria-hidden />
        </div>
        <div>
          <h1 className="text-lg font-semibold leading-tight">Finance Tracker</h1>
          <p className="text-muted-foreground text-sm">Phase 1 · Akahu sync</p>
        </div>
      </header>

      <SyncCard />
      <AccountsCard />

      <Card>
        <CardHeader>
          <CardTitle>Server status</CardTitle>
          <CardDescription>Live from GET /api/health</CardDescription>
        </CardHeader>
        <CardContent>
          {health.isPending && <p className="text-muted-foreground text-sm">Checking…</p>}

          {health.isError && (
            <p role="alert" className="text-destructive text-sm">
              Can’t reach the server. Is it running on port 3000?
            </p>
          )}

          {health.data && (
            <div className="divide-y">
              <StatusRow
                icon={Activity}
                label="API"
                value={health.data.status}
                ok={health.data.status === 'ok'}
              />
              <StatusRow
                icon={Database}
                label="Database"
                value={health.data.database}
                ok={health.data.database === 'ok'}
              />
              <StatusRow
                icon={KeyRound}
                label="Akahu tokens"
                value={health.data.akahuConfigured ? 'configured' : 'not set'}
                ok={health.data.akahuConfigured}
              />
              <p className="text-muted-foreground pt-3 text-xs">
                v{health.data.version} · up {Math.round(health.data.uptimeSeconds)}s
              </p>
            </div>
          )}

          <Button
            variant="outline"
            className="mt-4 w-full"
            onClick={() => health.refetch()}
            disabled={health.isFetching}
          >
            <RefreshCw className={cn(health.isFetching && 'animate-spin')} aria-hidden />
            Refresh
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
