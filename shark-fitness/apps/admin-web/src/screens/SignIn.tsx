import { useEffect, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import type { MfaState, Viewer } from '@shark/contracts';
import { ApiError, OfflineError, api } from '../lib/api';
import { useAdmin } from '../lib/store';
import { Button, Display, Field } from '../ui/console';
import { safeReturnPath } from '../ui/SessionGuard';



const DEMO_STAFF = [
  { email: 'owner@sharkfitness.in', role: 'Owner', sees: 'Everything except platform administration' },
  { email: 'manager@sharkfitness.in', role: 'Branch manager', sees: 'Koramangala operations, no refunds' },
  { email: 'reception@sharkfitness.in', role: 'Reception', sees: 'Six modules — the desk’s job, nothing else' },
  { email: 'rehan@sharkfitness.in', role: 'Trainer', sees: 'Their own members and programmes only' },
  { email: 'accounts@sharkfitness.in', role: 'Accountant', sees: 'Money and reports, no schedule' },
];

export default function SignInScreen() {
  const navigate = useNavigate();
  const { redirect } = useSearch({ from: '/sign-in' });
  const setMfaPending = useAdmin((state) => state.setMfaPending);
  const [activation, setActivation] = useState(() => new URLSearchParams(window.location.hash.slice(1)));
  const activationId = activation.get('activationId');
  const activationToken = activation.get('activationToken');
  const activating = Boolean(activationId && activationToken);
  const recoveryId = activation.get('recoveryId');
  const recoveryToken = activation.get('recoveryToken');
  const recovering = Boolean(recoveryId && recoveryToken);
  const choosingPassword = activating || recovering;
  const [recovered, setRecovered] = useState(false);
  const [tenantSlug, setTenantSlug] = useState(activation.get('gym') ?? (import.meta.env.DEV ? 'shark' : ''));

  const bootstrap = useAdmin((state) => state.bootstrap);
  const [email, setEmail] = useState(import.meta.env.DEV ? 'owner@sharkfitness.in' : '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const readActivation = () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      setActivation(params);
      if (params.get('gym')) setTenantSlug(params.get('gym')!);
      setError(null);
    };
    window.addEventListener('hashchange', readActivation);
    return () => window.removeEventListener('hashchange', readActivation);
  }, []);


  const signIn = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (recovering) {
        await api('/auth/recovery/redeem', { method: 'POST', body: { recoveryId, token: recoveryToken, password } });
        window.history.replaceState(null, '', window.location.pathname);
        setActivation(new URLSearchParams()); setPassword(''); setEmail(''); setRecovered(true);
        return;
      }
      const result = await api<{ viewer: Viewer; csrfToken: string; mfa?: { state: MfaState } }>(activating ? '/auth/activation/redeem' : '/auth/password', {
        method: 'POST',
        body: activating ? { activationId, token: activationToken, password } : { tenantSlug: tenantSlug.trim(), email, password },
      });
      if (activating) window.history.replaceState(null, '', window.location.pathname);
      if (result.viewer.role === 'member') {
        await api('/auth/sign-out', { method: 'POST' });
        setError('That is a member account. The dashboard is for gym staff — members use the app.');
        return;
      }
      // Password accepted; the account still owes a code or an enrolment.
      // The gate takes over and returns to `redirect` when it is done.
      if (result.mfa?.state === 'challenge' || result.mfa?.state === 'enrol') {
        setMfaPending(result.mfa.state);
        return;
      }
      await bootstrap();
      await navigate({ href: safeReturnPath(redirect) ?? '/' });
    } catch (err) {
      if (err instanceof OfflineError) setError('No connection. Check your network and try again.');
      else if (err instanceof ApiError) setError(err.message);
      else setError('That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    // The sign-in page's one `main` landmark (S12, Lighthouse landmark-one-main).
    <main className="grid h-dvh place-items-center p-6">
      <div className="w-[min(880px,100%)] border border-line">
        <div className="grid grid-cols-1 md:grid-cols-2">
          <div
            className="relative overflow-hidden border-b border-line p-8 md:border-b-0 md:border-r"
            style={{
              background:
                'linear-gradient(180deg, var(--sf-shelf-top) 0%, var(--sf-shelf-mid) 55%, var(--sf-abyss) 100%)',
            }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 opacity-[0.16]"
              style={{
                background: 'repeating-linear-gradient(180deg, rgba(120,190,215,.5) 0 1px, transparent 1px 26px)',
              }}
            />
            <div className="relative">
              <div className="flex items-center gap-2.5">
                <span className="font-display text-[22px] uppercase leading-none tracking-[0.06em]">Shark</span>
                <span
                  aria-hidden="true"
                  className="h-1 w-5"
                  style={{ background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)' }}
                />
                <span className="font-utility text-[10px] uppercase tracking-[0.18em] text-foam-35">Operations</span>
              </div>
              <Display size="lg" className="mt-8">
                Run the
                <br />
                <span className="text-sonar">whole floor</span>
              </Display>
              <p className="mt-4 max-w-[34ch] text-[13px] leading-relaxed text-foam-65">
                Members, memberships, money, the door, the schedule and the kit — one console, scoped to what your
                role actually needs.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-4 p-8">
            {redirect && !choosingPassword ? (
              <p role="status" className="border border-line bg-panel p-3 text-[13px] leading-relaxed">
                Your session ended. Sign in again to go back to where you were.
              </p>
            ) : null}
            {recovered ? <p role="status">Your password has been changed and previous sessions signed out. Sign in with your new password.</p> : null}
            {recovering ? <p>Privately choose a new password (at least 12 characters). This recovery link works once and signs out all previous sessions.</p> : activating ? <p>Create your password (at least 12 characters). This activation link works once.</p> : <Field label="Gym code" value={tenantSlug} onChange={(event) => setTenantSlug(event.target.value)} />}
            {!choosingPassword ? <Field
              label="Work email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            /> : null}
            <Field
              label="Password"
              type="password"
              autoComplete={choosingPassword ? "new-password" : "current-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void signIn();
              }}
            />

            {error ? (
              <div role="alert" className="border border-chum bg-wash-chum p-3">
                <p className="text-[13px] leading-relaxed">{error}</p>
              </div>
            ) : null}

            <Button variant="cta" size="md" full disabled={busy || (choosingPassword ? password.length < 12 : !tenantSlug.trim() || !email || !password)} onClick={() => void signIn()}>
              {busy ? 'Working…' : recovering ? 'Set new password' : activating ? 'Activate account' : 'Sign in'}
            </Button>

            {import.meta.env.DEV && !choosingPassword ? <div className="mt-2 border-t border-line pt-3">
              <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">
                Demo roles — the console changes shape for each
              </span>
              <ul className="mt-2 flex flex-col gap-1.5">
                {DEMO_STAFF.map((staff) => (
                  <li key={staff.email}>
                    <button
                      type="button"
                      className="w-full text-left text-[12px] leading-snug text-foam-65 hover:text-sonar"
                      onClick={() => setEmail(staff.email)}
                    >
                      <span className="text-foam">{staff.role}</span> — {staff.sees}
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-foam-35">Password for all: shark1234</p>
            </div> : null}
          </div>
        </div>
      </div>
    </main>
  );
}
