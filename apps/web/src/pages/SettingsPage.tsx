import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Monitor, Moon, Sun } from 'lucide-react';
import { Link } from 'react-router';
import type { PushPrefs } from '@finance/shared';
import { AccountCard } from '@/components/AccountCard';
import { PageHeader } from '@/components/Layout';
import { ManageTabs } from '@/components/PlanTabs';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { centsToDollarInput, parseDollarsToCents } from '@/lib/format';
import {
  currentSubscription,
  pushSupport,
  subscribeThisDevice,
  unsubscribeThisDevice,
  type PushSupport,
} from '@/lib/push';
import { keys } from '@/lib/queries';
import { useTheme, type Theme } from '@/lib/theme';
import { cn } from '@/lib/utils';

export function SettingsPage() {
  return (
    <div>
      <PageHeader title="Manage" subtitle="Your account, appearance and notifications." />
      <ManageTabs />
      <div className="grid gap-4">
        <AccountCard />
        <ThemeCard />
        <NotificationsCard />
      </div>
    </div>
  );
}

const THEMES: Array<{ value: Theme; label: string; icon: typeof Sun }> = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
];

function ThemeCard() {
  const { theme, setTheme } = useTheme();
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Appearance</CardTitle>
        <CardDescription>
          “System” follows your phone or computer’s light/dark setting. Saved on this device.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4">
        <div
          role="radiogroup"
          aria-label="Theme"
          className="bg-muted grid grid-cols-3 gap-1 rounded-lg p-1"
        >
          {THEMES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={theme === value}
              onClick={() => setTheme(value)}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-md py-2 text-sm font-medium',
                theme === value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

const UNSUPPORTED_TEXT: Record<Exclude<PushSupport, { ok: true }>['reason'], string> = {
  insecure:
    'Notifications need a secure (HTTPS) address. Open the app through its Tailscale address (see the README), or on this PC at http://localhost.',
  'ios-not-installed':
    'On iPhone, add the app to your Home Screen first (Share → Add to Home Screen), then open it from there to turn on notifications.',
  denied:
    'Notifications are blocked for this site. Allow them in your browser’s site settings, then come back.',
  unsupported: 'This browser doesn’t support web push notifications.',
  'no-service-worker':
    'The app’s offline worker isn’t running in this browser, which notifications need.',
};

function NotificationsCard() {
  const qc = useQueryClient();
  const config = useQuery({ queryKey: keys.push, queryFn: api.pushConfig });
  const [support, setSupport] = useState<PushSupport>(() => pushSupport());
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void currentSubscription().then((s) => setSubscribed(!!s));
  }, []);

  const refresh = () => qc.invalidateQueries({ queryKey: keys.push });

  const enable = useMutation({
    mutationFn: async () => {
      const json = await subscribeThisDevice(config.data!.publicKey);
      if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth)
        throw new Error('The browser returned an incomplete subscription.');
      await api.pushSubscribe({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      });
    },
    onSuccess: async () => {
      setSubscribed(true);
      setMessage(null);
      await refresh();
    },
    onError: () => setSupport(pushSupport()),
  });
  const disable = useMutation({
    mutationFn: async () => {
      const endpoint = await unsubscribeThisDevice();
      if (endpoint) await api.pushUnsubscribe(endpoint);
    },
    onSuccess: async () => {
      setSubscribed(false);
      await refresh();
    },
  });
  const test = useMutation({
    mutationFn: api.pushTest,
    onSuccess: (r) =>
      setMessage(
        r.sent > 0
          ? `Sent to ${r.sent} device${r.sent === 1 ? '' : 's'}.`
          : 'No devices are subscribed.',
      ),
  });

  const error = enable.error ?? disable.error ?? test.error;

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle>Notifications</CardTitle>
        <CardDescription>
          Checked after each sync: large purchases, budgets nearly used, and low balances coming up.
          {config.data &&
            config.data.devices > 0 &&
            ` ${config.data.devices} device${config.data.devices === 1 ? '' : 's'} subscribed.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 px-4">
        {!support.ok ? (
          <p role="status" className="bg-muted rounded-lg px-3 py-2.5 text-sm">
            {UNSUPPORTED_TEXT[support.reason]}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {subscribed ? (
              <>
                <span className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
                  <Bell className="size-4" aria-hidden />
                  On for this device
                </span>
                <div className="ml-auto flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => test.mutate()}
                    disabled={test.isPending}
                  >
                    Send a test
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => disable.mutate()}
                    disabled={disable.isPending}
                  >
                    <BellOff aria-hidden />
                    Turn off
                  </Button>
                </div>
              </>
            ) : (
              <Button
                onClick={() => enable.mutate()}
                disabled={!config.data || enable.isPending || subscribed === null}
              >
                <Bell aria-hidden />
                {enable.isPending ? 'Turning on…' : 'Turn on for this device'}
              </Button>
            )}
          </div>
        )}
        {message && (
          <p role="status" className="text-muted-foreground text-sm">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error.message}
          </p>
        )}

        {config.data && <PrefsForm prefs={config.data.prefs} onSaved={refresh} />}
      </CardContent>
    </Card>
  );
}

function PrefsForm({ prefs, onSaved }: { prefs: PushPrefs; onSaved: () => Promise<unknown> }) {
  const [draft, setDraft] = useState(prefs);
  const [amount, setAmount] = useState(centsToDollarInput(prefs.largeTransactionCents ?? 20000));
  useEffect(() => {
    setDraft(prefs);
    setAmount(centsToDollarInput(prefs.largeTransactionCents ?? 20000));
  }, [prefs]);

  const save = useMutation({
    mutationFn: (p: PushPrefs) => api.setPushPrefs(p),
    onSuccess: onSaved,
  });
  const update = (patch: Partial<PushPrefs>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    save.mutate(next);
  };
  const bigOn = draft.largeTransactionCents !== null;

  return (
    <fieldset className="grid gap-3 border-t pt-4" disabled={save.isPending}>
      <legend className="sr-only">What to notify about</legend>
      <div className="grid gap-2">
        <label className="flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="accent-primary size-4"
            checked={bigOn}
            onChange={(e) =>
              update({
                largeTransactionCents: e.target.checked
                  ? (parseDollarsToCents(amount) ?? 20000)
                  : null,
              })
            }
          />
          Large purchases
        </label>
        {bigOn && (
          <div className="ml-7 flex items-center gap-2 text-sm">
            <label htmlFor="push-amount" className="text-muted-foreground">
              Over $
            </label>
            <Input
              id="push-amount"
              inputMode="decimal"
              className="h-8 w-24"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              onBlur={() => {
                const cents = parseDollarsToCents(amount);
                if (cents && cents !== draft.largeTransactionCents)
                  update({ largeTransactionCents: cents });
              }}
            />
          </div>
        )}
      </div>
      <label className="flex items-center gap-3 text-sm">
        <input
          type="checkbox"
          className="accent-primary size-4"
          checked={draft.budgetAlerts}
          onChange={(e) => update({ budgetAlerts: e.target.checked })}
        />
        Budgets at 85% and when used up
      </label>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="accent-primary mt-0.5 size-4"
          checked={draft.lowBalance}
          onChange={(e) => update({ lowBalance: e.target.checked })}
        />
        <span>
          Low balance forecast in the next 2 weeks
          <span className="text-muted-foreground block text-xs">
            Uses the alert amount on the{' '}
            <Link to="/forecast" className="text-primary">
              Forecast
            </Link>{' '}
            page.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="accent-primary mt-0.5 size-4"
          checked={draft.showDetails}
          onChange={(e) => update({ showDetails: e.target.checked })}
        />
        <span>
          Show amounts and merchants
          <span className="text-muted-foreground block text-xs">
            Notifications can appear on your lock screen. Turn off to show just “Large purchase”
            etc.
          </span>
        </span>
      </label>
      {save.error && <p className="text-destructive text-sm">{save.error.message}</p>}
    </fieldset>
  );
}
