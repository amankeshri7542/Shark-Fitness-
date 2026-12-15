import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_ORIGIN, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { Button, Label, Panel, Skeleton } from '../../ui/primitives';

interface FeedView {
  active: boolean;
  createdAt: string | null;
  lastUsedAt: string | null;
  /** Only on the answer that made the link: the server keeps a hash, never the link. */
  path?: string;
}

/** The address a calendar app subscribes to: the API's origin, or this page's when they are the same. */
export function calendarUrl(path: string): string {
  const origin = API_ORIGIN || (typeof location === 'undefined' ? '' : location.origin);
  return `${origin}${path}`;
}

/**
 * "Add to calendar" (S07): a private, revocable subscription link to the
 * member's booked classes. The link is shown once, when it is made, because
 * the server stores only its hash. Making a new one stops the old one.
 */
export function CalendarFeedPanel() {
  const t = useT();
  const client = useQueryClient();
  const [shown, setShown] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const query = useQuery({ queryKey: ['calendar-feed'], queryFn: () => api<FeedView>('/member/schedule/calendar-feed') });

  const make = useMutation({
    mutationFn: () => api<FeedView>('/member/schedule/calendar-feed', { method: 'POST' }),
    onMutate: () => setNote(null),
    onSuccess: (view) => {
      setConfirmReset(false);
      setShown(view.path ? calendarUrl(view.path) : null);
      client.setQueryData(['calendar-feed'], { ...view, path: undefined });
    },
  });

  const turnOff = useMutation({
    mutationFn: () => api<FeedView>('/member/schedule/calendar-feed', { method: 'DELETE' }),
    onSuccess: (view) => {
      setShown(null);
      setConfirmReset(false);
      setNote(t('book.calendar.offDone'));
      client.setQueryData(['calendar-feed'], view);
    },
  });

  const busy = make.isPending || turnOff.isPending;

  if (query.isLoading) return <Skeleton className="h-[120px] w-full" />;

  return (
    <Panel className="p-3.5" as="section" aria-labelledby="calendar-feed-title">
      <Label>
        <span id="calendar-feed-title">{t('book.calendar.title')}</span>
      </Label>
      <p className="mt-1.5 text-[13px] leading-relaxed text-foam-65">{t('book.calendar.body')}</p>

      {query.error || !query.data ? (
        <div className="mt-2.5 flex items-center gap-3">
          <p className="flex-1 text-[13px] text-chum">{t('book.calendar.error')}</p>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            {t('book.calendar.retry')}
          </Button>
        </div>
      ) : (
        <>
          {shown ? (
            <div className="mt-3">
              <label htmlFor="calendar-feed-url" className="font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">
                {t('book.calendar.link')}
              </label>
              <input
                id="calendar-feed-url"
                readOnly
                value={shown}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-1 min-h-11 w-full border border-line bg-transparent px-2.5 font-mono text-[12px] text-foam"
              />
              <Button
                variant="cta"
                size="sm"
                className="mt-2"
                onClick={() => {
                  void navigator.clipboard?.writeText(shown);
                  setNote(t('book.calendar.copied'));
                }}
              >
                {t('book.calendar.copy')}
              </Button>
            </div>
          ) : query.data.active ? (
            <p className="mt-2.5 text-[13px] leading-relaxed text-foam-80">{t('book.calendar.hidden')}</p>
          ) : null}

          {note ? (
            <p className="mt-2 text-[12px] leading-relaxed text-sonar" role="status">
              {note}
            </p>
          ) : null}
          {make.error || turnOff.error ? (
            <p className="mt-2 text-[12px] leading-relaxed text-chum" role="alert">
              {(make.error ?? turnOff.error)?.message}
            </p>
          ) : null}

          {confirmReset ? (
            <div className="mt-3" role="group" aria-label={t('book.calendar.reset')}>
              <p className="text-[13px] leading-relaxed text-foam-80">{t('book.calendar.resetConfirm')}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="cta" size="sm" onClick={() => make.mutate()} disabled={busy}>
                  {make.isPending ? t('book.calendar.busy') : t('book.calendar.resetYes')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => setConfirmReset(false)} disabled={busy}>
                  {t('book.calendar.keep')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {query.data.active ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => setConfirmReset(true)} disabled={busy}>
                    {t('book.calendar.reset')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => turnOff.mutate()} disabled={busy}>
                    {turnOff.isPending ? t('book.calendar.busy') : t('book.calendar.off')}
                  </Button>
                </>
              ) : (
                <Button variant="outline" size="sm" onClick={() => make.mutate()} disabled={busy}>
                  {make.isPending ? t('book.calendar.busy') : t('book.calendar.create')}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
