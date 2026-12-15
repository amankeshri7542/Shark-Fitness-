import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { AnalyticsOverview, KeyFigures } from '@shark/contracts/analytics';
import { zonedDay } from '@shark/domain';
import { ApiError, OfflineError, api } from '../lib/api';
import { moduleLabel, useT, type T } from '../lib/i18n';
import { isNotLicensed } from '../lib/membership-changes';
import { useOnline } from '../lib/realtime';
import { useBranchTimeZone, usePermission } from '../lib/store';
import { EmptyState, ErrorState, Label, PermissionState, Skeleton } from '../ui/console';
import { Page } from '../ui/shell';
import { count, money, presetRange } from './analytics/shared';

/* ============================================================================
   The owner's phone summary (S10): today and the month so far, for everything
   the reader can see, then one line per region or branch that opens the full
   analytics there.

   It is a route of the console, not a second app: the console already signs
   people in, holds their role and branch reach and works at 360 px, so a
   phone needs a page laid out for it and nothing else. One column, no
   tables, no horizontal scroll; each figure is a label above a number. It
   reads the same overview endpoint as the full screen, so the two never
   disagree.
   ========================================================================= */

export default function AnalyticsMobileScreen() {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const canView = usePermission('report.view');
  const [today] = useState(() => zonedDay(Date.now(), timeZone));
  const month = presetRange('month', today);

  const todayQuery = useQuery({
    queryKey: ['analytics', 'mobile', 'today', today],
    queryFn: () => api<AnalyticsOverview>(`/admin/reports/analytics/overview?from=${today}&to=${today}`),
    enabled: canView,
    staleTime: 60_000,
  });
  const monthQuery = useQuery({
    queryKey: ['analytics', 'mobile', 'month', month.from, month.to],
    queryFn: () => api<AnalyticsOverview>(`/admin/reports/analytics/overview?from=${month.from}&to=${month.to}`),
    enabled: canView,
    staleTime: 60_000,
  });

  if (!canView) {
    return (
      <Page title={t('analytics.mobile.title')}>
        <PermissionState what={t('analytics.noPermission')} />
      </Page>
    );
  }

  const error = todayQuery.error ?? monthQuery.error;
  let body;
  if (isNotLicensed(error)) {
    body = (
      <div role="status" className="flex flex-col items-start gap-1.5 p-4">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
      </div>
    );
  } else if (todayQuery.isLoading || monthQuery.isLoading) {
    body = (
      <div aria-busy="true" aria-label={t('analytics.loading')} className="flex flex-col gap-px bg-line">
        <Skeleton className="h-32" />
        <Skeleton className="h-48" />
      </div>
    );
  } else if (error || !todayQuery.data || !monthQuery.data) {
    body = (
      <ErrorState
        title={t('analytics.error')}
        body={error instanceof OfflineError || !online ? t('analytics.offline') : error instanceof ApiError ? error.message : t('analytics.errorBody')}
        onRetry={() => {
          void todayQuery.refetch();
          void monthQuery.refetch();
        }}
        {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
        error={todayQuery.error}
      />
    );
  } else if (monthQuery.data.meta.scope.branchIds.length === 0) {
    // A role with the permission but no branch to read: nothing to sum, not a column of zeros.
    body = <EmptyState title={t('analytics.empty.title')} body={t('analytics.empty.body')} />;
  } else {
    const currency = monthQuery.data.meta.currency;
    const children = monthQuery.data.children;
    body = (
      <div className="flex max-w-[480px] flex-col gap-5 p-4">
        <Block t={t} title={t('analytics.mobile.today')} figures={todayQuery.data.figures} currency={currency} />
        <Block t={t} title={t('analytics.mobile.month')} figures={monthQuery.data.figures} currency={currency} />
        {monthQuery.data.meta.scope.partial ? <p className="text-[12px] text-foam-50">{t('analytics.partial')}</p> : null}
        {children.length ? (
          <section aria-label={t('analytics.mobile.branches')}>
            <Label>{t('analytics.mobile.branches')}</Label>
            <ul className="mt-1.5 flex flex-col gap-px bg-line">
              {children.map((child) => (
                <li key={`${child.level}:${child.regionId ?? ''}:${child.branchId ?? ''}`} className="bg-panel p-3">
                  <Link
                    to="/analytics"
                    search={{ view: 'overview', from: month.from, to: month.to, ...(child.level === 'region' ? { regionId: child.regionId ?? 'none' } : { branchId: child.branchId ?? '' }) }}
                    aria-label={t('analytics.drill', { name: child.name })}
                    className="flex min-h-11 flex-col gap-1 text-sonar"
                  >
                    <span className="text-[14px]">{child.name}</span>
                    <span className="text-[12px] tabular-nums text-foam-65">
                      {t('analytics.figure.collected')} {money(t, child.figures.collectedMinor, currency)} · {t('analytics.figure.newMembers')}{' '}
                      {count(child.figures.newMembers)} · {t('analytics.figure.visits')} {count(child.figures.visits)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <p className="text-[11px] text-foam-45">{t('analytics.mobile.asOf')}</p>
        <Link to="/analytics" search={{ view: 'overview', from: month.from, to: month.to }} className="min-h-11 text-[13px] text-sonar underline-offset-2 hover:underline">
          {t('analytics.mobile.full')}
        </Link>
      </div>
    );
  }

  return (
    <Page title={t('analytics.mobile.title')} kicker={t('analytics.mobile.kicker')}>
      {body}
    </Page>
  );
}

function Block({ t, title, figures, currency }: { t: T; title: string; figures: KeyFigures; currency: string }) {
  const items = [
    { label: t('analytics.figure.collected'), value: money(t, figures.collectedMinor, currency) },
    { label: t('analytics.figure.billed'), value: money(t, figures.billedMinor, currency) },
    { label: t('analytics.figure.newMembers'), value: count(figures.newMembers) },
    { label: t('analytics.figure.renewals'), value: count(figures.renewals) },
    { label: t('analytics.figure.churned'), value: count(figures.churned) },
    { label: t('analytics.figure.visits'), value: count(figures.visits) },
    { label: t('analytics.figure.leads'), value: count(figures.leads) },
    { label: t('analytics.figure.overdue90'), value: money(t, figures.overdue90Minor, currency) },
  ];
  return (
    <section aria-label={title}>
      <Label>{title}</Label>
      <dl className="mt-1.5 grid grid-cols-2 gap-px bg-line">
        {items.map((item) => (
          <div key={item.label} className="min-w-0 bg-panel p-3">
            <dt className="text-[11px] text-foam-50">{item.label}</dt>
            <dd className="break-words text-[17px] tabular-nums">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
