import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { StartOtpResult, Viewer } from '@shark/contracts';
import { ApiError, OfflineError, api } from '../lib/api';
import { takeReturnRoute, useSession } from '../lib/store';
import { ownerOf } from '../lib/persisted-cache';
import { setMemberSessionHint } from '../lib/session-hint';
import { Button, Display, Eyebrow, Field, Panel, Scanlines, SonarSweep } from '../ui/primitives';
import { MAIN_ID } from '../ui/shell';
import { useT } from '../lib/i18n';
import { DemoAccounts } from './sign-in/DemoAccounts';

interface SignInResult {
  viewer: Viewer;
  csrfToken: string;
}



export default function SignInScreen() {
  const navigate = useNavigate();
  const t = useT();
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

  const bootstrap = useSession((state) => state.bootstrap);
  const sessionEnded = useSession((state) => state.sessionEnded);
  const notice = useSession((state) => state.notice);

  const [mode, setMode] = useState<'otp' | 'password'>(choosingPassword || !import.meta.env.DEV ? 'password' : 'otp');
  const [step, setStep] = useState<'identify' | 'verify'>('identify');
  const [identifier, setIdentifier] = useState(import.meta.env.DEV ? 'aman@sharkfitness.in' : '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<StartOtpResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const readActivation = () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      setActivation(params);
      if (params.get('gym')) setTenantSlug(params.get('gym')!);
      setError(null);
      if (params.get('activationId') || params.get('recoveryId')) { setMode('password'); setStep('identify'); }
    };
    window.addEventListener('hashchange', readActivation);
    return () => window.removeEventListener('hashchange', readActivation);
  }, []);


  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      if (err instanceof OfflineError) {
        setError(t('signIn.offline'));
      } else if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(t('signIn.failed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const startOtp = () =>
    run(async () => {
      const result = await api<StartOtpResult>('/auth/otp/start', {
        method: 'POST',
        body: { identifier, tenantSlug: tenantSlug.trim() },
      });
      setChallenge(result);
      setCode(result.delivery === 'development_echo' ? result.devCode : '');
      setStep('verify');
    });

  const finish = async (result: SignInResult): Promise<void> => {
    if (activating) window.history.replaceState(null, '', window.location.pathname);
    if (result.viewer.role !== 'member') {
      await api('/auth/sign-out', { method: 'POST' });
      setError(t('signIn.staff'));
      return;
    }
    // This is only a non-sensitive browser hint. Authentication itself remains
    // in the HttpOnly cookie returned by the API.
    setMemberSessionHint(true);
    useSession.getState().setViewer(result.viewer);
    await bootstrap();
    if (useSession.getState().status !== 'signed-in') {
      setMemberSessionHint(false);
      throw new Error('Session bootstrap failed after sign-in');
    }
    // Back to where the session ended, for the same person only. Their queued
    // writes were kept and resume with the outbox.
    const owner = ownerOf(result.viewer);
    const returnTo = takeReturnRoute(owner);
    useSession.getState().acknowledgeSessionEnded();
    if (returnTo && returnTo !== '/sign-in') await navigate({ to: returnTo as '/' });
    else await navigate({ to: '/' });
  };

  const verifyOtp = () =>
    run(async () => {
      const result = await api<SignInResult>('/auth/otp/verify', {
        method: 'POST',
        body: { challengeId: challenge?.challengeId, code },
      });
      await finish(result);
    });

  const signInWithPassword = () =>
    run(async () => {
      if (recovering) {
        await api('/auth/recovery/redeem', { method: 'POST', body: { recoveryId, token: recoveryToken, password } });
        window.history.replaceState(null, '', window.location.pathname);
        setActivation(new URLSearchParams()); setPassword(''); setIdentifier(''); setRecovered(true);
        return;
      }
      const result = await api<SignInResult>(activating ? '/auth/activation/redeem' : '/auth/password', {
        method: 'POST',
        body: activating ? { activationId, token: activationToken, password } : { tenantSlug: tenantSlug.trim(), email: identifier, password },
      });
      await finish(result);
    });

  return (
    <main id={MAIN_ID} tabIndex={-1} className="sf-inset-x relative flex h-full flex-col overflow-y-auto">
      <div
        className="relative overflow-hidden px-5 pb-8 pt-14"
        style={{
          background: 'linear-gradient(180deg, var(--sf-shelf-top) 0%, var(--sf-shelf-mid) 55%, var(--sf-abyss) 100%)',
        }}
      >
        <Scanlines />
        <SonarSweep />
        {/* One narrow column on tablets too: a sign-in form 1000px wide reads as broken. */}
        <div className="relative mx-auto w-full max-w-[480px]">
          <div className="flex items-center gap-2.5">
            <span className="font-display text-[26px] uppercase leading-none tracking-[0.06em]">{t('signIn.brand')}</span>
            <span
              aria-hidden="true"
              className="h-1.5 w-6"
              style={{ background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)' }}
            />
          </div>
          <Display size="xl" className="mt-6">
            {t('signIn.headline')}
            <br />
            <span className="text-sonar">{t('signIn.headlineAccent')}</span>
          </Display>
          <p className="mt-3 max-w-[32ch] text-[13px] leading-relaxed text-foam-65">
            {t('signIn.lede')}
          </p>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-4 p-5">
        {notice ? (
          <Panel tone="good" className="p-3.5" role="status">
            <p className="text-[13px] leading-relaxed text-foam-80">{notice}</p>
          </Panel>
        ) : null}
        {sessionEnded && !choosingPassword ? (
          <Panel tone="warn" className="p-3.5" role="status">
            <p className="font-utility text-[11px] font-semibold uppercase tracking-[0.14em] text-flare">{t('signIn.ended.title')}</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-foam-80">
              {t('signIn.ended.body')}
            </p>
          </Panel>
        ) : null}
        {step === 'identify' ? (
          <>
            {recovered ? <p role="status">{t('signIn.recovered')}</p> : null}
            {recovering ? <p>{t('signIn.recovering')}</p> : activating ? <p>{t('signIn.activating')}</p> : <Field label={t('signIn.gym')} value={tenantSlug} onChange={(event) => setTenantSlug(event.target.value)} />}
            {!choosingPassword ? <Field
              label={mode === 'otp' ? t('signIn.emailOrPhone') : t('signIn.email')}
              type={mode === 'otp' ? 'text' : 'email'}
              inputMode={mode === 'otp' ? 'email' : undefined}
              autoComplete="username"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              hint={mode === 'otp' ? t('signIn.codeHint') : undefined}
            /> : null}

            {mode === 'password' ? (
              <Field
                label={t('signIn.password')}
                type="password"
                autoComplete={choosingPassword ? "new-password" : "current-password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            ) : null}

            {error ? (
              <Panel tone="bad" className="p-3">
                <p className="text-[13px] leading-relaxed text-foam-80">{error}</p>
              </Panel>
            ) : null}

            <Button
              variant="cta"
              size="lg"
              full
              disabled={busy || (choosingPassword ? password.length < 12 : identifier.length < 3 || !tenantSlug.trim())}
              onClick={() => void (mode === 'otp' ? startOtp() : signInWithPassword())}
            >
              {busy ? t('signIn.working') : recovering ? t('signIn.setPassword') : activating ? t('signIn.activate') : mode === 'otp' ? t('signIn.requestCode') : t('signIn.submit')}
            </Button>

            {!choosingPassword ? <Button
              variant="ghost"
              onClick={() => {
                setMode(mode === 'otp' ? 'password' : 'otp');
                setError(null);
              }}
            >
              {mode === 'otp' ? t('signIn.usePassword') : t('signIn.useCode')}
            </Button> : null}
          </>
        ) : (
          <>
            <div>
              <Eyebrow>{t('signIn.enterCode')}</Eyebrow>
              <p className="mt-2 text-[13px] leading-relaxed text-foam-65">
                {challenge?.delivery === 'development_echo'
                  ? t('signIn.devSent', { destination: challenge.destination })
                  : t('signIn.sent', { destination: challenge?.destination ?? '' })}
              </p>
            </div>

            <Field
              label={t('signIn.code')}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              className="[&_input]:text-center [&_input]:font-display [&_input]:text-[30px] [&_input]:tracking-[0.4em]"
            />

            {challenge?.delivery === 'development_echo' ? (
              <Panel className="p-3">
                <p className="text-[12px] leading-relaxed text-foam-50">
                  {t('signIn.devCode')}
                </p>
              </Panel>
            ) : null}

            {error ? (
              <Panel tone="bad" className="p-3">
                <p className="text-[13px] leading-relaxed text-foam-80">{error}</p>
              </Panel>
            ) : null}

            <Button variant="cta" size="lg" full disabled={busy || code.length !== 6} onClick={() => void verifyOtp()}>
              {busy ? t('signIn.checking') : t('signIn.submit')}
            </Button>

            <Button
              variant="ghost"
              onClick={() => {
                setStep('identify');
                setError(null);
              }}
            >
              {t('signIn.differentAddress')}
            </Button>
          </>
        )}

        {import.meta.env.DEV && !activating ? (
          <DemoAccounts
            onPick={(next) => {
              setIdentifier(next);
              setMode('otp');
              setStep('identify');
            }}
          />
        ) : null}
      </div>
    </main>
  );
}
