import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PtAvailabilityExceptionView, PtAvailabilityView, PtAvailabilityWindowView } from '@shark/contracts';
import { formatCalendarDate } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useAdmin, useBranchTimeZone } from '../../lib/store';
import { Button, Field, Label, Segmented, SelectField, Skeleton } from '../../ui/console';
import { LoadError, localIsoDate } from '../Trainer';
import type { PtTrainer } from '../Pt';

/**
 * A trainer's PT availability (K-67): weekly times (a day of the week, from,
 * until, session length) and dated changes (a day off, part of a day off, or
 * extra times). The server decides who may change what and answers
 * `canEdit`: a trainer their own, a manager (`schedule.manage`) anyone's.
 * Removing times never touches sessions already booked.
 */

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const SLOT_LENGTHS = [30, 45, 60, 90, 120];

/** 420 → "07:00". */
export function minutesToClock(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** "07:00" → 420; anything else → null. "24:00" is the end of the day. */
export function clockToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= 24 * 60 ? minutes : null;
}

function failureText(t: T, error: unknown): string {
  const code = error instanceof ApiError && typeof error.details?.code === 'string' ? error.details.code : null;
  if (code === 'PT_WINDOW_OVERLAP') return t('ptdesk.avail.overlap');
  if (code === 'PT_EXCEPTION_IN_PAST') return t('ptdesk.avail.past');
  if (code === 'PT_WINDOW_INVALID') return `${t('ptdesk.avail.invalid')} ${error instanceof ApiError ? error.message : ''}`.trim();
  return error instanceof ApiError ? error.message : t('ptdesk.avail.failed');
}

export function Availability({ branchId, trainers }: { branchId: string; trainers: PtTrainer[] }) {
  const t = useT();
  const staffId = useAdmin((s) => s.viewer?.staffId ?? null);
  const [trainerId, setTrainerId] = useState<string>(() => (trainers.find((row) => row.trainerId === staffId) ?? trainers[0])!.trainerId);
  const view = useQuery({
    queryKey: ['ptdesk', 'availability', trainerId, branchId],
    queryFn: () => api<PtAvailabilityView>(`/admin/pt/availability?trainerId=${encodeURIComponent(trainerId)}&branchId=${encodeURIComponent(branchId)}`, { branchId }),
  });

  return (
    <div className="flex flex-col">
      {trainers.length > 1 ? (
        <div className="border-b border-line p-3.5">
          <SelectField
            label={t('ptdesk.trainer')}
            value={trainerId}
            onChange={(event) => setTrainerId(event.target.value)}
            options={trainers.map((row) => ({ value: row.trainerId, label: row.name }))}
          />
        </div>
      ) : null}
      {view.isLoading ? (
        <div className="flex flex-col gap-2 p-3.5" aria-label={t('ptdesk.avail.loading')}>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : view.error || !view.data ? (
        <LoadError t={t} title={t('ptdesk.avail.error')} error={view.error} onRetry={() => void view.refetch()} />
      ) : (
        <AvailabilityEditor key={`${view.data.trainerId}:${branchId}`} view={view.data} />
      )}
    </div>
  );
}

function AvailabilityEditor({ view }: { view: PtAvailabilityView }) {
  const t = useT();
  const online = useOnline();
  const queryClient = useQueryClient();
  const branchZone = useBranchTimeZone();
  const zone = view.timeZone || branchZone;
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);
  const editable = view.canEdit && online;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['ptdesk'] });
  const done = (text: string) => {
    setMessage({ text, bad: false });
    refresh();
  };
  const failed = (error: unknown) => setMessage({ text: failureText(t, error), bad: true });

  const removeWindow = useMutation({
    mutationFn: (id: string) => api(`/admin/pt/availability/windows/${encodeURIComponent(id)}`, { method: 'DELETE', branchId: view.branchId }),
    onSuccess: () => done(t('ptdesk.avail.removed')),
    onError: failed,
  });
  const removeException = useMutation({
    mutationFn: (id: string) => api(`/admin/pt/availability/exceptions/${encodeURIComponent(id)}`, { method: 'DELETE', branchId: view.branchId }),
    onSuccess: () => done(t('ptdesk.avail.removed')),
    onError: failed,
  });

  const dayName = (weekday: number) => t('ptdesk.weekday', { day: WEEKDAYS[weekday] ?? 'other' });
  const windows = [...view.windows].sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);

  return (
    <div className="flex flex-col">
      {!view.canEdit ? <p className="border-b border-line px-3.5 py-2 text-[12px] text-foam-65">{t('ptdesk.avail.readOnly')}</p> : null}
      {message ? (
        <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'bg-wash-chum px-3.5 py-2 text-[12px]' : 'bg-wash-sonar-soft px-3.5 py-2 text-[12px]'}>
          {message.text}
        </p>
      ) : null}

      <section aria-labelledby="ptdesk-windows">
        <h2 id="ptdesk-windows" className="px-3.5 pt-3">
          <Label>{t('ptdesk.avail.windows')}</Label>
        </h2>
        {windows.length === 0 ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('ptdesk.avail.windowsEmpty')}</p>
        ) : (
          <ul>
            {windows.map((row: PtAvailabilityWindowView) => {
              const start = minutesToClock(row.startMinute);
              const end = minutesToClock(row.endMinute);
              return (
                <li key={row.id} className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                  <span className="min-w-0 flex-1 text-[13px]">{t('ptdesk.avail.window', { day: dayName(row.weekday), start, end, slot: row.slotMinutes })}</span>
                  {view.canEdit ? (
                    <Button
                      variant="outline"
                      size="md"
                      disabled={!editable || removeWindow.isPending}
                      aria-label={t('ptdesk.avail.removeWindow', { day: dayName(row.weekday), start, end })}
                      onClick={() => removeWindow.mutate(row.id)}
                    >
                      {t('ptdesk.avail.remove')}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {view.canEdit ? <AddWindow view={view} disabled={!editable} onDone={done} onFailed={failed} /> : null}
      </section>

      <section aria-labelledby="ptdesk-exceptions">
        <h2 id="ptdesk-exceptions" className="px-3.5 pt-3">
          <Label>{t('ptdesk.avail.exceptions')}</Label>
        </h2>
        {view.exceptions.length === 0 ? (
          <p className="px-3.5 py-2 text-[12px] text-foam-65">{t('ptdesk.avail.exceptionsEmpty')}</p>
        ) : (
          <ul>
            {view.exceptions.map((row: PtAvailabilityExceptionView) => {
              const date = formatCalendarDate(row.onDate, 'weekday');
              const times =
                row.startMinute !== null && row.endMinute !== null
                  ? `${minutesToClock(row.startMinute)}–${minutesToClock(row.endMinute)}${row.slotMinutes ? ` · ${t('ptdesk.avail.exceptionSlot', { slot: row.slotMinutes })}` : ''}`
                  : 'none';
              return (
                <li key={row.id} className="flex items-center gap-2 border-b border-line px-3.5 py-2">
                  <span className="min-w-0 flex-1 text-[13px]">
                    {t('ptdesk.avail.exception', { date, kind: row.kind, times })}
                    {row.reason ? <span className="block text-[11px] text-foam-45">{row.reason}</span> : null}
                  </span>
                  {view.canEdit ? (
                    <Button
                      variant="outline"
                      size="md"
                      disabled={!editable || removeException.isPending}
                      aria-label={t('ptdesk.avail.removeException', { date })}
                      onClick={() => removeException.mutate(row.id)}
                    >
                      {t('ptdesk.avail.remove')}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {view.canEdit ? <AddException view={view} zone={zone} disabled={!editable} onDone={done} onFailed={failed} /> : null}
      </section>
    </div>
  );
}

interface FormProps {
  view: PtAvailabilityView;
  disabled: boolean;
  onDone: (text: string) => void;
  onFailed: (error: unknown) => void;
}

function AddWindow({ view, disabled, onDone, onFailed }: FormProps) {
  const t = useT();
  const [weekday, setWeekday] = useState('0');
  const [start, setStart] = useState('07:00');
  const [end, setEnd] = useState('10:00');
  const [slot, setSlot] = useState('60');
  const startMinute = clockToMinutes(start);
  const endMinute = clockToMinutes(end);
  const valid = startMinute !== null && endMinute !== null && endMinute > startMinute;
  const add = useMutation({
    mutationFn: () =>
      api('/admin/pt/availability/windows', {
        method: 'POST',
        branchId: view.branchId,
        body: { trainerId: view.trainerId, branchId: view.branchId, weekday: Number(weekday), startMinute, endMinute, slotMinutes: Number(slot) },
      }),
    onSuccess: () => onDone(t('ptdesk.avail.added')),
    onError: onFailed,
  });
  return (
    <form
      aria-labelledby="ptdesk-add-window"
      className="flex flex-col gap-2 border-b border-line p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) add.mutate();
      }}
    >
      <p id="ptdesk-add-window" className="font-utility text-[11px] font-semibold uppercase tracking-[0.12em]">
        {t('ptdesk.avail.addWindow')}
      </p>
      <SelectField
        label={t('ptdesk.avail.weekday')}
        value={weekday}
        onChange={(event) => setWeekday(event.target.value)}
        options={WEEKDAYS.map((day, index) => ({ value: String(index), label: t('ptdesk.weekday', { day }) }))}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('ptdesk.avail.start')} type="time" value={start} onChange={(event) => setStart(event.target.value)} />
        <Field label={t('ptdesk.avail.end')} type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
      </div>
      <SelectField
        label={t('ptdesk.avail.slot')}
        value={slot}
        onChange={(event) => setSlot(event.target.value)}
        options={SLOT_LENGTHS.map((count) => ({ value: String(count), label: t('ptdesk.avail.minutes', { count }) }))}
      />
      <div>
        <Button type="submit" variant="cta" size="md" disabled={disabled || !valid} pending={add.isPending}>
          {t('ptdesk.avail.add')}
        </Button>
      </div>
    </form>
  );
}

function AddException({ view, zone, disabled, onDone, onFailed }: FormProps & { zone: string }) {
  const t = useT();
  const [today] = useState(() => localIsoDate(zone));
  const [onDate, setOnDate] = useState(today);
  const [kind, setKind] = useState<'off' | 'extra'>('off');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [slot, setSlot] = useState('60');
  const [reason, setReason] = useState('');
  const startMinute = start ? clockToMinutes(start) : null;
  const endMinute = end ? clockToMinutes(end) : null;
  const timesValid = startMinute !== null && endMinute !== null && endMinute > startMinute;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(onDate) && (kind === 'off' ? (!start && !end) || timesValid : timesValid);
  const add = useMutation({
    mutationFn: () =>
      api('/admin/pt/availability/exceptions', {
        method: 'POST',
        branchId: view.branchId,
        body: {
          trainerId: view.trainerId,
          branchId: view.branchId,
          onDate,
          kind,
          startMinute,
          endMinute,
          slotMinutes: kind === 'extra' ? Number(slot) : null,
          reason: reason.trim() || null,
        },
      }),
    onSuccess: () => onDone(t('ptdesk.avail.added')),
    onError: onFailed,
  });
  return (
    <form
      aria-labelledby="ptdesk-add-exception"
      className="flex flex-col gap-2 p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) add.mutate();
      }}
    >
      <p id="ptdesk-add-exception" className="font-utility text-[11px] font-semibold uppercase tracking-[0.12em]">
        {t('ptdesk.avail.addException')}
      </p>
      <Field label={t('ptdesk.avail.date')} type="date" min={today} value={onDate} onChange={(event) => setOnDate(event.target.value)} />
      <Segmented<'off' | 'extra'>
        label={t('ptdesk.avail.kind')}
        size="md"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'off', label: t('ptdesk.avail.kindOff') },
          { value: 'extra', label: t('ptdesk.avail.kindExtra') },
        ]}
      />
      <div className="grid grid-cols-2 gap-2">
        <Field
          label={t('ptdesk.avail.start')}
          hint={kind === 'off' ? t('ptdesk.avail.offHint') : undefined}
          type="time"
          value={start}
          onChange={(event) => setStart(event.target.value)}
        />
        <Field label={t('ptdesk.avail.end')} type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
      </div>
      {kind === 'extra' ? (
        <SelectField
          label={t('ptdesk.avail.slot')}
          value={slot}
          onChange={(event) => setSlot(event.target.value)}
          options={SLOT_LENGTHS.map((count) => ({ value: String(count), label: t('ptdesk.avail.minutes', { count }) }))}
        />
      ) : null}
      <Field label={t('ptdesk.avail.reason')} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
      <div>
        <Button type="submit" variant="cta" size="md" disabled={disabled || !valid} pending={add.isPending}>
          {t('ptdesk.avail.add')}
        </Button>
      </div>
    </form>
  );
}
