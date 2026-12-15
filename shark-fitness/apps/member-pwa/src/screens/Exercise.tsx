import { useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useUnits } from '../lib/preferences';
import { QK } from '../lib/query-keys';
import { ApiError, api } from '../lib/api';
import { ScreenBody, Stack } from '../ui/shell';
import { useT } from '../lib/i18n';
import { useTrainT } from './train-copy';
import {
  Bar,
  Button,
  Chip,
  Display,
  ErrorState,
  Label,
  Panel,
  SectionRule,
  Skeleton,
} from '../ui/primitives';

/**
 * One exercise: how to do it, why it is in the plan, and what it is doing to
 * you right now.
 *
 * The safety-shaped parts stay plain register and come from the server
 * verbatim: contraindications, the coach's rationale, and the lock note when a
 * trainer has fixed the prescription. None of that is ours to reword.
 *
 * Video is optional by design. When it is missing the instructions and cues
 * carry the technique, and the screen says so rather than showing a dead frame.
 */

interface Payload {
  exercise: {
    id: string;
    name: string;
    /** One kind of kit per exercise (GET /member/training/exercise/:id). */
    equipment: string;
    difficulty: string;
    primaryLabels: string[];
    secondaryLabels: string[];
    instructions: string[];
    cues: string[];
    contraindications: string[];
    isUnilateral: boolean;
    defaultRestSec: number;
  };
  media: { url: string | null; available: boolean; fallback: string };
  /** Today's line for this lift in the plan, as the server sends it. */
  prescription: {
    targetLabel: string;
    sets: Array<{ isWarmup: boolean }>;
    targetKg: number | null;
    restSec: number;
    tempo: string | null;
  } | null;
  rationale: string | null;
  trainerLocked: boolean;
  lockNote: string | null;
  alternatives: Array<{ id: string; name: string; reason?: string | null }>;
  canSubstitute: boolean;
  recovery: { label: string; recoveredPct: number; setsLast7d: number; note: string } | null;
  adaptive: { changed: boolean; headline: string; explanation: string } | null;
}

export default function ExerciseScreen() {
  const units = useUnits();
  const t = useTrainT();
  const common = useT();
  const { exerciseId } = useParams({ from: '/tabs/train/exercise/$exerciseId' });
  const queryClient = useQueryClient();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['exercise', exerciseId],
    queryFn: () => api<Payload>(`/member/training/exercise/${exerciseId}`),
  });

  const substitute = useMutation({
    mutationFn: (toExerciseId: string) =>
      api('/member/training/substitute', { method: 'POST', body: { exerciseId, toExerciseId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['exercise', exerciseId] });
      void queryClient.invalidateQueries({ queryKey: QK.plan });
    },
  });

  if (isLoading) {
    return (
      <ScreenBody>
        <Stack>
          <Skeleton className="h-32" />
          <Skeleton className="h-20" />
          <Skeleton className="h-40" />
        </Stack>
      </ScreenBody>
    );
  }

  if (error || !data) {
    return (
      <ScreenBody>
        <Stack>
          <ErrorState error={error}
            title={t('exercise.error.title')}
            body={t('exercise.error.body')}
            retryLabel={common('common.retry')}
            onRetry={() => void refetch()}
            requestId={error instanceof ApiError ? error.requestId : undefined}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const { exercise, media, prescription, recovery } = data;

  return (
    <ScreenBody>
      <Stack>
        <div>
          <Label>{exercise.primaryLabels.join(' · ') || t('exercise.fullBody')}</Label>
          <Display size="md" as="h1" className="mt-1">
            {exercise.name}
          </Display>
          <div className="mt-2 flex flex-wrap gap-2">
            <Chip tone="neutral">{exercise.difficulty}</Chip>
            <Chip tone="neutral">{exercise.equipment.replace(/_/g, ' ')}</Chip>
            {exercise.isUnilateral ? <Chip tone="accent">{t('exercise.oneSide')}</Chip> : null}
          </div>
        </div>

        {/* — Prescription ————————————————————————————————————— */}

        {prescription ? (
          <Panel tone="accent" className="flex flex-col gap-2 p-4">
            <Label>{t('exercise.today')}</Label>
            <p className="font-display text-[24px] leading-none">
              {prescription.targetLabel}
              {prescription.targetKg !== null ? ` · ${units.format(prescription.targetKg)}` : ''}
            </p>
            <p className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-45">
              {t('exercise.rest', { seconds: prescription.restSec })}
              {prescription.tempo ? ` · ${t('exercise.tempo', { tempo: prescription.tempo })}` : ''}
            </p>
          </Panel>
        ) : null}

        {data.adaptive?.changed ? (
          <Panel tone="warn" className="flex flex-col gap-1.5 p-4">
            <Label>{data.adaptive.headline}</Label>
            <p className="text-[13px] leading-relaxed text-foam-65">{data.adaptive.explanation}</p>
          </Panel>
        ) : null}

        {/* The coach's own words, never generated. */}
        {data.rationale ? (
          <Panel className="flex flex-col gap-1.5 p-4">
            <Label>{t('exercise.why')}</Label>
            <p className="text-[13px] leading-relaxed text-foam-65">{data.rationale}</p>
          </Panel>
        ) : null}

        {/* — Demonstration ——————————————————————————————————— */}

        {media.available && media.url ? (
          <video
            src={media.url}
            controls
            playsInline
            className="w-full border border-line"
            aria-label={t('exercise.demo', { name: exercise.name })}
          />
        ) : (
          <Panel className="p-4">
            <p className="text-[13px] leading-relaxed text-foam-65">{media.fallback}</p>
          </Panel>
        )}

        {/* — Technique ————————————————————————————————————————— */}

        <SectionRule>{t('exercise.how')}</SectionRule>
        <Panel className="flex flex-col gap-2 p-4">
          <ol className="flex flex-col gap-2">
            {exercise.instructions.map((step, index) => (
              <li key={step} className="flex gap-3 text-[13px] leading-relaxed">
                <span className="font-display text-[15px] text-sonar">{index + 1}</span>
                <span className="text-foam-65">{step}</span>
              </li>
            ))}
          </ol>
        </Panel>

        {exercise.cues.length > 0 ? (
          <>
            <SectionRule>{t('exercise.cues')}</SectionRule>
            <Panel className="flex flex-col gap-1.5 p-4">
              {exercise.cues.map((cue) => (
                <p key={cue} className="text-[13px] leading-relaxed text-foam-65">
                  — {cue}
                </p>
              ))}
            </Panel>
          </>
        ) : null}

        {/* Safety copy is plain register and rendered as sent. */}
        {exercise.contraindications.length > 0 ? (
          <Panel tone="bad" className="flex flex-col gap-2 p-4">
            <Label>{t('exercise.skip')}</Label>
            {exercise.contraindications.map((item) => (
              <p key={item} className="text-[13px] leading-relaxed text-foam-65">
                — {item}
              </p>
            ))}
            <p className="mt-1 text-[12px] leading-relaxed text-foam-50">
              {t('exercise.injury')}
            </p>
          </Panel>
        ) : null}

        {/* — Recovery ————————————————————————————————————————— */}

        {recovery ? (
          <>
            <SectionRule>{recovery.label}</SectionRule>
            <Panel className="flex flex-col gap-2 p-4">
              <Bar
                value={recovery.recoveredPct}
                max={100}
                tone={recovery.recoveredPct > 80 ? 'good' : recovery.recoveredPct > 50 ? 'warn' : 'bad'}
              />
              <p className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-45">
                {t('exercise.recovered', { percent: recovery.recoveredPct, sets: recovery.setsLast7d })}
              </p>
              <p className="text-[13px] leading-relaxed text-foam-65">{recovery.note}</p>
            </Panel>
          </>
        ) : null}

        {/* — Swaps ————————————————————————————————————————————— */}

        {data.trainerLocked && data.lockNote ? (
          <Panel tone="warn" className="p-4">
            <Label>{t('exercise.locked')}</Label>
            <p className="mt-1 text-[13px] leading-relaxed text-foam-65">{data.lockNote}</p>
          </Panel>
        ) : data.canSubstitute && data.alternatives.length > 0 ? (
          <>
            <SectionRule>{t('exercise.swap')}</SectionRule>
            <Panel className="flex flex-col gap-2 p-4">
              {data.alternatives.map((alt) => (
                <div key={alt.id} className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px]">{alt.name}</p>
                    {alt.reason ? <p className="mt-0.5 text-[12px] text-foam-50">{alt.reason}</p> : null}
                  </div>
                  <Button variant="outline" size="sm" disabled={substitute.isPending} onClick={() => substitute.mutate(alt.id)}>
                    {t('exercise.use')}
                  </Button>
                </div>
              ))}
              {substitute.error ? (
                <p role="alert" className="text-[12px] leading-relaxed text-chum">
                  {substitute.error instanceof ApiError
                    ? substitute.error.message
                    : t('exercise.swapFailed')}
                </p>
              ) : null}
            </Panel>
          </>
        ) : null}
      </Stack>
    </ScreenBody>
  );
}
