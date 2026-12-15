import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ScheduleFeedView, ScheduleFeedsView } from '@shark/contracts';
import { formatDateTime } from '@shark/domain/format';
import { API_ORIGIN, api } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-errors';
import { useT } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useBranchTimeZone, usePermission } from '../../lib/store';
import { Button, EmptyState, Panel, PermissionState, Skeleton } from '../../ui/console';
import { LoadError } from '../Trainer';

/* ============================================================================
   Calendar links (S09), on Your account. A staff member's own schedule
   (classes they teach, PT sessions, shifts) and, for those who manage the
   schedule, each branch's class timetable, as addresses a calendar app
   subscribes to. The address is the credential: it is shown once, when it is
   made; a new link stops the old one, and Turn off stops it outright. The
   feeds carry no member names.
   ========================================================================= */

export function CalendarLinks() {
  const t = useT();
  const canView = usePermission('schedule.view');
  const feeds = useQuery({ enabled: canView, queryKey: ['schedule-feeds'], queryFn: () => api<ScheduleFeedsView>('/admin/schedule/feeds') });

  let body: React.ReactNode;
  if (!canView) body = <PermissionState what={t('calendarLinks.noPermission')} />;
  else if (feeds.isLoading) {
    body = (
      <div className="p-3.5" aria-label={t('calendarLinks.loading')}>
        <Skeleton className="h-16" />
      </div>
    );
  } else if (feeds.error || !feeds.data) {
    body = <LoadError t={t} title={t('calendarLinks.error')} error={feeds.error} onRetry={() => void feeds.refetch()} />;
  } else if (!feeds.data.mine && feeds.data.branches.length === 0) {
    body = <EmptyState title={t('calendarLinks.title')} body={t('calendarLinks.empty')} />;
  } else {
    body = (
      <ul className="flex flex-col divide-y divide-line">
        {feeds.data.mine ? <FeedRow title={t('calendarLinks.mine')} hint={t('calendarLinks.mineHint')} feed={feeds.data.mine} path="/admin/schedule/feeds/mine" /> : null}
        {feeds.data.branches.map((branch) => (
          <FeedRow
            key={branch.branchId}
            title={t('calendarLinks.branch', { name: branch.name })}
            feed={branch}
            path={`/admin/schedule/feeds/branches/${encodeURIComponent(branch.branchId)}`}
          />
        ))}
      </ul>
    );
  }

  return (
    <Panel title={t('calendarLinks.title')}>
      <p className="px-3.5 pt-3.5 text-[12px] leading-relaxed text-foam-65">{t('calendarLinks.intro')}</p>
      {body}
    </Panel>
  );
}

function FeedRow({ title, hint, feed, path }: { title: string; hint?: string; feed: ScheduleFeedView; path: string }) {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const errorText = useApiErrorText();
  const queryClient = useQueryClient();
  const [address, setAddress] = useState<string | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['schedule-feeds'] });
  const make = useMutation({
    mutationFn: () => api<ScheduleFeedView>(`${path}/reset`, { method: 'POST', body: {} }),
    onSuccess: (answer) => {
      setAddress(answer.path ? feedAddress(answer.path) : null);
      refresh();
    },
  });
  const stop = useMutation({
    mutationFn: () => api(path, { method: 'DELETE' }),
    onSuccess: () => {
      setAddress(null);
      refresh();
    },
  });
  const error = make.error ?? stop.error;

  return (
    <li className="flex flex-col gap-2 p-3.5">
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] font-semibold">{title}</span>
        {hint ? <span className="text-[12px] text-foam-65">{hint}</span> : null}
        <span className="text-[12px] text-foam-65">
          {feed.active && feed.createdAt ? t('calendarLinks.on', { when: formatDateTime(feed.createdAt, timeZone) }) : t('calendarLinks.off')}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!online || stop.isPending} pending={make.isPending} onClick={() => make.mutate()}>
          {feed.active ? t('calendarLinks.remake') : t('calendarLinks.make')}
        </Button>
        {feed.active ? (
          <Button variant="ghost" disabled={!online || make.isPending} pending={stop.isPending} onClick={() => stop.mutate()}>
            {t('calendarLinks.turnOff')}
          </Button>
        ) : null}
      </div>
      {address ? (
        <div className="flex flex-col gap-1">
          <label className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45" htmlFor={`${path}-address`}>
            {t('calendarLinks.address')}
          </label>
          <input id={`${path}-address`} readOnly value={address} className="sf-field !min-h-9 !text-[12px]" onFocus={(event) => event.currentTarget.select()} />
          <p className="text-[11px] text-foam-45">{t('calendarLinks.copyHint')}</p>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-[12px] text-chum">{errorText(error, t('data.failed'))}</p> : null}
    </li>
  );
}

/** The feed's full address, on the API's origin (the console's own in one-origin deployments). */
export function feedAddress(path: string): string {
  return `${API_ORIGIN || window.location.origin}${path}`;
}
