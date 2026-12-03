import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, LogOut } from 'lucide-react';
import { akahuTokensSchema, type AccountInfo } from '@finance/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { keys } from '@/lib/queries';
import { useSignOut } from '@/lib/use-sign-out';

/**
 * Who's signed in, and their own Akahu connection. Hidden when the server has sign-in turned
 * off (the account endpoint isn't there).
 */
export function AccountCard() {
  const account = useQuery({ queryKey: keys.account, queryFn: api.account, retry: false });
  const signOut = useSignOut();
  if (!account.data) return null;
  const me = account.data;

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Account</CardTitle>
        <CardDescription>
          Signed in as <span className="text-foreground font-medium">{me.name}</span>. Your finances
          are separate from everyone else who uses this app.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 px-4">
        <AkahuConnection account={me} />
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            <LogOut aria-hidden />
            Sign out
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AkahuConnection({ account }: { account: AccountInfo }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [appToken, setAppToken] = useState('');
  const [userToken, setUserToken] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const afterChange = (info: AccountInfo) => {
    qc.setQueryData(keys.account, info);
    void qc.invalidateQueries({ queryKey: keys.syncStatus });
  };

  const save = useMutation({
    mutationFn: async () => {
      const parsed = akahuTokensSchema.safeParse({ appToken, userToken });
      if (!parsed.success) throw new Error(parsed.error.issues[0]!.message);
      return api.saveAkahuTokens(parsed.data);
    },
    onMutate: () => {
      setProblem(null);
      setMessage(null);
    },
    onSuccess: (info) => {
      afterChange(info);
      setEditing(false);
      setAppToken('');
      setUserToken('');
      firstSync.mutate();
    },
    onError: (err) => setProblem(err.message),
  });

  // Fetch the accounts straight away rather than waiting for the next scheduled sync.
  const firstSync = useMutation({
    mutationFn: () => api.sync(false),
    onMutate: () => setMessage('Connected. Fetching your accounts and transactions…'),
    onSuccess: () => setMessage('Connected. Your accounts are up to date.'),
    onError: (err) =>
      setMessage(`Connected, but the first sync didn’t finish: ${err.message}. Try Sync on Home.`),
    onSettled: () => qc.invalidateQueries(),
  });

  const disconnect = useMutation({
    mutationFn: api.disconnectAkahu,
    onSuccess: (info) => {
      afterChange(info);
      setMessage(null);
    },
    onError: (err) => setProblem(err.message),
  });

  const { connected, source } = account.akahu;
  const showForm = !connected || editing;

  return (
    <section aria-label="Akahu connection" className="grid gap-3">
      <div className="text-sm">
        <p className="font-medium">Bank connection (Akahu)</p>
        {connected ? (
          <p className="text-muted-foreground mt-1 flex items-start gap-1.5">
            <CheckCircle2
              className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
              aria-hidden
            />
            {source === 'env'
              ? 'Connected with the Akahu tokens in the server’s .env file.'
              : 'Connected with your own Akahu tokens.'}
          </p>
        ) : (
          <p className="text-muted-foreground mt-1">
            Not connected. Create a personal app at{' '}
            <a
              href="https://my.akahu.nz/developers"
              target="_blank"
              rel="noreferrer"
              className="text-primary underline-offset-4 hover:underline"
            >
              my.akahu.nz → Developers
            </a>{' '}
            and connect your bank there, then paste its two tokens here.
          </p>
        )}
      </div>

      {showForm ? (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor="akahu-app-token" className="text-sm">
              App ID Token
            </label>
            <Input
              id="akahu-app-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={appToken}
              onChange={(e) => setAppToken(e.target.value)}
              placeholder="app_token_…"
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="akahu-user-token" className="text-sm">
              User Access Token
            </label>
            <Input
              id="akahu-user-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={userToken}
              onChange={(e) => setUserToken(e.target.value)}
              placeholder="user_token_…"
            />
          </div>
          <p className="text-muted-foreground text-xs">
            The tokens are checked with Akahu, then kept on the PC running this app. They’re never
            shown again.
          </p>
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={save.isPending || !appToken.trim() || !userToken.trim()}
            >
              {save.isPending ? 'Checking…' : 'Connect'}
            </Button>
            {editing && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Use different tokens
          </Button>
          {source === 'saved' && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
            >
              Disconnect
            </Button>
          )}
        </div>
      )}

      {message && (
        <p role="status" className="text-muted-foreground text-sm">
          {message}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-destructive text-sm">
          {problem}
        </p>
      )}
    </section>
  );
}
