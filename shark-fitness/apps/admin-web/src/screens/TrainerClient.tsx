import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DietPlanView, TrainerClientDetail, TrainerNoteView } from '@shark/contracts';
import { formatCalendarDate, formatDate } from '@shark/domain/format';
import { ApiError, api, idempotencyKey } from '../lib/api';
import { useT } from '../lib/i18n';
import { useOnline } from '../lib/realtime';
import { useBranchTimeZone, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { Button, EmptyState, Field, Label, PermissionState, SelectField, Skeleton, TextAreaField } from '../ui/console';
import { LoadError, PtSessionCard, localIsoDate } from './Trainer';

/* ============================================================================
   A client's page in the trainer console (S07), one column for a 360 px
   phone: the program (assigned through the training assignment), the coach's
   diet plan (versioned; the member reads the latest), private notes (trainer
   and managers only, never shown to members), measurements the trainer takes
   beside the member's own, and the PT sessions with this trainer.
   ========================================================================= */

type Notice = { section: string; tone: 'good' | 'bad'; text: string } | null;

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 border-b border-line p-3.5">
      <h2 id={id}>
        <Label>{title}</Label>
      </h2>
      {children}
    </section>
  );
}

function Status({ notice, section }: { notice: Notice; section: string }) {
  if (!notice || notice.section !== section) return null;
  return (
    <p role="status" className={notice.tone === 'bad' ? 'text-[12px] text-chum' : 'text-[12px] text-foam-65'}>
      {notice.text}
    </p>
  );
}

const numberOrNull = (value: string): number | null => (value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

function ProgramSection({ detail, notice, setNotice }: { detail: TrainerClientDetail; notice: Notice; setNotice: (n: Notice) => void }) {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const [programId, setProgramId] = useState('');
  const [startsOn, setStartsOn] = useState(() => localIsoDate(timeZone));
  const programs = useQuery({
    queryKey: ['trainer', 'programs'],
    queryFn: () => api<{ items: Array<{ id: string; name: string }> }>('/admin/training/programs?state=published'),
    enabled: detail.canAssignProgram,
  });
  const assign = useMutation({
    mutationFn: () =>
      api('/admin/training/assign-program', {
        method: 'POST',
        idempotencyKey: idempotencyKey('trainer-assign', detail.member.id, programId),
        body: { memberId: detail.member.id, programId, startsOn, replaceActive: true },
      }),
    onSuccess: () => {
      setNotice({ section: 'program', tone: 'good', text: t('trainer.client.program.assigned') });
      void queryClient.invalidateQueries({ queryKey: ['trainer'] });
    },
    onError: (error) => setNotice({ section: 'program', tone: 'bad', text: errorText(error, t('trainer.pt.failed')) }),
  });
  const active = detail.assignments.filter((row) => row.state === 'active');
  return (
    <Section id="client-program" title={t('trainer.client.program.title')}>
      {active.length === 0 ? (
        <p className="text-[13px] text-foam-65">{t('trainer.client.program.none')}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {active.map((row) => (
            <li key={row.id} className="text-[13px]">
              {row.programName}
              <span className="block text-[11px] text-foam-45">{t('trainer.client.program.version', { version: row.programVersion, date: formatCalendarDate(row.startsOn, 'medium') })}</span>
            </li>
          ))}
        </ul>
      )}
      {detail.canAssignProgram ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setNotice(null);
            if (programId) assign.mutate();
          }}
        >
          <SelectField
            label={t('trainer.client.program.pick')}
            value={programId}
            onChange={(event) => setProgramId(event.target.value)}
            options={[{ value: '', label: t('trainer.client.program.choose') }, ...(programs.data?.items ?? []).map((row) => ({ value: row.id, label: row.name }))]}
          />
          <Field label={t('trainer.client.program.starts')} type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
          <Button type="submit" variant="outline" size="md" disabled={!online || !programId} pending={assign.isPending}>
            {t('trainer.client.program.assign')}
          </Button>
        </form>
      ) : (
        <p className="text-[12px] text-foam-45">{t('trainer.client.program.ptOnly')}</p>
      )}
      <Status notice={notice} section="program" />
    </Section>
  );
}

function DietSection({ detail, notice, setNotice }: { detail: TrainerClientDetail; notice: Notice; setNotice: (n: Notice) => void }) {
  const t = useT();
  const online = useOnline();
  const canSave = usePermission('training.assign');
  const queryClient = useQueryClient();
  const plan = detail.dietPlan;
  const [kcal, setKcal] = useState(plan?.kcal?.toString() ?? '');
  const [protein, setProtein] = useState(plan?.proteinG?.toString() ?? '');
  const [carbs, setCarbs] = useState(plan?.carbsG?.toString() ?? '');
  const [fat, setFat] = useState(plan?.fatG?.toString() ?? '');
  const [water, setWater] = useState(plan?.waterMl?.toString() ?? '');
  const [notes, setNotes] = useState(plan?.notes ?? '');
  const save = useMutation({
    mutationFn: () =>
      api<{ dietPlan: DietPlanView }>(`/admin/trainer/clients/${detail.member.id}/diet-plans`, {
        method: 'POST',
        body: { kcal: numberOrNull(kcal), proteinG: numberOrNull(protein), carbsG: numberOrNull(carbs), fatG: numberOrNull(fat), waterMl: numberOrNull(water), meals: plan?.meals ?? [], notes: notes.trim() },
      }),
    onSuccess: (result) => {
      setNotice({ section: 'diet', tone: 'good', text: t('trainer.client.diet.saved', { version: result.dietPlan.version }) });
      void queryClient.invalidateQueries({ queryKey: ['trainer', 'client', detail.member.id] });
    },
    onError: (error) => setNotice({ section: 'diet', tone: 'bad', text: errorText(error, t('trainer.pt.failed')) }),
  });
  const dash = (value: number | null) => (value === null ? '—' : String(value));
  return (
    <Section id="client-diet" title={t('trainer.client.diet.title')}>
      {plan ? (
        <p className="text-[13px]">
          <span className="mr-2 font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">{t('trainer.client.diet.version', { version: plan.version })}</span>
          {t('trainer.client.diet.summary', { kcal: dash(plan.kcal), protein: dash(plan.proteinG), carbs: dash(plan.carbsG), fat: dash(plan.fatG) })}
        </p>
      ) : (
        <p className="text-[13px] text-foam-65">{t('trainer.client.diet.none')}</p>
      )}
      {canSave ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setNotice(null);
            save.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('trainer.client.diet.kcal')} inputMode="numeric" value={kcal} onChange={(e) => setKcal(e.target.value)} />
            <Field label={t('trainer.client.diet.protein')} inputMode="numeric" value={protein} onChange={(e) => setProtein(e.target.value)} />
            <Field label={t('trainer.client.diet.carbs')} inputMode="numeric" value={carbs} onChange={(e) => setCarbs(e.target.value)} />
            <Field label={t('trainer.client.diet.fat')} inputMode="numeric" value={fat} onChange={(e) => setFat(e.target.value)} />
            <Field label={t('trainer.client.diet.water')} inputMode="numeric" value={water} onChange={(e) => setWater(e.target.value)} />
          </div>
          <TextAreaField label={t('trainer.client.diet.notes')} hint={t('trainer.client.diet.memberSees')} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} />
          <Button type="submit" variant="outline" size="md" disabled={!online} pending={save.isPending}>
            {t('trainer.client.diet.save')}
          </Button>
        </form>
      ) : null}
      <Status notice={notice} section="diet" />
    </Section>
  );
}

function NotesSection({ memberId, notice, setNotice }: { memberId: string; notice: Notice; setNotice: (n: Notice) => void }) {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const notes = useQuery({
    queryKey: ['trainer', 'notes', memberId],
    queryFn: () => api<{ items: TrainerNoteView[]; scope: 'own' | 'all' }>(`/admin/trainer/clients/${memberId}/notes`),
  });
  const add = useMutation({
    mutationFn: () => api<{ note: TrainerNoteView }>(`/admin/trainer/clients/${memberId}/notes`, { method: 'POST', body: { body: body.trim() } }),
    onSuccess: () => {
      setBody('');
      setNotice({ section: 'notes', tone: 'good', text: t('trainer.client.notes.saved') });
      void queryClient.invalidateQueries({ queryKey: ['trainer', 'notes', memberId] });
    },
    onError: (error) => setNotice({ section: 'notes', tone: 'bad', text: errorText(error, t('trainer.pt.failed')) }),
  });
  return (
    <Section id="client-notes" title={t('trainer.client.notes.title')}>
      <p className="text-[12px] text-foam-45">{t('trainer.client.notes.hint')}</p>
      {notes.isLoading ? (
        <Skeleton className="h-10" />
      ) : notes.error || !notes.data ? (
        <LoadError t={t} title={t('trainer.client.error')} error={notes.error} onRetry={() => void notes.refetch()} />
      ) : (
        <>
          {notes.data.scope === 'all' ? <p className="text-[12px] text-foam-65">{t('trainer.client.notes.all')}</p> : null}
          {notes.data.items.length === 0 ? (
            <p className="text-[13px] text-foam-65">{t('trainer.client.notes.empty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {notes.data.items.map((note) => (
                <li key={note.id} className="border-l-2 border-line-strong pl-2.5">
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{note.body}</p>
                  <span className="text-[11px] text-foam-45">{t('trainer.client.notes.by', { name: note.authorName, date: formatDate(note.createdAt, timeZone) })}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setNotice(null);
          if (body.trim()) add.mutate();
        }}
      >
        <TextAreaField label={t('trainer.client.notes.field')} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} />
        <Button type="submit" variant="outline" size="md" disabled={!online || !body.trim()} pending={add.isPending}>
          {t('trainer.client.notes.add')}
        </Button>
      </form>
      <Status notice={notice} section="notes" />
    </Section>
  );
}

function MeasurementsSection({ detail, notice, setNotice }: { detail: TrainerClientDetail; notice: Notice; setNotice: (n: Notice) => void }) {
  const t = useT();
  const online = useOnline();
  const canSave = usePermission('training.assign');
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const [takenOn, setTakenOn] = useState(() => localIsoDate(timeZone));
  const [weight, setWeight] = useState('');
  const [waist, setWaist] = useState('');
  const [bodyFat, setBodyFat] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`/admin/trainer/clients/${detail.member.id}/measurements`, {
        method: 'POST',
        body: { takenOn, weightKg: numberOrNull(weight), waistCm: numberOrNull(waist), bodyFatPct: numberOrNull(bodyFat) },
      }),
    onSuccess: () => {
      setWeight('');
      setWaist('');
      setBodyFat('');
      setNotice({ section: 'measure', tone: 'good', text: t('trainer.client.measure.saved') });
      void queryClient.invalidateQueries({ queryKey: ['trainer', 'client', detail.member.id] });
    },
    onError: (error) => setNotice({ section: 'measure', tone: 'bad', text: errorText(error, t('trainer.pt.failed')) }),
  });
  return (
    <Section id="client-measure" title={t('trainer.client.measure.title')}>
      {detail.measurements === null ? (
        <p className="text-[13px] text-foam-65">{t('trainer.client.measure.restricted')}</p>
      ) : detail.measurements.length === 0 ? (
        <p className="text-[13px] text-foam-65">{t('trainer.client.measure.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {detail.measurements.slice(0, 8).map((row) => (
            <li key={row.id} className="flex items-baseline gap-2 text-[13px]">
              <span className="w-[84px] flex-none font-utility text-[11px] text-foam-45">{formatCalendarDate(row.takenOn, 'short')}</span>
              <span className="min-w-0 flex-1">
                {t('trainer.client.measure.reading', { weight: row.weightKg === null ? 'none' : String(row.weightKg), waist: row.waistCm === null ? 'none' : String(row.waistCm) })}
              </span>
              <span className="text-[11px] text-foam-45">{t('trainer.client.measure.by', { who: row.enteredBy, name: row.recordedByName ?? '' })}</span>
            </li>
          ))}
        </ul>
      )}
      {canSave ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setNotice(null);
            save.mutate();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('trainer.client.measure.date')} type="date" value={takenOn} onChange={(e) => setTakenOn(e.target.value)} />
            <Field label={t('trainer.client.measure.weight')} inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
            <Field label={t('trainer.client.measure.waist')} inputMode="decimal" value={waist} onChange={(e) => setWaist(e.target.value)} />
            <Field label={t('trainer.client.measure.bodyFat')} inputMode="decimal" value={bodyFat} onChange={(e) => setBodyFat(e.target.value)} />
          </div>
          <Button type="submit" variant="outline" size="md" disabled={!online || (!weight && !waist && !bodyFat)} pending={save.isPending}>
            {t('trainer.client.measure.save')}
          </Button>
        </form>
      ) : null}
      <Status notice={notice} section="measure" />
    </Section>
  );
}

export default function TrainerClientScreen() {
  const t = useT();
  const canView = usePermission('training.view');
  const timeZone = useBranchTimeZone();
  const { memberId } = useParams({ strict: false }) as { memberId: string };
  const [notice, setNotice] = useState<Notice>(null);
  const detail = useQuery({
    queryKey: ['trainer', 'client', memberId],
    queryFn: () => api<TrainerClientDetail>(`/admin/trainer/clients/${memberId}`),
    enabled: canView,
  });

  const back = (
    <Link to="/trainer" search={{ tab: 'clients' } as never} className="inline-flex min-h-11 items-center px-3.5 text-[12px] text-sonar">
      ← {t('trainer.client.back')}
    </Link>
  );

  if (!canView) {
    return (
      <Page title={t('trainer.tabs.clients')}>
        <PermissionState what={t('trainer.noPermission')} />
      </Page>
    );
  }
  let body: React.ReactNode;
  let title = t('trainer.tabs.clients');
  if (detail.isLoading) {
    body = (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('trainer.client.loading')}>
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  } else if (detail.error instanceof ApiError && detail.error.status === 404) {
    body = <EmptyState title={t('trainer.client.notFound.title')} body={t('trainer.client.notFound.body')} />;
  } else if (detail.error || !detail.data) {
    body = <LoadError t={t} title={t('trainer.client.error')} error={detail.error} onRetry={() => void detail.refetch()} />;
  } else {
    const data = detail.data;
    title = data.member.name;
    body = (
      <>
        <p className="border-b border-line px-3.5 pb-2 text-[11px] text-foam-45">{data.member.memberNo}</p>
        <ProgramSection detail={data} notice={notice} setNotice={setNotice} />
        <DietSection key={data.dietPlan?.id ?? 'none'} detail={data} notice={notice} setNotice={setNotice} />
        {data.canReadNotes ? <NotesSection memberId={data.member.id} notice={notice} setNotice={setNotice} /> : null}
        <MeasurementsSection detail={data} notice={notice} setNotice={setNotice} />
        {data.ptSessions !== null ? (
          <Section id="client-pt" title={t('trainer.client.pt.title')}>
            {data.ptSessions.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('trainer.client.pt.empty')}</p>
            ) : (
              <ul className="-mx-3.5">
                {data.ptSessions.map((session) => (
                  <PtSessionCard key={session.id} session={session} timeZone={timeZone} />
                ))}
              </ul>
            )}
          </Section>
        ) : null}
      </>
    );
  }
  return (
    <Page title={title} kicker={t('trainer.kicker')}>
      <div className="mx-auto flex w-full max-w-[640px] flex-col">
        {back}
        {body}
      </div>
    </Page>
  );
}
