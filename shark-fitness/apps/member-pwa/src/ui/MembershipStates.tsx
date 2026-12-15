import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useT } from '../lib/i18n';
import { failureText, isNoMembership, isOffline, requestIdOf } from '../lib/membership-changes';
import { Display, EmptyState, ErrorState, Label, Panel, Skeleton } from './primitives';
import { ScreenBody, Stack } from './shell';

/* ============================================================================
   The frame and states the membership-change screens share (S04): Pause days,
   Move branch and Credit notes. Plain copy only: these are billing surfaces.
   ========================================================================= */

export function ChangeScreen({ title, children }: { title: string; children: ReactNode }) {
  const t = useT();
  return (
    <ScreenBody>
      <Stack>
        <Link to="/billing" className="inline-flex min-h-11 items-center self-start text-[13px] text-foam-65 underline">
          {t('membership.back')}
        </Link>
        <Display size="md" as="h1">
          {title}
        </Display>
        {children}
      </Stack>
    </ScreenBody>
  );
}

export function LoadingRows() {
  const t = useT();
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label={t('membership.loading')}>
      <Skeleton className="h-28" />
      <Skeleton className="h-16" />
      <Skeleton className="h-16" />
    </div>
  );
}

/** A read that failed: no membership to change, no connection, or the server's error with its reference. */
export function LoadFailure({ error, title, onRetry }: { error: unknown; title: string; onRetry: () => void }) {
  const t = useT();
  if (isNoMembership(error)) {
    return <EmptyState title={t('membership.noMembership.title')} body={t('membership.noMembership.body')} />;
  }
  const requestId = requestIdOf(error);
  return (
    <ErrorState
      error={error}
      title={title}
      body={isOffline(error) ? t('membership.offline.body') : t('membership.error.body')}
      onRetry={onRetry}
      retryLabel={t('membership.retry')}
      {...(requestId ? { requestId } : {})}
    />
  );
}

/** What the plan the member bought does not include. Not an error: a fact and who to ask. */
export function NotInPlan({ title, body }: { title: string; body: string }) {
  return (
    <Panel className="flex flex-col gap-2 p-5" role="status">
      <Label>{title}</Label>
      <p className="max-w-[38ch] text-[13px] leading-relaxed text-foam-65">{body}</p>
    </Panel>
  );
}

/** Changes need the server: offline, say so instead of queueing. */
export function OfflineNotice() {
  const t = useT();
  return (
    <Panel tone="warn" role="status" className="flex flex-col gap-1 p-4">
      <Label>{t('membership.offline.title')}</Label>
      <p className="text-[13px] leading-relaxed text-foam-80">{t('membership.offline.body')}</p>
    </Panel>
  );
}

/** A refused or failed write, said plainly; focus moves here so a screen reader hears it. */
export function Refusal({ error }: { error: unknown }) {
  const t = useT();
  const ref = useRef<HTMLParagraphElement>(null);
  // Once per failure, not on every render: typing again must keep its focus.
  useEffect(() => ref.current?.focus(), [error]);
  return (
    <Panel tone="bad" className="p-4">
      <p role="alert" tabIndex={-1} ref={ref} className="text-[13px] leading-relaxed text-foam-80 outline-none">
        {failureText(t, error)}
      </p>
    </Panel>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <Panel tone="good" className="p-4">
      <p role="status" className="text-[13px] leading-relaxed text-foam-80">
        {children}
      </p>
    </Panel>
  );
}
