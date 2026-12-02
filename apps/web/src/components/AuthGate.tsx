import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Wallet } from 'lucide-react';
import type { AuthStatus } from '@finance/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiError, AUTH_REQUIRED_EVENT } from '@/lib/api';
import { keys } from '@/lib/queries';

/** Shows the PIN screen until there's a session; re-checks whenever an API call gets a 401. */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: keys.auth,
    queryFn: api.authStatus,
    staleTime: 60_000,
    retry: false,
  });

  useEffect(() => {
    const onAuthRequired = () => void qc.invalidateQueries({ queryKey: keys.auth });
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  }, [qc]);

  if (status.isPending) {
    return <Shell>{null}</Shell>;
  }
  if (status.isError) {
    return (
      <Shell>
        <p role="alert" className="text-destructive text-center text-sm">
          Can’t reach the server. Is the PC on and the app running?
        </p>
        <Button variant="outline" className="mt-4 w-full" onClick={() => status.refetch()}>
          Try again
        </Button>
      </Shell>
    );
  }
  if (!status.data.authenticated) return <LoginScreen status={status.data} />;
  return <>{children}</>;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6 py-10">
      <div className="mb-8 flex flex-col items-center gap-3">
        <div className="bg-primary text-primary-foreground grid size-14 place-items-center rounded-2xl">
          <Wallet className="size-7" aria-hidden />
        </div>
        <h1 className="text-xl font-semibold">Finance Tracker</h1>
      </div>
      {children}
    </div>
  );
}

function useCountdown(until: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.ceil((Date.parse(until) - now) / 1000)) : 0;
}

function LoginScreen({ status }: { status: AuthStatus }) {
  const qc = useQueryClient();
  const [pin, setPin] = useState('');
  const [lockedUntil, setLockedUntil] = useState(status.lockedUntil);
  const secondsLeft = useCountdown(lockedUntil);

  const login = useMutation({
    mutationFn: () => api.login(pin),
    onSuccess: async () => {
      setPin('');
      // Start clean: drop anything cached under the previous (signed-out) state.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.auth[0] });
      await qc.invalidateQueries({ queryKey: keys.auth });
    },
    onError: (err) => {
      setPin('');
      if (err instanceof ApiError) {
        const until = (err.body as { lockedUntil?: string | null } | undefined)?.lockedUntil;
        if (until) setLockedUntil(until);
      }
    },
  });

  if (!status.pinSet) {
    return (
      <Shell>
        <div className="bg-card rounded-xl border p-5 text-sm">
          <p className="font-medium">Set a PIN to finish setting up</p>
          <p className="text-muted-foreground mt-2">
            On the PC running the app, open a terminal in the project folder and run:
          </p>
          <pre className="bg-muted mt-3 rounded-md px-3 py-2 font-mono text-xs">
            npm run set-pin
          </pre>
          <Button
            variant="outline"
            className="mt-4 w-full"
            onClick={() => qc.invalidateQueries({ queryKey: keys.auth })}
          >
            I’ve set it
          </Button>
        </div>
      </Shell>
    );
  }

  const locked = secondsLeft > 0;
  const error =
    login.error instanceof ApiError && !locked
      ? login.error.status === 401
        ? 'Wrong PIN. Try again.'
        : login.error.message
      : null;

  return (
    <Shell>
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin.length >= 6) login.mutate();
        }}
      >
        <label htmlFor="pin" className="text-muted-foreground text-center text-sm">
          Enter your PIN
        </label>
        <Input
          id="pin"
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="current-password"
          autoFocus
          maxLength={12}
          disabled={locked || login.isPending}
          className="h-14 text-center font-mono text-2xl tracking-[0.5em]"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          aria-invalid={error ? true : undefined}
          aria-describedby="pin-help"
        />
        <p
          id="pin-help"
          role={error || locked ? 'alert' : undefined}
          className="min-h-5 text-center text-sm"
        >
          {locked ? (
            <span className="text-amber-600 dark:text-amber-400">
              <Lock className="mr-1 inline size-3.5" aria-hidden />
              Too many attempts. Try again in {formatWait(secondsLeft)}.
            </span>
          ) : error ? (
            <span className="text-destructive">{error}</span>
          ) : null}
        </p>
        <Button
          type="submit"
          className="h-11"
          disabled={locked || pin.length < 6 || login.isPending}
        >
          {login.isPending ? 'Checking…' : 'Unlock'}
        </Button>
      </form>
    </Shell>
  );
}

function formatWait(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}
