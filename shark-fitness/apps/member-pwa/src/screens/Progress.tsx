import { PhotosSection } from './progress/PhotosSection';
import { WearablesLink } from './community/Links';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../lib/api';
import { useCopy } from '../lib/store';
import { useT } from '../lib/i18n';
import { useProgressT } from './progress/copy';
import { useUnits, type Units } from '../lib/preferences';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import {
  Bar,
  Button,
  Chip,
  Display,
  EmptyState,
  ErrorState,
  Eyebrow,
  Label,
  Metric,
  Panel,
  Seam,
  SeamCell,
  SectionRule,
  Skeleton,
  cx,
} from '../ui/primitives';

interface RecoveryRegion {
  muscle: string;
  label: string;
  side: 'front' | 'back';
  recoveredPct: number;
  lastWorkedLabel: string;
  setsLast7d: number;
  note: string;
}

interface ProgressPayload {
  rangeWeeks: number;
  branchName: string;
  tonnageChangePct: number;
  adherencePct: number;
  newPrCount: number;
  weeklyTonnage: Array<{ label: string; value: number; estimated: boolean }>;
  attendance: Array<{ label: string; sessions: number; planned: number; branchClosed: boolean }>;
  averageSessionsPerWeek: number;
  weeklyTarget: number;
  latestMeasurement: { takenOn: string; weightKg: number | null; bodyFatPct: number | null; leanMassKg: number | null } | null;
  measurementTrend: Array<{ label: string; value: number }>;
  bodyComposition: {
    takenOn: string;
    comparedWith: string | null;
    // Numbers from the API (routes/member/progress.ts); load is in kg.
    items: Array<{
      label: string;
      value: number | string | null;
      unit: string | null;
      delta: number | string | null;
      improving?: boolean | null;
      lowerIsBetter?: boolean;
    }>;
  } | null;
  goals: Array<{
    id: string;
    title: string;
    current: number;
    target: number;
    unit: string;
    targetDate: string;
    progressPct: number;
    onTrack: boolean;
    paceWarning: string | null;
  }>;
  insufficientData: string | null;
  estimateNote: string;
}

interface Records {
  items: Array<{ id: string; exerciseName: string; display: string; delta: string | null; achievedAt: string }>;
}

export default function ProgressScreen() {
  const copy = useCopy('progress');
  const t = useProgressT();
  const common = useT();
  const units = useUnits();
  const [region, setRegion] = useState<string>('chest');

  const progress = useQuery({
    queryKey: ['progress'],
    queryFn: () => api<ProgressPayload>('/member/progress'),
  });

  const recovery = useQuery({
    queryKey: ['progress', 'recovery'],
    queryFn: () => api<RecoveryRegion[] | { regions: RecoveryRegion[] }>('/member/progress/recovery'),
  });

  const records = useQuery({
    queryKey: ['progress', 'records'],
    queryFn: () => api<Records>('/member/progress/records'),
  });

  if (progress.isLoading) return <ProgressSkeleton />;

  if (progress.error || !progress.data) {
    return (
      <ScreenBody>
        <Stack>
          <ErrorState error={progress.error}
            title={t('progress.error.title')}
            body={t('progress.error.body')}
            retryLabel={common('common.retry')}
            onRetry={() => void progress.refetch()}
            requestId={progress.error instanceof ApiError ? progress.error.requestId : undefined}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const d = progress.data;
  const regions = Array.isArray(recovery.data) ? recovery.data : (recovery.data?.regions ?? []);
  const selected = regions.find((r) => r.muscle === region) ?? regions[0] ?? null;
  const peakTonnage = Math.max(1, ...d.weeklyTonnage.map((w) => w.value));

  return (
    <ScreenBody>
      <Surface>
        <Stack className="md:grid md:grid-cols-2 md:items-start md:gap-4">
          <div className="md:col-span-2">
            <Eyebrow>{t('progress.eyebrow', { count: d.rangeWeeks })}</Eyebrow>
            <Display size="lg" className="mt-1.5">
              {copy('progressTitle')}
            </Display>
          </div>

          <WearablesLink className="md:col-span-2" />
          {d.insufficientData ? (
            <EmptyState
              title={t('progress.notEnough')}
              body={d.insufficientData}
            />
          ) : (
            <>
              {/* Tonnage trend */}
              <Panel className="p-3.5 md:col-span-2">
                <div className="flex h-[120px] items-end gap-1.5">
                  {d.weeklyTonnage.map((week, i) => {
                    const recent = i >= d.weeklyTonnage.length - 2;
                    return (
                      <div key={week.label} className="flex h-full flex-1 flex-col justify-end gap-1.5">
                        <div
                          className={cx('w-full', recent ? 'bg-sonar' : 'bg-[rgba(120,190,215,.35)]')}
                          style={{ height: `${Math.max(2, (week.value / peakTonnage) * 100)}%` }}
                          title={`${week.label}: ${units.format(week.value, 0)}`}
                        />
                        <span className="text-center text-[9px] tracking-[0.04em] text-foam-50">{week.label}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="mt-3 flex gap-5 border-t border-line pt-2.5">
                  <div>
                    <Metric value={`${d.tonnageChangePct > 0 ? '+' : ''}${d.tonnageChangePct}%`} size="sm" />
                    <Label className="mt-0.5 block">{t('progress.tonnage')}</Label>
                  </div>
                  <div>
                    <Metric value={`${d.adherencePct}%`} size="sm" />
                    <Label className="mt-0.5 block">{t('progress.adherence')}</Label>
                  </div>
                  <div>
                    <Metric value={d.newPrCount} size="sm" tone="accent" />
                    <Label className="mt-0.5 block">{t('progress.prs')}</Label>
                  </div>
                </div>
              </Panel>

              {/* Recovery map — the signature member visualisation. */}
              <div>
                <SectionRule>{t('progress.recovery.title')}</SectionRule>
                <Panel className="p-3.5">
                  <p className="mb-3 text-[12px] text-foam-50">{t('progress.recovery.hint')}</p>
                  {regions.length > 0 ? (
                    <label className="mb-3 flex flex-col gap-1.5">
                      <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-65">
                        {t('progress.recovery.pick')}
                      </span>
                      <select
                        className="sf-field min-h-11 w-full"
                        value={selected?.muscle ?? ''}
                        onChange={(event) => setRegion(event.target.value)}
                      >
                        {regions.map((r) => (
                          <option key={r.muscle} value={r.muscle}>
                            {t('progress.recovery.region', { label: r.label, percent: r.recoveredPct })}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <div className="flex items-start gap-3">
                    <div className="flex flex-none gap-2.5">
                      <BodyMap side="front" regions={regions} selected={region} onSelect={setRegion} />
                      <BodyMap side="back" regions={regions} selected={region} onSelect={setRegion} />
                    </div>

                    <div className="min-w-0 flex-1">
                      {selected ? (
                        <Panel className="p-2.5">
                          <div className="font-utility text-[15px] font-semibold">{selected.label}</div>
                          <div className="mt-1 flex items-baseline gap-1.5">
                            <Metric value={`${selected.recoveredPct}%`} size="md" tone="accent" />
                            <span className="text-[11px] text-foam-50">{t('progress.recovery.recovered')}</span>
                          </div>
                          <Bar
                            className="mt-2"
                            value={selected.recoveredPct}
                            tone={selected.recoveredPct < 45 ? 'warn' : 'accent'}
                          />
                          <p className="mt-2 text-[11px] leading-relaxed text-foam-50">{selected.note}</p>
                          <p className="mt-1.5 font-utility text-[10px] uppercase tracking-[0.1em] text-foam-35">
                            {t('progress.recovery.last', { when: selected.lastWorkedLabel })}
                          </p>
                        </Panel>
                      ) : recovery.isLoading ? (
                        <Skeleton className="h-24 w-full" />
                      ) : recovery.error ? (
                        // A failed estimate is not "nothing logged".
                        <div className="flex flex-col items-start gap-2">
                          <p className="text-[12px] text-foam-65">{t('progress.recovery.failed')}</p>
                          <Button variant="outline" size="sm" onClick={() => void recovery.refetch()}>
                            {common('common.retry')}
                          </Button>
                        </div>
                      ) : (
                        <p className="text-[12px] text-foam-45">{t('progress.recovery.none')}</p>
                      )}
                      <p className="mt-2 text-[10px] leading-relaxed text-foam-35">
                        {t('progress.recovery.estimate')}
                      </p>
                    </div>
                  </div>
                </Panel>
              </div>

              {/* Personal records */}
              <div>
                <SectionRule>{copy('prTitle')}</SectionRule>
                {records.isLoading ? (
                  <Skeleton className="h-24 w-full" />
                ) : records.error ? (
                  // A failed load is not "no records yet".
                  <ErrorState error={records.error}
                    title={t('progress.records.error.title')}
                    body={t('progress.records.error.body')}
                    retryLabel={common('common.retry')}
                    onRetry={() => void records.refetch()}
                    requestId={records.error instanceof ApiError ? records.error.requestId : undefined}
                  />
                ) : records.data && records.data.items.length > 0 ? (
                  <div className="flex flex-col gap-2">
                    {records.data.items.slice(0, 6).map((pr) => (
                      <div
                        key={pr.id}
                        className="flex items-center gap-3 border-l-2 border-sonar bg-wash-sonar-soft px-3 py-2.5"
                      >
                        <span className="min-w-0 flex-1 truncate font-utility text-[14px] font-semibold">
                          {pr.exerciseName}
                        </span>
                        <span className="font-display text-[17px] tabular-nums">{units.text(pr.display)}</span>
                        {pr.delta ? (
                          <span className="w-14 text-right text-[11px] text-sonar">{units.text(pr.delta)}</span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    title={t('progress.records.empty.title')}
                    body={t('progress.records.empty.body')}
                  />
                )}
              </div>

              {/* Attendance */}
              <div>
                <SectionRule>{t('progress.attendance.title', { count: d.attendance.length })}</SectionRule>
                <Panel className="p-3.5">
                  <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${d.attendance.length}, 1fr)` }}>
                    {d.attendance.map((week) => (
                      <span
                        key={week.label}
                        title={
                          week.branchClosed
                            ? t('progress.attendance.closed', { week: week.label })
                            : t('progress.attendance.week', { week: week.label, sessions: week.sessions, planned: week.planned })
                        }
                        className={cx(
                          'aspect-square border',
                          week.branchClosed ? 'border-dashed border-line-strong' : 'border-line',
                        )}
                        style={
                          week.branchClosed
                            ? undefined
                            : {
                                background:
                                  week.sessions === 0
                                    ? 'transparent'
                                    : `rgba(70,200,221,${Math.min(0.9, 0.22 + week.sessions * 0.19)})`,
                              }
                        }
                      />
                    ))}
                  </div>
                  <p className="mt-2.5 text-[12px] text-foam-50">
                    {t('progress.attendance.average', { average: d.averageSessionsPerWeek, target: d.weeklyTarget })}
                    {d.attendance.some((w) => w.branchClosed) ? ` ${t('progress.attendance.dashed')}` : ''}
                  </p>
                </Panel>
              </div>

              {/* Body composition */}
              {d.bodyComposition ? (
                <div>
                  <SectionRule>{t('progress.body.title', { date: d.bodyComposition.takenOn })}</SectionRule>
                  <Seam>
                    {d.bodyComposition.items.slice(0, 3).map((item) => (
                      <SeamCell key={item.label}>
                        <Label>{item.label}</Label>
                        <div className="mt-1.5">
                          <Metric
                            value={item.value === null ? '—' : item.unit === 'kg' ? units.value(Number(item.value)) : item.value}
                            unit={(item.unit === 'kg' ? units.unit : item.unit) ?? undefined}
                            size="md"
                          />
                        </div>
                        {item.delta !== null && Number(item.delta) !== 0 ? (
                          <p
                            className={cx(
                              'mt-1 text-[11px]',
                              (item.improving ?? null) === null ? 'text-foam-45' : item.improving ? 'text-kelp' : 'text-flare',
                            )}
                          >
                            {signedDelta(item.delta, item.unit, units)}
                          </p>
                        ) : null}
                      </SeamCell>
                    ))}
                  </Seam>
                  <p className="mt-2 text-[11px] leading-relaxed text-foam-45">
                    {t('progress.body.private')}
                  </p>
                </div>
              ) : null}

              <PhotosSection />

              {/* Goals */}
              <div>
                <SectionRule>{t('progress.goals.title')}</SectionRule>
                {d.goals.length === 0 ? (
                  <EmptyState
                    title={t('progress.goals.empty.title')}
                    body={t('progress.goals.empty.body')}
                  />
                ) : (
                  <div className="flex flex-col gap-2">
                    {d.goals.map((goal) => (
                      <Panel key={goal.id} className="p-3">
                        <div className="flex items-baseline gap-2">
                          <span className="font-utility text-[14px] font-semibold">{goal.title}</span>
                          <span className="flex-1" />
                          <Chip tone={goal.onTrack ? 'good' : 'warn'}>{goal.onTrack ? t('progress.goals.onTrack') : t('progress.goals.behind')}</Chip>
                        </div>
                        <div className="mt-2 flex items-baseline gap-1.5">
                          <Metric value={goal.unit === 'kg' ? units.value(goal.current) : goal.current} size="sm" />
                          <span className="text-[11px] text-foam-45">
                            {t('progress.goals.of', {
                              target: goal.unit === 'kg' ? units.format(goal.target) : `${goal.target} ${goal.unit}`,
                              date: goal.targetDate,
                            })}
                          </span>
                        </div>
                        <Bar className="mt-2" value={goal.progressPct} tone={goal.onTrack ? 'accent' : 'warn'} />
                        {goal.paceWarning ? (
                          <p className="mt-2 text-[11px] leading-relaxed text-flare">{goal.paceWarning}</p>
                        ) : null}
                      </Panel>
                    ))}
                  </div>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-foam-35 md:col-span-2">{d.estimateNote}</p>
            </>
          )}
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

/**
 * Front and back body diagrams. Regions are absolutely-positioned hit areas
 * over a 74×184 frame — the same construction the prototype used, which keeps
 * every region a real button with a real label rather than an SVG path nobody
 * can tab to.
 */
const FRONT_REGIONS: Array<{ muscle: string; style: React.CSSProperties }> = [
  { muscle: 'front_delt', style: { left: 8, top: 24, width: 16, height: 15 } },
  { muscle: 'side_delt', style: { right: 8, top: 24, width: 16, height: 15 } },
  { muscle: 'chest', style: { left: 24, top: 24, width: 26, height: 22 } },
  { muscle: 'biceps', style: { left: 6, top: 42, width: 13, height: 30 } },
  { muscle: 'forearms', style: { right: 6, top: 42, width: 13, height: 30 } },
  { muscle: 'core', style: { left: 26, top: 48, width: 22, height: 34 } },
  { muscle: 'quads', style: { left: 18, top: 86, width: 17, height: 50 } },
  { muscle: 'calves', style: { left: 20, top: 140, width: 13, height: 34 } },
];

const BACK_REGIONS: Array<{ muscle: string; style: React.CSSProperties }> = [
  { muscle: 'traps', style: { left: 22, top: 22, width: 30, height: 14 } },
  { muscle: 'lats', style: { left: 16, top: 38, width: 42, height: 32 } },
  { muscle: 'triceps', style: { left: 5, top: 40, width: 12, height: 28 } },
  { muscle: 'upper_back', style: { right: 5, top: 40, width: 12, height: 28 } },
  { muscle: 'glutes', style: { left: 20, top: 76, width: 34, height: 22 } },
  { muscle: 'hamstrings', style: { left: 18, top: 102, width: 17, height: 42 } },
  { muscle: 'lower_back', style: { right: 18, top: 102, width: 17, height: 42 } },
];

function BodyMap({ side, regions, selected, onSelect }: {
  side: 'front' | 'back';
  regions: RecoveryRegion[];
  selected: string;
  onSelect: (muscle: string) => void;
}) {
  const t = useProgressT();
  const layout = side === 'front' ? FRONT_REGIONS : BACK_REGIONS;
  const byMuscle = new Map(regions.map((r) => [r.muscle, r]));

  return (
    <div aria-hidden="true">
      <div className="relative h-[184px] w-[74px] border border-line">
        <span aria-hidden="true" className="absolute inset-y-0 left-1/2 w-px bg-line-10" />
        {/* Head */}
        <span
          aria-hidden="true"
          className="absolute border border-line-strong"
          style={{ left: 29, top: 5, width: 16, height: 15 }}
        />
        {layout.map((r) => {
          const data = byMuscle.get(r.muscle);
          // Fill encodes outstanding recovery: the more it is still recovering,
          // the more it is filled in.
          const outstanding = data ? (100 - data.recoveredPct) / 100 : 0;
          const active = selected === r.muscle;
          // A drawing a finger can tap, not a control: its regions are 12-42 px,
          // under the 24 px floor (UX-MEM-003, -005), so the muscle picker
          // below the figures is the control for keyboards and screen readers
          // (WCAG 2.5.8's equivalent-control exception).
          return (
            <span
              key={r.muscle}
              data-muscle={r.muscle}
              onClick={() => data && onSelect(r.muscle)}
              className={cx(
                'absolute border p-0',
                active ? 'border-sonar' : 'border-line-strong',
                data ? 'cursor-pointer' : 'cursor-default opacity-40',
              )}
              style={{
                ...r.style,
                background: `rgba(70,200,221,${(0.06 + outstanding * 0.62).toFixed(2)})`,
              }}
            />
          );
        })}
      </div>
      <div className="mt-1 text-center font-utility text-[9px] uppercase tracking-[0.1em] text-foam-35">{t('progress.recovery.side', { side })}</div>
    </div>
  );
}

function ProgressSkeleton() {
  return (
    <ScreenBody>
      <Stack>
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-9 w-52" />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-32 w-full" />
      </Stack>
    </ScreenBody>
  );
}

/** "+1.2 kg" / "−2.6 lb" / "−0.5 %" from a numeric (or already formatted) delta. */
function signedDelta(delta: number | string | null, unit: string | null, units: Units): string {
  if (delta === null) return '';
  if (typeof delta === 'string') return unit === 'kg' ? units.text(delta) : delta;
  const sign = delta > 0 ? '+' : '−';
  const magnitude = Math.abs(delta);
  return unit === 'kg' ? `${sign}${units.format(magnitude)}` : `${sign}${magnitude}${unit ? ` ${unit}` : ''}`;
}
