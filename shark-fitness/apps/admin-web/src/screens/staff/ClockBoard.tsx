import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ClockBoard as ClockBoardPayload, ClockBoardStatus, ClockEntryView } from '@shark/contracts';
import { instantOfWallClock, zonedWallClock } from '@shark/domain';
import { formatDateTime, formatTime } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { isNotLicensed } from '../../lib/membership-changes';
import { moduleLabel, useT, type MessageKey } from '../../lib/i18n';
import { useBranchScope, useBranchTimeZone, usePermission } from '../../lib/store';
import { Modal } from '../../ui/overlay';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Label,
  Panel,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TH,
  THead,
  TR,
  TextAreaField,
  type Tone,
} from '../../ui/console';

/* ============================================================================
   Staff → Clock (S05): who is rostered beside who clocked in, and the last
   two days of entries with a manager's correction.

   Nothing here pays anyone. Lateness is marked only when the gym set a rule
   for it (Settings → Front desk); the clock is a record, and a correction
   carries a reason the audit log keeps with the old and new times.
   ========================================================================= */

export const CLOCK_BOARD_KEY = ['access', 'clock', 'board'] as const;

const STATUS: Record<ClockBoardStatus, { key: MessageKey; tone: Tone }> = {
  clocked_in: { key: 'staff.clock.status.clockedIn', tone: 'good' },
  clocked_in_no_shift: { key: 'staff.clock.status.clockedInNoShift', tone: 'accent' },
  not_clocked_in: { key: 'staff.clock.status.notClockedIn', tone: 'warn' },
  shift_over_still_in: { key: 'staff.clock.status.shiftOverStillIn', tone: 'bad' },
};

export default function ClockBoard() {
  const t = useT();
  const canManage = usePermission('staff.attendance.manage');
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [editing, setEditing] = useState<ClockEntryView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const board = useQuery({
    queryKey: [...CLOCK_BOARD_KEY, branchId],
    queryFn: () => api<ClockBoardPayload>('/admin/access/clock/board', { branchId }),
    enabled: canManage,
    refetchInterval: 60_000,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 p-6">
        <Label>{t('staff.clock.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('staff.clock.noPermission.body')}</p>
      </div>
    );
  }
  if (board.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('staff.clock.loading')}>
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
    );
  }
  if (board.error || !board.data) {
    if (isNotLicensed(board.error)) {
      return (
        <div role="status" className="flex flex-col items-start gap-1.5 p-6">
          <Label>{t('licence.notIncluded.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'access') })}</p>
        </div>
      );
    }
    return (
      <ErrorState
        title={t('staff.clock.error')}
        body={board.error instanceof ApiError ? board.error.message : t('staff.clock.failed')}
        onRetry={() => void board.refetch()}
        requestId={board.error instanceof ApiError ? board.error.requestId : undefined}
        error={board.error}
      />
    );
  }

  const { rows, recent } = board.data;

  return (
    <div className="flex flex-col">
      <Panel title={t('staff.clock.title')} className="border-b border-line">
        <p className="px-3.5 pt-3 text-[12px] text-foam-65">{t('staff.clock.intro')}</p>
        {rows.length === 0 ? (
          <EmptyState title={t('staff.clock.title')} body={t('staff.clock.empty')} />
        ) : (
          <TableScroll>
            <Table label={t('staff.clock.title')}>
              <THead>
                <TH>{t('staff.clock.column.person')}</TH>
                <TH>{t('staff.clock.column.status')}</TH>
                <TH>{t('staff.clock.column.shift')}</TH>
                <TH>{t('staff.clock.column.in')}</TH>
              </THead>
              <tbody>
                {rows.map((row) => (
                  <TR key={row.staffId}>
                    <TD>
                      <span className="text-[13px]">{row.staffName}</span>
                      <span className="block text-[11px] text-foam-45">{row.role}</span>
                    </TD>
                    <TD>
                      <Chip tone={STATUS[row.status].tone}>{t(STATUS[row.status].key)}</Chip>
                      {row.entry?.late ? (
                        <Chip tone="warn" className="ml-1">
                          {t('staff.clock.late')}
                        </Chip>
                      ) : null}
                    </TD>
                    <TD>
                      {row.shift
                        ? t('staff.clock.shift', { start: formatTime(row.shift.startsAt, timeZone), end: formatTime(row.shift.endsAt, timeZone) })
                        : t('staff.clock.noShift')}
                    </TD>
                    <TD>{row.entry ? t('staff.clock.since', { time: formatTime(row.entry.clockInAt, timeZone) }) : '—'}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <Panel title={t('staff.clock.recent')}>
        {notice ? (
          <p role="status" className="px-3.5 pt-3 text-[12px] text-kelp">
            {notice}
          </p>
        ) : null}
        {recent.length === 0 ? (
          <p className="p-3.5 text-[12px] text-foam-65">{t('staff.clock.noRecent')}</p>
        ) : (
          <TableScroll>
            <Table label={t('staff.clock.recent')}>
              <THead>
                <TH>{t('staff.clock.column.person')}</TH>
                <TH>{t('staff.clock.column.in')}</TH>
                <TH>{t('staff.clock.column.out')}</TH>
                <TH numeric>{t('staff.clock.column.minutes')}</TH>
                <TH>{t('staff.clock.correct')}</TH>
              </THead>
              <tbody>
                {recent.map((entry) => (
                  <TR key={entry.id}>
                    <TD>
                      <span className="text-[13px]">{entry.staffName}</span>
                      <span className="block text-[11px] text-foam-45">{entry.branchName}</span>
                    </TD>
                    <TD>{formatDateTime(entry.clockInAt, timeZone)}</TD>
                    <TD>
                      {entry.clockOutAt ? formatDateTime(entry.clockOutAt, timeZone) : <Chip tone="accent">{t('staff.clock.open')}</Chip>}
                      {entry.corrected ? (
                        <Chip tone="neutral" className="ml-1">
                          {t('staff.clock.corrected')}
                        </Chip>
                      ) : null}
                    </TD>
                    <TD numeric>{entry.minutes}</TD>
                    <TD>
                      <Button
                        variant="ghost"
                        aria-label={`${t('staff.clock.correct')} ${entry.staffName}`}
                        onClick={() => {
                          setNotice(null);
                          setEditing(entry);
                        }}
                      >
                        {t('staff.clock.correct')}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      {editing ? (
        <CorrectDialog
          entry={editing}
          timeZone={timeZone}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setNotice(t('staff.clock.saved'));
          }}
        />
      ) : null}
    </div>
  );
}

function CorrectDialog({
  entry,
  timeZone,
  onClose,
  onSaved,
}: {
  entry: ClockEntryView;
  timeZone: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [clockIn, setClockIn] = useState(() => zonedWallClock(Date.parse(entry.clockInAt), timeZone));
  const [clockOut, setClockOut] = useState(() => (entry.clockOutAt ? zonedWallClock(Date.parse(entry.clockOutAt), timeZone) : ''));
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, string> = { reason: reason.trim() };
      // The form reads and writes the branch's wall clock, not the browser's.
      const inMs = instantOfWallClock(clockIn, timeZone);
      if (inMs !== null && clockIn !== zonedWallClock(Date.parse(entry.clockInAt), timeZone)) body.clockInAt = new Date(inMs).toISOString();
      const outMs = clockOut ? instantOfWallClock(clockOut, timeZone) : null;
      if (outMs !== null && (!entry.clockOutAt || clockOut !== zonedWallClock(Date.parse(entry.clockOutAt), timeZone))) {
        body.clockOutAt = new Date(outMs).toISOString();
      }
      return api<{ entry: ClockEntryView }>(`/admin/access/clock/entries/${entry.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['access', 'clock'] });
      onSaved();
    },
    onError: (error) => setFailure(error instanceof ApiError ? error.message : t('staff.clock.failed')),
  });

  const ready = reason.trim().length >= 4 && Boolean(clockIn);

  return (
    <Modal
      open
      onClose={onClose}
      title={t('staff.clock.correctTitle', { name: entry.staffName })}
      footer={
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('staff.clock.cancel')}
          </Button>
          <Button variant="cta" disabled={!ready} pending={save.isPending} onClick={() => save.mutate()}>
            {t('staff.clock.save')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t('staff.clock.correctIn')} type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
        <Field label={t('staff.clock.correctOut')} type="datetime-local" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
        <TextAreaField
          label={t('staff.clock.reason')}
          hint={t('staff.clock.reasonHint')}
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
        />
        {failure ? (
          <p role="alert" className="text-[12px] text-chum">
            {failure}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
