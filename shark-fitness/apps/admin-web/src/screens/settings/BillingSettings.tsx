import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DunningSchedule } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { Button, Chip, ErrorState, Field, Label, Panel, Skeleton, Toolbar } from '../../ui/console';

/* ============================================================================
   Settings → Billing (S04): the gym's payment reminder (dunning) schedule.

   Which days after a failed payment the member is reminded is a business
   decision, so it is the owner's (`settings.manage`) and starts as Shark's
   shipped default until they save something else. The screen checks the
   same rules the server does (ascending, no repeats, whole days within the
   limit, at most the maximum number of steps) so the owner sees the problem
   before saving; the server's answer still wins.

   A saved change applies to cases opened afterwards. The screen says how many
   cases are running now and that they keep the schedule they started with.
   ========================================================================= */

export const DUNNING_SCHEDULE_KEY = ['settings', 'dunning-schedule'] as const;

/** The first problem with a draft, in the owner's words, or null. */
export function scheduleProblem(t: T, draft: string[], schedule: Pick<DunningSchedule, 'maxSteps' | 'maxOffsetDays'>): string | null {
  if (draft.length === 0) return t('settings.dunning.problem.empty');
  if (draft.length > schedule.maxSteps) return t('settings.dunning.problem.tooMany', { max: schedule.maxSteps });
  const days = draft.map((value) => (value.trim() === '' ? Number.NaN : Number(value)));
  if (days.some((day) => !Number.isInteger(day) || day < 0 || day > schedule.maxOffsetDays)) {
    return t('settings.dunning.problem.range', { max: schedule.maxOffsetDays });
  }
  for (let i = 1; i < days.length; i += 1) {
    if ((days[i] as number) <= (days[i - 1] as number)) return t('settings.dunning.problem.order');
  }
  return null;
}

export default function BillingSettings({ canManage }: { canManage: boolean }) {
  const t = useT();
  const query = useQuery({
    queryKey: DUNNING_SCHEDULE_KEY,
    queryFn: () => api<DunningSchedule>('/admin/billing/dunning-schedule'),
    enabled: canManage,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 p-6">
        <Label>{t('settings.dunning.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('settings.dunning.noPermission.body')}</p>
      </div>
    );
  }
  if (query.isLoading) return <Skeleton className="h-64" />;
  if (query.error || !query.data) {
    const error = query.error;
    return (
      <ErrorState
        title={t('settings.dunning.error.title')}
        body={error instanceof ApiError ? error.message : t('settings.dunning.error.body')}
        {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
        onRetry={() => void query.refetch()}
        error={query.error}
      />
    );
  }
  return <ScheduleEditor schedule={query.data} />;
}

function ScheduleEditor({ schedule }: { schedule: DunningSchedule }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string[]>(schedule.offsetsDays.map(String));
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const problem = scheduleProblem(t, draft, schedule);
  const unchanged = draft.join(',') === schedule.offsetsDays.join(',');

  const save = useMutation({
    mutationFn: (offsetsDays: number[]) =>
      api<DunningSchedule>('/admin/billing/dunning-schedule', { method: 'PUT', body: { offsetsDays } }),
    onSuccess: (saved) => {
      setFailure(null);
      setNotice(t('settings.dunning.saved'));
      setDraft(saved.offsetsDays.map(String));
      queryClient.setQueryData(DUNNING_SCHEDULE_KEY, saved);
    },
    onError: (error) => {
      setNotice(null);
      setFailure(error instanceof ApiError ? error.message : t('settings.dunning.failed'));
    },
  });

  const edit = (next: string[]): void => {
    setNotice(null);
    setDraft(next);
  };

  return (
    <section aria-label={t('settings.dunning.title')}>
      <Toolbar>
        <Label>{t('settings.dunning.title')}</Label>
        <Chip tone={schedule.source === 'tenant' ? 'accent' : 'neutral'}>
          {schedule.source === 'tenant' ? t('settings.dunning.source.tenant') : t('settings.dunning.source.default')}
        </Chip>
      </Toolbar>
      <p className="max-w-[80ch] border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">
        {t('settings.dunning.intro')}
      </p>

      <ol className="flex flex-col">
        {draft.map((value, index) => (
          <li key={index} className="flex flex-wrap items-end gap-3 border-b border-line-10 px-3.5 py-2.5">
            <Field
              label={t('settings.dunning.step', { number: index + 1 })}
              hint={index === 0 ? t('settings.dunning.stepHint') : undefined}
              type="number"
              inputMode="numeric"
              min={0}
              max={schedule.maxOffsetDays}
              step={1}
              value={value}
              className="!w-auto min-w-[260px]"
              onChange={(e) => edit(draft.map((entry, i) => (i === index ? e.target.value : entry)))}
            />
            <Button
              variant="ghost"
              aria-label={t('settings.dunning.removeNamed', { number: index + 1 })}
              disabled={draft.length <= 1}
              onClick={() => edit(draft.filter((_, i) => i !== index))}
            >
              {t('settings.dunning.remove')}
            </Button>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap gap-2 border-b border-line px-3.5 py-2.5">
        <Button
          variant="outline"
          disabled={draft.length >= schedule.maxSteps}
          onClick={() => {
            const last = Number(draft.at(-1));
            edit([...draft, Number.isInteger(last) ? String(Math.min(last + 1, schedule.maxOffsetDays)) : '']);
          }}
        >
          {t('settings.dunning.add')}
        </Button>
        <Button variant="ghost" onClick={() => edit(schedule.defaultOffsetsDays.map(String))}>
          {t('settings.dunning.useDefault', { days: schedule.defaultOffsetsDays.join(', ') })}
        </Button>
      </div>

      {problem ? (
        <p role="alert" className="border-b border-line px-3.5 py-2.5 text-[12px] text-chum">
          {problem}
        </p>
      ) : null}

      <div className="flex flex-col items-start gap-2 px-3.5 py-3">
        <p className="max-w-[80ch] text-[12px] leading-relaxed text-foam-65">
          {t('settings.dunning.appliesTo', { count: schedule.openCases })}
        </p>
        <Button
          variant="cta"
          disabled={problem !== null || unchanged}
          pending={save.isPending}
          pendingLabel={t('settings.dunning.saving')}
          onClick={() => save.mutate(draft.map(Number))}
        >
          {t('settings.dunning.save')}
        </Button>
      </div>

      {notice ? (
        <Panel tone="good" className="border-t border-line">
          <p role="status" className="px-3.5 py-2.5 text-[12px]">
            {notice}
          </p>
        </Panel>
      ) : null}
      {failure ? (
        <Panel tone="bad" className="border-t border-line">
          <p role="alert" className="px-3.5 py-2.5 text-[12px]">
            {failure}
          </p>
        </Panel>
      ) : null}
    </section>
  );
}
