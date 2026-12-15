import type { ReactNode } from 'react';
import { ApiError, OfflineError } from '../lib/api';
import { useCommunityT } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { NotLicensedState } from './NotLicensed';
import { ScreenBody, Stack, Surface } from './shell';
import { Display, ErrorState, Label, Panel, Skeleton } from './primitives';

/**
 * The states the S08 community and data screens share (gym board,
 * leaderboards, steps and sleep, privacy centre, notification settings).
 * Each screen needs a connection (vite.config.ts ONLINE_ONLY_SCREENS), so a
 * failed first load says which of four things happened: the gym does not
 * hold the area, the account may not open it, the phone is offline, or the
 * server failed. Never one disguised as another.
 */

/** `health_data` → `healthData`: catalogue keys are lower camel (lib/i18n). */
export function camel(value: string): string {
  return value.toLowerCase().replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

/** The server's refusal code (`details.code` first, as the API puts specific codes there). */
export function refusalCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return typeof error.details.code === 'string' ? error.details.code : error.code;
}

export function CommunityLoading({ label }: { label: string }) {
  return (
    <ScreenBody>
      <Stack>
        <div role="status" aria-label={label} className="flex flex-col gap-3">
          <Skeleton className="h-9 w-2/3" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      </Stack>
    </ScreenBody>
  );
}

export function CommunityLoadFailure({
  error,
  heading,
  title,
  body,
  onRetry,
}: {
  error: unknown;
  heading: string;
  title: string;
  body: string;
  onRetry: () => void;
}) {
  const t = useCommunityT();
  const online = useOnline();
  if (error instanceof ApiError && error.code === 'MODULE_NOT_LICENSED') return <NotLicensedState />;
  let content: ReactNode;
  if (error instanceof ApiError && error.status === 403) {
    content = (
      <Panel className="flex flex-col gap-2 p-5" role="status">
        <Label>{t('community.forbidden.title')}</Label>
        <p className="max-w-[38ch] text-[13px] leading-relaxed text-foam-65">{t('community.forbidden.body')}</p>
      </Panel>
    );
  } else {
    const offline = error instanceof OfflineError || !online;
    content = (
      <ErrorState
        title={offline ? t('community.offline.title') : title}
        body={offline ? t('community.offline.body') : body}
        retryLabel={t('community.retry')}
        onRetry={onRetry}
      />
    );
  }
  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{heading}</Display>
          {content}
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

/** A result line under an action: good news or a refusal with the server's sentence as the detail. */
export function Notice({ tone, title, body }: { tone: 'good' | 'bad'; title: string; body?: string | null }) {
  return (
    <Panel tone={tone} className="p-3" role={tone === 'bad' ? 'alert' : 'status'}>
      <p className="text-[13px] font-semibold leading-relaxed text-foam">{title}</p>
      {body ? <p className="mt-1 text-[13px] leading-relaxed text-foam-80">{body}</p> : null}
    </Panel>
  );
}
