import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { KioskResult, KioskSearchResult, KioskSessionView } from '@shark/contracts';
import { ApiError, OfflineError, idempotencyKey } from '../lib/api';
import { deskOwnerKey, enqueueCapture, flushDeskQueue, startDeskQueue, stopDeskQueue, useDeskQueue, type DeskQueueEntry } from '../lib/desk-outbox';
import { useT, type T } from '../lib/i18n';
import { forgetKiosk, kioskApi, kioskSendResult, readKiosk, type StoredKiosk } from '../lib/kiosk';
import { qrDetector } from '../lib/qr-detector';
import { useOnline } from '../lib/realtime';
import { Button, Chip, Display, Field, cx } from '../ui/console';
import { reasonText } from './floor/OfflineQueue';

/**
 * The self-scan kiosk (S05). A tablet at the door that a manager or owner
 * unlocked for one branch from the Floor screen (KioskLaunch). It holds no
 * staff session: only the kiosk credential, sent to /v1/kiosk.
 *
 * Members scan their own pass (a USB scanner types into the code box, or the
 * camera reads it); if the gym allows it, they can also find their name. Each
 * result shows in large type and clears itself. A refusal says "Please see the
 * front desk" unless the owner chose to show the reason. With no connection a
 * scan is recorded in the kiosk's queue and checked when the connection
 * returns; the member is asked to see the desk, because the kiosk cannot
 * judge a pass offline. Leaving kiosk mode needs a manager or owner of the
 * branch to sign in on the device.
 */

/** How long a result stays on screen before the kiosk is ready for the next member. */
export const KIOSK_RESET_MS = 5_000;
const SESSION_CACHE = 'shark.kiosk.session';
const SIGN_IN_PATH = `${import.meta.env.BASE_URL ?? '/admin/'}sign-in`;

type Shown =
  | { kind: 'admitted' | 'already'; name: string | null }
  | { kind: 'refused'; reason: string | null }
  | { kind: 'offline' }
  | { kind: 'error' };

function readSessionCache(token: string): KioskSessionView | null {
  try {
    const raw = localStorage.getItem(SESSION_CACHE);
    const parsed = raw ? (JSON.parse(raw) as { token: string; view: KioskSessionView }) : null;
    return parsed?.token === token ? parsed.view : null;
  } catch {
    return null;
  }
}

function writeSessionCache(token: string, view: KioskSessionView): void {
  try {
    localStorage.setItem(SESSION_CACHE, JSON.stringify({ token, view }));
  } catch {
    /* the kiosk still runs; it just cannot start offline after a reload */
  }
}

function forgetEverything(): void {
  forgetKiosk();
  try {
    localStorage.removeItem(SESSION_CACHE);
  } catch {
    /* nothing stored */
  }
}

/** The gym the kiosk credential was issued for, read (not trusted) from its payload, to key the queue. */
export function kioskTenantOf(token: string): string {
  try {
    const base64 = (token.split('.')[0] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const tid = (JSON.parse(json) as { tid?: unknown }).tid;
    return typeof tid === 'string' ? tid : 'unknown';
  } catch {
    return 'unknown';
  }
}

function resultFrom(result: KioskResult): Shown {
  if (result.outcome === 'admitted') return { kind: 'admitted', name: result.firstName };
  if (result.outcome === 'already_checked_in') return { kind: 'already', name: result.firstName };
  return { kind: 'refused', reason: result.reason };
}

function isLocked(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function isNotLicensed(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403 && error.code === 'MODULE_NOT_LICENSED';
}

export default function KioskScreen() {
  const t = useT();
  const [stored] = useState<StoredKiosk | null>(() => readKiosk());
  const [ended, setEnded] = useState(false);
  const [lockedNow, setLockedNow] = useState(false);
  const online = useOnline();

  const session = useQuery({
    queryKey: ['kiosk-session', stored?.token],
    queryFn: async () => {
      const view = await kioskApi<KioskSessionView>(stored!.token, '/session');
      writeSessionCache(stored!.token, view);
      return view;
    },
    enabled: stored !== null,
    // The heartbeat: keeps the kiosk's session alive and notices a lock.
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    retry: false,
  });

  const locked = lockedNow || isLocked(session.error);
  useEffect(() => {
    if (locked) {
      stopDeskQueue();
      forgetEverything();
    }
  }, [locked]);

  if (ended) {
    return (
      <KioskMessage title={t('kiosk.exit.title')} body={t('kiosk.exit.done')}>
        <a href={SIGN_IN_PATH} className="sf-cta">
          {t('kiosk.signIn')}
        </a>
      </KioskMessage>
    );
  }
  if (!stored) {
    return (
      <KioskMessage title={t('kiosk.notKiosk.title')} body={t('kiosk.notKiosk.body')}>
        <a href={SIGN_IN_PATH} className="sf-cta">
          {t('kiosk.signIn')}
        </a>
      </KioskMessage>
    );
  }
  if (locked) {
    return (
      <KioskMessage title={t('kiosk.locked.title')} body={t('kiosk.locked.body')}>
        <a href={SIGN_IN_PATH} className="sf-cta">
          {t('kiosk.signIn')}
        </a>
      </KioskMessage>
    );
  }
  if (isNotLicensed(session.error)) {
    return <KioskMessage title={t('kiosk.notLicensed.title')} body={t('kiosk.notLicensed.body')} />;
  }

  // Offline (now or at the last heartbeat): run on the view saved at the last online visit.
  const view = session.data ?? (session.error instanceof OfflineError || !online ? readSessionCache(stored.token) : null);
  if (view) {
    return (
      <KioskRunner
        stored={stored}
        view={view}
        online={online}
        onLocked={() => setLockedNow(true)}
        onExited={() => {
          stopDeskQueue();
          forgetEverything();
          setEnded(true);
        }}
      />
    );
  }
  if (session.isPending) {
    return (
      <div className="grid h-dvh place-items-center" role="status">
        <p className="font-display text-[28px] uppercase">{t('kiosk.loading')}</p>
      </div>
    );
  }
  return (
    <KioskMessage title={t('kiosk.error.title')} body={t('kiosk.error.body')}>
      <Button variant="cta" size="md" onClick={() => void session.refetch()}>
        {t('kiosk.retry')}
      </Button>
    </KioskMessage>
  );
}

function KioskMessage({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <section role="status" className="flex w-full max-w-[560px] flex-col items-start gap-4 border border-line bg-panel p-6">
        <Display size="md" as="h1">
          {title}
        </Display>
        <p className="text-[15px] leading-relaxed text-foam-65">{body}</p>
        {children}
      </section>
    </main>
  );
}

function shownText(t: T, shown: Shown): { title: string; body: string | null; tone: 'good' | 'warn' | 'bad' } {
  switch (shown.kind) {
    case 'admitted':
      return { title: shown.name ? t('kiosk.result.admitted', { name: shown.name }) : t('kiosk.result.admittedNoName'), body: null, tone: 'good' };
    case 'already':
      return { title: shown.name ? t('kiosk.result.already', { name: shown.name }) : t('kiosk.result.alreadyNoName'), body: null, tone: 'good' };
    case 'refused':
      return { title: t('kiosk.result.refused'), body: shown.reason ? reasonText(t, shown.reason) : null, tone: 'bad' };
    case 'offline':
      return { title: t('kiosk.result.offline'), body: null, tone: 'warn' };
    case 'error':
      return { title: t('kiosk.result.error'), body: null, tone: 'bad' };
  }
}

function KioskRunner({
  stored,
  view,
  online,
  onLocked,
  onExited,
}: {
  stored: StoredKiosk;
  view: KioskSessionView;
  online: boolean;
  onLocked: () => void;
  onExited: () => void;
}) {
  const t = useT();
  const { token } = stored;
  const [shown, setShown] = useState<Shown | null>(null);
  const [mode, setMode] = useState<'scan' | 'search' | 'exit'>('scan');
  const [code, setCode] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);
  const { counts } = useDeskQueue();

  // The kiosk's queue: this gym, this device's kiosk, this branch.
  const ownerKey = useMemo(() => deskOwnerKey({ tenantId: kioskTenantOf(token), principal: 'kiosk', branchId: view.branch.id }), [token, view.branch.id]);
  useEffect(
    () =>
      startDeskQueue(ownerKey, async (entry: DeskQueueEntry) => {
        const { capture } = entry;
        const body =
          capture.kind === 'scan'
            ? { kind: 'scan' as const, token: capture.token ?? '', capturedAt: capture.capturedAt, admittedOffline: capture.admittedOffline }
            : { kind: 'check_in' as const, memberId: capture.memberId ?? '', capturedAt: capture.capturedAt, admittedOffline: capture.admittedOffline };
        return kioskSendResult(await kioskApi<KioskResult>(token, '/sync', { body, idempotencyKey: entry.clientId }));
      }),
    [ownerKey, token],
  );

  /** Back to the scan screen, ready for the next member. */
  const reset = useCallback(() => {
    setShown(null);
    setCode('');
    setMode('scan');
  }, []);

  // Each result clears itself, so the next member finds a ready kiosk.
  useEffect(() => {
    if (!shown || mode === 'exit') return undefined;
    const timer = window.setTimeout(reset, KIOSK_RESET_MS);
    return () => window.clearTimeout(timer);
  }, [shown, mode, reset]);

  useEffect(() => {
    if (mode === 'scan' && !shown) codeRef.current?.focus();
  }, [mode, shown]);

  const record = useCallback(
    async (capture: { kind: 'scan'; token: string } | { kind: 'check_in'; memberId: string }) => {
      try {
        // The kiosk cannot judge a pass offline (it keeps no member list): never "admitted" here.
        await enqueueCapture({ ...capture, branchId: view.branch.id, capturedAt: new Date().toISOString(), admittedOffline: false });
        setShown({ kind: 'offline' });
      } catch {
        setShown({ kind: 'error' });
      }
    },
    [view.branch.id],
  );

  const handleError = useCallback(
    (error: unknown, offline: () => void) => {
      if (error instanceof OfflineError) offline();
      else if (isLocked(error)) {
        stopDeskQueue();
        forgetEverything();
        onLocked();
      } else setShown({ kind: 'error' });
    },
    [onLocked],
  );

  const scan = useMutation({
    mutationFn: (raw: string) => kioskApi<KioskResult>(token, '/scan', { body: { token: raw }, idempotencyKey: idempotencyKey('kiosk-scan') }),
    onSuccess: (result) => setShown(resultFrom(result)),
  });

  const submitCode = useCallback(
    (raw: string) => {
      const value = raw.trim();
      if (value.length < 20 || scan.isPending) return;
      if (!online) {
        void record({ kind: 'scan', token: value });
        return;
      }
      scan.mutate(value, { onError: (error) => handleError(error, () => void record({ kind: 'scan', token: value })) });
    },
    [online, record, scan, handleError],
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    submitCode(code);
  };

  const waiting = counts.queued + counts.sending + counts.failed;

  return (
    <main className="flex min-h-dvh flex-col bg-abyss text-foam">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div className="flex flex-col">
          <span className="font-utility text-[11px] uppercase tracking-[0.14em] text-foam-45">{view.branch.name}</span>
          <Display size="md" as="h1">
            {t('kiosk.title')}
          </Display>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="md"
            onClick={() => {
              void document.documentElement.requestFullscreen?.().catch(() => undefined);
            }}
          >
            {t('kiosk.fullscreen')}
          </Button>
          <Button variant="ghost" size="md" onClick={() => setMode('exit')}>
            {t('kiosk.staff')}
          </Button>
        </div>
      </header>

      {!online ? (
        <p role="status" className="border-b border-line bg-wash-flare px-5 py-3 text-[15px]">
          {t('kiosk.offline')}
        </p>
      ) : null}
      {waiting > 0 || counts.refused > 0 ? (
        <div className="flex flex-wrap gap-2 px-5 pt-3" aria-live="polite">
          {waiting > 0 ? <Chip tone="warn">{t('kiosk.queue', { count: waiting })}</Chip> : null}
          {counts.refused > 0 ? <Chip tone="bad">{t('kiosk.queueRefused', { count: counts.refused })}</Chip> : null}
        </div>
      ) : null}

      <div className="flex flex-1 flex-col items-center justify-center gap-6 p-6">
        {mode === 'exit' ? (
          <ExitForm token={token} online={online} onCancel={reset} onExited={onExited} />
        ) : shown ? (
          <ResultCard shown={shown} onNext={reset} />
        ) : mode === 'search' && view.settings.selfSearch ? (
          <SelfSearch
            token={token}
            online={online}
            onBack={reset}
            onResult={setShown}
            onError={(error, memberId) => handleError(error, () => void record({ kind: 'check_in', memberId }))}
          />
        ) : (
          <section className="flex w-full max-w-[640px] flex-col items-stretch gap-5" aria-label={t('kiosk.scanPrompt')}>
            <Display size="lg" as="h2" className="text-center">
              {t('kiosk.scanPrompt')}
            </Display>
            <p className="text-center text-[17px] text-foam-65">{t('kiosk.scanHint')}</p>
            <form onSubmit={onSubmit} className="flex flex-col gap-3">
              <label className="flex flex-col gap-2">
                <span className="font-utility text-[13px] uppercase tracking-[0.14em] text-foam-65">{t('kiosk.codeLabel')}</span>
                <input
                  ref={codeRef}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  className="min-h-16 border border-line-strong bg-panel px-4 text-[20px]"
                />
              </label>
            </form>
            <KioskCamera onCode={submitCode} />
            {view.settings.selfSearch ? (
              <Button variant="outline" size="md" className="min-h-16 text-[15px]" onClick={() => setMode('search')}>
                {t('kiosk.search.open')}
              </Button>
            ) : null}
          </section>
        )}
      </div>
    </main>
  );
}

function ResultCard({ shown, onNext }: { shown: Shown; onNext: () => void }) {
  const t = useT();
  const text = shownText(t, shown);
  return (
    <section
      role="status"
      aria-live="assertive"
      className={cx(
        'flex w-full max-w-[720px] flex-col items-center gap-5 border-2 p-10 text-center',
        text.tone === 'good' ? 'border-kelp' : text.tone === 'warn' ? 'border-flare' : 'border-chum',
      )}
    >
      <Display size="lg" as="h2">
        {text.title}
      </Display>
      {text.body ? <p className="text-[18px] text-foam-65">{text.body}</p> : null}
      <Button variant="cta" size="md" className="min-h-16 min-w-[220px] text-[16px]" onClick={onNext}>
        {t('kiosk.result.next')}
      </Button>
    </section>
  );
}

type CameraState = 'off' | 'starting' | 'scanning' | 'denied' | 'unavailable';

function KioskCamera({ onCode }: { onCode: (code: string) => void }) {
  const t = useT();
  const [state, setState] = useState<CameraState>('off');
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const onCodeRef = useRef(onCode);
  useEffect(() => {
    onCodeRef.current = onCode;
  }, [onCode]);

  const stop = useCallback(() => {
    generation.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setState('unavailable');
      return;
    }
    setState('starting');
    const mine = ++generation.current;
    const cancelled = () => mine !== generation.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      if (cancelled()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stop();
        setState('off');
        return;
      }
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const detector = await qrDetector();
      if (cancelled()) return;
      setState('scanning');
      const tick = async () => {
        if (cancelled() || !streamRef.current) return;
        const found = await detector.detect(video).catch(() => []);
        if (cancelled()) return;
        const value = found[0]?.rawValue;
        if (value) {
          stop();
          setState('off');
          onCodeRef.current(value);
          return;
        }
        requestAnimationFrame(() => void tick());
      };
      void tick();
    } catch (err) {
      if (cancelled()) return;
      stop();
      const name = err instanceof DOMException ? err.name : '';
      setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'unavailable');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <video ref={videoRef} muted playsInline className={cx('w-full border border-line', state === 'scanning' || state === 'starting' ? '' : 'hidden')} />
      {state === 'off' ? (
        <Button variant="cta" size="md" className="min-h-16 text-[16px]" onClick={() => void start()}>
          {t('kiosk.camera.start')}
        </Button>
      ) : null}
      {state === 'denied' ? <p role="alert" className="text-[15px]">{t('kiosk.camera.denied')}</p> : null}
      {state === 'unavailable' ? <p role="alert" className="text-[15px]">{t('kiosk.camera.unavailable')}</p> : null}
    </div>
  );
}

function SelfSearch({
  token,
  online,
  onBack,
  onResult,
  onError,
}: {
  token: string;
  online: boolean;
  onBack: () => void;
  onResult: (shown: Shown) => void;
  onError: (error: unknown, memberId: string) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const q = query.trim();
  const results = useQuery({
    queryKey: ['kiosk-search', token, q],
    queryFn: () => kioskApi<KioskSearchResult>(token, `/search?q=${encodeURIComponent(q)}`),
    enabled: online && q.length >= 3,
    retry: false,
  });
  const checkIn = useMutation({
    mutationFn: (memberId: string) => kioskApi<KioskResult>(token, '/check-in', { body: { memberId }, idempotencyKey: idempotencyKey('kiosk-checkin', memberId) }),
    onSuccess: (result) => onResult(resultFrom(result)),
  });

  return (
    <section className="flex w-full max-w-[640px] flex-col gap-4" aria-label={t('kiosk.search.label')}>
      {!online ? (
        <p role="status" className="text-[17px]">
          {t('kiosk.search.offline')}
        </p>
      ) : (
        <>
          <Field label={t('kiosk.search.label')} hint={t('kiosk.search.hint')} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus autoComplete="off" />
          {results.data && results.data.items.length === 0 ? <p className="text-[17px]">{t('kiosk.search.empty')}</p> : null}
          {results.error ? <p role="alert" className="text-[17px]">{t('kiosk.result.error')}</p> : null}
          <ul className="flex flex-col gap-2">
            {(results.data?.items ?? []).map((item) => (
              <li key={item.memberId} className="flex items-center justify-between gap-3 border border-line px-4 py-3">
                <span className="text-[18px]">{item.label}</span>
                {item.insideNow ? (
                  <Chip tone="good">{t('kiosk.search.inside')}</Chip>
                ) : (
                  <Button
                    variant="cta"
                    size="md"
                    className="min-h-14 text-[15px]"
                    pending={checkIn.isPending && checkIn.variables === item.memberId}
                    disabled={checkIn.isPending}
                    onClick={() => checkIn.mutate(item.memberId, { onError: (error) => onError(error, item.memberId) })}
                  >
                    {t('kiosk.search.checkIn')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <Button variant="outline" size="md" className="min-h-14" onClick={onBack}>
        {t('kiosk.search.back')}
      </Button>
    </section>
  );
}

function ExitForm({ token, online, onCancel, onExited }: { token: string; online: boolean; onCancel: () => void; onExited: () => void }) {
  const t = useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const exit = useMutation({
    mutationFn: async () => {
      // Whatever is still waiting goes first, while the kiosk can still send it.
      await flushDeskQueue();
      return kioskApi<{ ok: true }>(token, '/exit', { body: { email: email.trim(), password, ...(code.trim() ? { code: code.trim() } : {}) } });
    },
    onSuccess: onExited,
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password) return;
    exit.mutate();
  };
  return (
    <form onSubmit={onSubmit} className="flex w-full max-w-[480px] flex-col gap-4 border border-line bg-panel p-6" aria-label={t('kiosk.exit.title')}>
      <Display size="md" as="h2">
        {t('kiosk.exit.title')}
      </Display>
      <p className="text-[14px] text-foam-65">{t('kiosk.exit.body')}</p>
      <Field label={t('kiosk.exit.email')} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Field label={t('kiosk.exit.password')} type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
      <Field label={t('kiosk.exit.code')} inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
      {exit.error ? (
        <p role="alert" className="text-[14px] text-chum">
          {exit.error instanceof OfflineError ? t('kiosk.error.body') : t('kiosk.exit.failed')}
        </p>
      ) : null}
      {!online ? <p className="text-[14px] text-foam-65">{t('kiosk.exit.offline')}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" size="md" pending={exit.isPending} disabled={!online || !email.trim() || !password}>
          {t('kiosk.exit.submit')}
        </Button>
        <Button type="button" variant="outline" size="md" onClick={onCancel}>
          {t('kiosk.exit.cancel')}
        </Button>
      </div>
    </form>
  );
}
