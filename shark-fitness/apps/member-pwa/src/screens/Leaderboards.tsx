import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeaderboardView, PrBoardEntry, PrBoardView } from '@shark/contracts';
import { formatCalendarDate, formatDate } from '../lib/format';
import { ApiError, api } from '../lib/api';
import { useCommunityT, type CommunityT } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { useMemberTimeZone } from '../lib/store';
import { CommunityLoadFailure, CommunityLoading, Notice } from '../ui/CommunityStates';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Button, Chip, Display, EmptyState, ErrorState, Label, Panel, SectionRule, Segmented, Skeleton, cx } from '../ui/primitives';

/* ============================================================================
   Leaderboards and the PR board (S08), privacy first: a member appears only
   after choosing to (the `community_visibility` consent), by display name,
   and members under 18 never appear. The rank shown to someone who has not
   opted in is theirs alone. Only visits and finished workouts are ranked
   (PF-GAME-004): never weight lifted or body measurements.
   ========================================================================= */

type Metric = LeaderboardView['metric'];
type Scope = LeaderboardView['scope'];

export default function LeaderboardsScreen() {
  const t = useCommunityT();
  const zone = useMemberTimeZone();
  const online = useOnline();
  const queryClient = useQueryClient();
  const [metric, setMetric] = useState<Metric>('visits');
  const [scope, setScope] = useState<Scope>('branch');
  const [exerciseId, setExerciseId] = useState<string | null>(null);
  const [consentFailed, setConsentFailed] = useState<string | null>(null);

  const board = useQuery({
    queryKey: ['community', 'leaderboard', metric, scope],
    queryFn: () => api<LeaderboardView>(`/member/engagement/leaderboards?metric=${metric}&scope=${scope}`),
  });
  const prs = useQuery({
    queryKey: ['community', 'pr-board', scope, exerciseId],
    queryFn: () =>
      api<PrBoardView>(`/member/engagement/pr-board?scope=${scope}${exerciseId ? `&exerciseId=${encodeURIComponent(exerciseId)}` : ''}`),
  });

  const setVisible = useMutation({
    mutationFn: (granted: boolean) => api('/me/consents', { method: 'PUT', body: { purpose: 'community_visibility', granted } }),
    onMutate: () => setConsentFailed(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['community'] });
      void queryClient.invalidateQueries({ queryKey: ['consents'] });
    },
    onError: (error) => setConsentFailed(error instanceof ApiError ? error.message : ''),
  });

  // The first look waits for the board; later switches keep the screen and show their own loading.
  if (board.isLoading && !board.data) return <CommunityLoading label={t('leaders.loading')} />;
  if (board.error || !board.data) {
    return (
      <CommunityLoadFailure
        error={board.error}
        heading={t('leaders.title')}
        title={t('leaders.error.title')}
        body={t('leaders.error.body')}
        onRetry={() => void board.refetch()}
      />
    );
  }

  const view = board.data;
  const scoreLabel = (score: number): string =>
    view.metric === 'visits' ? t('leaders.score.visits', { count: score }) : t('leaders.score.workouts', { count: score });

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('leaders.title')}</Display>

          <VisibilityPanel
            t={t}
            optedIn={view.me.optedIn}
            minor={view.me.minor}
            busy={setVisible.isPending || !online}
            onChange={(granted) => setVisible.mutate(granted)}
          />
          {consentFailed !== null ? <Notice tone="bad" title={t('leaders.consentFailed')} body={consentFailed || null} /> : null}

          <div className="flex flex-col gap-2">
            <Label>{t('leaders.scope.label')}</Label>
            <Segmented<Scope>
              value={scope}
              onChange={(next) => {
                setScope(next);
                setExerciseId(null);
              }}
              options={[
                { value: 'branch', label: t('leaders.scope.branch') },
                { value: 'gym', label: t('leaders.scope.gym') },
              ]}
            />
          </div>

          <section aria-labelledby="leaders-board" className="flex flex-col gap-2">
            <SectionRule>
              <span id="leaders-board">{t('leaders.month', { month: formatCalendarDate(`${view.month}-01`, 'month') })}</span>
            </SectionRule>
            <Segmented<Metric>
              value={metric}
              onChange={setMetric}
              options={[
                { value: 'visits', label: t('leaders.metric.visits') },
                { value: 'workouts', label: t('leaders.metric.workouts') },
              ]}
            />
            <p className="text-[12px] leading-relaxed text-foam-50">{t('leaders.fairness')}</p>
            {view.me.minor ? null : (
              <p className="text-[13px] text-foam-80">
                {view.me.rank !== null
                  ? t('leaders.mine.ranked', { rank: view.me.rank, score: scoreLabel(view.me.score) })
                  : t('leaders.mine.unranked', { score: scoreLabel(view.me.score) })}
              </p>
            )}
            {view.entries.length === 0 ? (
              <EmptyState title={t('leaders.empty.title')} body={t('leaders.empty.body')} />
            ) : (
              <ol className="flex flex-col border border-line">
                {view.entries.map((entry) => (
                  <li
                    key={`${entry.rank}-${entry.name}-${entry.me ? 'me' : ''}`}
                    className={cx('flex min-h-11 items-center gap-3 border-b border-line px-3 py-2 last:border-b-0', entry.me && 'bg-wash-sonar')}
                  >
                    <span className="w-14 flex-none font-utility text-[12px] text-foam-65">{t('leaders.rank', { rank: entry.rank })}</span>
                    <span aria-hidden="true" className="grid h-8 w-8 flex-none place-items-center border border-line font-utility text-[11px]">
                      {entry.initials}
                    </span>
                    <span className="min-w-0 flex-1 break-words text-[14px]">{entry.name}</span>
                    {entry.me ? <Chip tone="accent">{t('leaders.you')}</Chip> : null}
                    <span className="flex-none font-utility text-[12px] text-foam-80">{scoreLabel(entry.score)}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <PrBoard
            t={t}
            query={prs}
            timeZone={zone}
            exerciseId={exerciseId}
            onExercise={setExerciseId}
          />
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

function VisibilityPanel({
  t,
  optedIn,
  minor,
  busy,
  onChange,
}: {
  t: CommunityT;
  optedIn: boolean;
  minor: boolean;
  busy: boolean;
  onChange: (granted: boolean) => void;
}) {
  if (minor) {
    return (
      <Panel className="p-3.5" role="status">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('leaders.minor')}</p>
      </Panel>
    );
  }
  if (optedIn) {
    return (
      <Panel className="flex flex-col items-start gap-2 p-3.5">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('leaders.optOut.body')}</p>
        <Button variant="outline" disabled={busy} onClick={() => onChange(false)}>
          {t('leaders.optOut.action')}
        </Button>
      </Panel>
    );
  }
  return (
    <Panel tone="accent" className="flex flex-col items-start gap-2 p-3.5">
      <Display size="sm" as="h2">
        {t('leaders.optIn.title')}
      </Display>
      <p className="text-[13px] leading-relaxed text-foam-80">{t('leaders.optIn.body')}</p>
      <Button variant="cta" disabled={busy} onClick={() => onChange(true)}>
        {t('leaders.optIn.action')}
      </Button>
    </Panel>
  );
}

function PrBoard({
  t,
  query,
  timeZone,
  exerciseId,
  onExercise,
}: {
  t: CommunityT;
  query: { data?: PrBoardView; isLoading: boolean; error: unknown; refetch: () => unknown };
  timeZone: string;
  exerciseId: string | null;
  onExercise: (id: string | null) => void;
}) {
  return (
    <section aria-labelledby="leaders-prs" className="flex flex-col gap-2">
      <SectionRule>
        <span id="leaders-prs">{t('prs.title')}</span>
      </SectionRule>
      {query.isLoading ? (
        <div role="status" aria-label={t('prs.loading')} className="flex flex-col gap-2">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : query.error || !query.data ? (
        <ErrorState error={query.error} title={t('prs.error')} body={t('leaders.error.body')} retryLabel={t('community.retry')} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {query.data.exercises.length > 0 ? (
            <label className="flex flex-col gap-1.5">
              <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('prs.exercise.label')}</span>
              <select
                className="sf-field min-h-11"
                value={exerciseId ?? ''}
                onChange={(event) => onExercise(event.target.value || null)}
              >
                <option value="">{t('prs.exercise.all')}</option>
                {query.data.exercises.map((exercise) => (
                  <option key={exercise.id} value={exercise.id}>
                    {exercise.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {query.data.entries.length === 0 ? (
            <EmptyState title={t('prs.empty.title')} body={t('prs.empty.body')} />
          ) : (
            <ul className="flex flex-col gap-2">
              {query.data.entries.map((entry) => (
                <PrRow key={entry.recordId} t={t} entry={entry} timeZone={timeZone} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function PrRow({ t, entry, timeZone }: { t: CommunityT; entry: PrBoardEntry; timeZone: string }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [failed, setFailed] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (on: boolean) =>
      api<{ highFives: number; highFivedByMe: boolean }>(`/member/engagement/pr-board/${encodeURIComponent(entry.recordId)}/high-five`, {
        method: on ? 'POST' : 'DELETE',
        ...(on ? { body: {} } : {}),
      }),
    onMutate: () => setFailed(null),
    onSuccess: (result) => {
      queryClient.setQueriesData<PrBoardView>({ queryKey: ['community', 'pr-board'] }, (current) =>
        current
          ? { ...current, entries: current.entries.map((row) => (row.recordId === entry.recordId ? { ...row, ...result } : row)) }
          : current,
      );
    },
    onError: (error) => setFailed(error instanceof ApiError ? error.message : ''),
  });

  return (
    <li>
      <Panel tone={entry.me ? 'accent' : 'plain'} className="flex flex-col gap-2 p-3.5">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="grid h-9 w-9 flex-none place-items-center border border-line font-utility text-[11px]">
            {entry.initials}
          </span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-[14px] font-semibold">{entry.name}</p>
            <p className="break-words text-[12px] text-foam-50">{entry.exerciseName}</p>
          </div>
          {entry.me ? <Chip tone="accent">{t('leaders.you')}</Chip> : null}
          <span className="flex-none font-utility text-[13px] text-sonar">{entry.display}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-foam-50">
          <span>{formatDate(entry.achievedAt, timeZone, 'medium')}</span>
          {entry.previousDisplay ? <span>{t('prs.previous', { previous: entry.previousDisplay })}</span> : null}
          <span>{t('prs.highFives', { count: entry.highFives })}</span>
        </div>
        {failed !== null ? <Notice tone="bad" title={t('prs.highFive.failed')} body={failed || null} /> : null}
        {entry.me ? null : (
          <div>
            <Button
              variant={entry.highFivedByMe ? 'cta' : 'outline'}
              aria-pressed={entry.highFivedByMe}
              aria-label={
                entry.highFivedByMe
                  ? t('prs.highFive.undo', { name: entry.name })
                  : t('prs.highFive.label', { name: entry.name, exercise: entry.exerciseName })
              }
              disabled={!online || toggle.isPending}
              onClick={() => toggle.mutate(!entry.highFivedByMe)}
            >
              {entry.highFivedByMe ? t('prs.highFived') : t('prs.highFive')}
            </Button>
          </div>
        )}
      </Panel>
    </li>
  );
}
