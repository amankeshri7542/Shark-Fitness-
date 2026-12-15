import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PollView, StaffAnnouncement } from '@shark/contracts';
import { formatDate } from '@shark/domain/format';
import { ApiError, OfflineError, api, idempotencyKey } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useBranchScope, useBranchTimeZone } from '../../lib/store';
import { Bar, Button, Chip, EmptyState, ErrorState, Field, Panel, SelectField, Skeleton, TextAreaField } from '../../ui/console';

/* ============================================================================
   The gym board from the console (S08): post an announcement and see how
   many of its audience have read it; start a poll (two to six answers, a
   closing time, one branch or the whole gym), see its results and withdraw it
   with a reason. Needs `community.announce`; the server checks it, and also
   that only someone covering every branch posts to the whole gym.
   ========================================================================= */

type StaffPoll = PollView & { audience: number };

function failure(t: T, error: unknown): string {
  if (error instanceof OfflineError) return t('gymboard.offline');
  if (error instanceof ApiError) return error.message;
  return t('gymboard.failed');
}

export function GymBoard() {
  const t = useT();
  const online = useOnline();
  const { branchId, branchName } = useBranchScope();
  const timeZone = useBranchTimeZone();
  // With "All branches" chosen there is no one branch to post to.
  const audienceOptions = [
    ...(branchId ? [{ value: branchId, label: t('gymboard.audience.branch', { branch: branchName }) }] : []),
    { value: '', label: t('gymboard.audience.gym') },
  ];

  return (
    <div className="flex flex-col gap-4">
      {!online ? (
        <Panel tone="warn" className="p-3">
          <p className="text-[13px] text-foam-80">{t('gymboard.offline')}</p>
        </Panel>
      ) : null}
      <Announcements t={t} online={online} branchId={branchId} timeZone={timeZone} audienceOptions={audienceOptions} />
      <Polls t={t} online={online} branchId={branchId} timeZone={timeZone} audienceOptions={audienceOptions} />
    </div>
  );
}

interface SectionProps {
  t: T;
  online: boolean;
  branchId: string | null;
  timeZone: string;
  audienceOptions: Array<{ value: string; label: string }>;
}

function Announcements({ t, online, branchId, timeZone, audienceOptions }: SectionProps) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<string>(branchId ?? '');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const list = useQuery({
    queryKey: ['gym-board', 'announcements', branchId],
    queryFn: () => api<{ items: StaffAnnouncement[] }>('/admin/community/announcements'),
  });
  const post = useMutation({
    mutationFn: () =>
      api<StaffAnnouncement>('/admin/community/announcements', {
        method: 'POST',
        body: { body: body.trim(), branchId: audience || null },
        idempotencyKey: idempotencyKey('announcement', audience || 'gym'),
      }),
    onMutate: () => setNotice(null),
    onSuccess: () => {
      setBody('');
      setNotice({ ok: true, text: t('gymboard.announcement.posted') });
      void queryClient.invalidateQueries({ queryKey: ['gym-board', 'announcements'] });
    },
    onError: (error) => setNotice({ ok: false, text: failure(t, error) }),
  });
  const audienceValue = audienceOptions.some((option) => option.value === audience) ? audience : (audienceOptions[0]?.value ?? '');

  return (
    <Panel title={t('gymboard.announcements.title')}>
      <div className="flex flex-col gap-3 p-3.5">
        <TextAreaField
          label={t('gymboard.announcement.body')}
          hint={t('gymboard.announcement.bodyHint')}
          maxLength={1000}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <SelectField
          label={t('gymboard.audience.label')}
          hint={t('gymboard.audience.gymHint')}
          options={audienceOptions}
          value={audienceValue}
          onChange={(event) => setAudience(event.target.value)}
        />
        {notice ? (
          <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-[12px] text-signal-good' : 'text-[12px] text-signal-bad'}>
            {notice.text}
          </p>
        ) : null}
        <div>
          <Button
            variant="cta"
            size="md"
            disabled={!online || body.trim().length < 3 || post.isPending}
            onClick={() => {
              setAudience(audienceValue);
              post.mutate();
            }}
          >
            {t('gymboard.announcement.post')}
          </Button>
        </div>
      </div>
      <div className="border-t border-line p-3.5">
        {list.isLoading ? (
          <div role="status" aria-label={t('gymboard.announcements.loading')}>
            <Skeleton className="h-24" />
          </div>
        ) : list.error || !list.data ? (
          <ErrorState title={t('gymboard.announcements.error')} body={t('gymboard.announcements.errorBody')} onRetry={() => void list.refetch()} error={list.error} />
        ) : list.data.items.length === 0 ? (
          <EmptyState title={t('gymboard.announcements.empty.title')} body={t('gymboard.announcements.empty.body')} />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.data.items.map((row) => (
              <li key={row.id} className="flex flex-col gap-1 border border-line p-3">
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-foam-50">
                  <Chip tone="neutral">{row.branchId ? t('gymboard.announcement.scope.branch') : t('gymboard.announcement.scope.gym')}</Chip>
                  <span>{formatDate(row.createdAt, timeZone)}</span>
                  <span className="flex-1" />
                  <span>{t('gymboard.announcement.reads', { reads: row.reads, audience: row.audience })}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{row.body}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}

/** A `datetime-local` value a week from now, in this device's time. */
function inAWeek(): string {
  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function Polls({ t, online, branchId, timeZone, audienceOptions }: SectionProps) {
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [closesAt, setClosesAt] = useState(inAWeek);
  const [audience, setAudience] = useState<string>(branchId ?? '');
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const list = useQuery({ queryKey: ['gym-board', 'polls', branchId], queryFn: () => api<{ items: StaffPoll[] }>('/admin/community/polls') });
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: ['gym-board', 'polls'] });
  const audienceValue = audienceOptions.some((option) => option.value === audience) ? audience : (audienceOptions[0]?.value ?? '');

  const create = useMutation({
    mutationFn: () =>
      api<PollView>('/admin/community/polls', {
        method: 'POST',
        body: {
          question: question.trim(),
          options: options.map((option) => option.trim()),
          closesAt: new Date(closesAt).toISOString(),
          branchId: audienceValue || null,
        },
        idempotencyKey: idempotencyKey('poll', audienceValue || 'gym'),
      }),
    onMutate: () => setNotice(null),
    onSuccess: () => {
      setQuestion('');
      setOptions(['', '']);
      setNotice({ ok: true, text: t('gymboard.poll.created') });
      refresh();
    },
    onError: (error) => setNotice({ ok: false, text: failure(t, error) }),
  });
  const withdraw = useMutation({
    mutationFn: (pollId: string) =>
      api<PollView>(`/admin/community/polls/${encodeURIComponent(pollId)}/withdraw`, { method: 'POST', body: { reason: reason.trim() } }),
    onMutate: () => setNotice(null),
    onSuccess: () => {
      setWithdrawing(null);
      setReason('');
      setNotice({ ok: true, text: t('gymboard.poll.withdrawn') });
      refresh();
    },
    onError: (error) => setNotice({ ok: false, text: failure(t, error) }),
  });

  const ready =
    question.trim().length >= 3 && options.every((option) => option.trim().length > 0) && closesAt !== '' && !Number.isNaN(Date.parse(closesAt));

  return (
    <Panel title={t('gymboard.polls.title')}>
      <div className="flex flex-col gap-3 p-3.5">
        <Field label={t('gymboard.poll.question')} maxLength={200} value={question} onChange={(event) => setQuestion(event.target.value)} />
        {options.map((option, index) => (
          <div key={index} className="flex items-end gap-2">
            <Field
              className="min-w-0 flex-1"
              label={t('gymboard.poll.option', { number: index + 1 })}
              maxLength={80}
              value={option}
              onChange={(event) => setOptions(options.map((value, at) => (at === index ? event.target.value : value)))}
            />
            {options.length > 2 ? (
              <Button
                variant="ghost"
                size="md"
                aria-label={t('gymboard.poll.removeOption', { number: index + 1 })}
                onClick={() => setOptions(options.filter((_value, at) => at !== index))}
              >
                ×
              </Button>
            ) : null}
          </div>
        ))}
        {options.length < 6 ? (
          <div>
            <Button variant="ghost" size="md" onClick={() => setOptions([...options, ''])}>
              {t('gymboard.poll.addOption')}
            </Button>
          </div>
        ) : null}
        <Field
          label={t('gymboard.poll.closesAt')}
          hint={t('gymboard.poll.closesAtHint')}
          type="datetime-local"
          value={closesAt}
          onChange={(event) => setClosesAt(event.target.value)}
        />
        <SelectField
          label={t('gymboard.audience.label')}
          hint={t('gymboard.audience.gymHint')}
          options={audienceOptions}
          value={audienceValue}
          onChange={(event) => setAudience(event.target.value)}
        />
        {notice ? (
          <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-[12px] text-signal-good' : 'text-[12px] text-signal-bad'}>
            {notice.text}
          </p>
        ) : null}
        <div>
          <Button variant="cta" size="md" disabled={!online || !ready || create.isPending} onClick={() => create.mutate()}>
            {t('gymboard.poll.create')}
          </Button>
        </div>
      </div>
      <div className="border-t border-line p-3.5">
        {list.isLoading ? (
          <div role="status" aria-label={t('gymboard.polls.loading')}>
            <Skeleton className="h-24" />
          </div>
        ) : list.error || !list.data ? (
          <ErrorState title={t('gymboard.polls.error')} body={t('gymboard.polls.errorBody')} onRetry={() => void list.refetch()} error={list.error} />
        ) : list.data.items.length === 0 ? (
          <EmptyState title={t('gymboard.polls.empty.title')} body={t('gymboard.polls.empty.body')} />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.data.items.map((poll) => (
              <li key={poll.id} className="flex flex-col gap-2 border border-line p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip tone={poll.withdrawn ? 'neutral' : poll.state === 'open' ? 'accent' : 'good'}>
                    {poll.withdrawn ? t('gymboard.poll.state.withdrawn') : t(`gymboard.poll.state.${poll.state}`)}
                  </Chip>
                  <span className="text-[12px] text-foam-50">{t('gymboard.poll.closes', { date: formatDate(poll.closesAt, timeZone) })}</span>
                  <span className="text-[12px] text-foam-50">{t('gymboard.poll.votes', { count: poll.totalVotes ?? 0 })}</span>
                  <span className="text-[12px] text-foam-50">{t('gymboard.poll.audience', { count: poll.audience })}</span>
                </div>
                <p className="break-words text-[14px] font-semibold">{poll.question}</p>
                <ul className="flex flex-col gap-1.5">
                  {poll.options.map((option) => (
                    <li key={option.id} className="flex flex-col gap-1">
                      <span className="break-words text-[12px]">{t('gymboard.poll.result', { label: option.label, percent: option.percent ?? 0 })}</span>
                      <Bar value={option.percent ?? 0} />
                    </li>
                  ))}
                </ul>
                {poll.state === 'open' && !poll.withdrawn ? (
                  withdrawing === poll.id ? (
                    <div className="flex flex-col gap-2">
                      <Field label={t('gymboard.poll.withdrawReason')} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="danger"
                          size="md"
                          disabled={!online || reason.trim().length < 3 || withdraw.isPending}
                          onClick={() => withdraw.mutate(poll.id)}
                        >
                          {t('gymboard.poll.withdrawConfirm')}
                        </Button>
                        <Button variant="ghost" size="md" onClick={() => setWithdrawing(null)}>
                          {t('gymboard.poll.cancel')}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <Button variant="outline" size="md" disabled={!online} onClick={() => setWithdrawing(poll.id)}>
                        {t('gymboard.poll.withdraw')}
                      </Button>
                    </div>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  );
}
