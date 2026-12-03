import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, ApiError } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { cn } from '@/lib/utils';

export function SyncCard() {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ['sync-status'],
    queryFn: api.syncStatus,
    refetchInterval: (q) => (q.state.data?.running ? 2_000 : 60_000),
  });

  const sync = useMutation({
    mutationFn: () => api.sync(false),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['sync-status'] });
      void qc.invalidateQueries({ queryKey: ['accounts'] });
    },
  });

  const s = status.data;
  const last = s?.recent[0];
  const busy = sync.isPending || !!s?.running;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Akahu sync</CardTitle>
        <CardDescription>
          Last successful sync: {timeAgo(s?.lastSuccessAt ?? null)}
          {s?.schedule ? ' · scheduled' : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {s && !s.configured && (
          <p className="text-muted-foreground text-sm">
            Connect your Akahu account in{' '}
            <Link to="/settings" className="text-primary underline-offset-4 hover:underline">
              Manage → Settings
            </Link>{' '}
            to see your bank accounts.
          </p>
        )}

        {s?.needsReconnect && (
          <div
            role="alert"
            className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Akahu rejected the connection. Reconnect ASB at my.akahu.nz or check your tokens, then
              sync again.
            </span>
          </div>
        )}

        {last && last.status !== 'running' && (
          <p
            className={cn(
              'text-sm',
              last.status === 'error' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            {last.status === 'success'
              ? `${last.kind === 'backfill' ? 'Backfill' : 'Sync'} ${timeAgo(last.finishedAt)}: ${last.added} new, ${last.updated} updated, ${last.removed} removed, ${last.pending} pending`
              : `Last sync failed: ${last.error}`}
          </p>
        )}

        {sync.error instanceof ApiError && sync.error.status !== 502 && (
          <p className="text-destructive text-sm">{sync.error.message}</p>
        )}

        <Button className="w-full" onClick={() => sync.mutate()} disabled={busy || !s?.configured}>
          <RefreshCw className={cn(busy && 'animate-spin')} aria-hidden />
          {busy ? 'Syncing…' : 'Sync now'}
        </Button>
      </CardContent>
    </Card>
  );
}
