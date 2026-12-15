import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MemberAnnouncement, MemberAnnouncementList, PollView } from '@shark/contracts';
import { formatDate } from '@shark/domain/format';
import { ApiError, api } from '../lib/api';
import { useCommunityT, type CommunityT } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { useMemberTimeZone } from '../lib/store';
import { CommunityLoadFailure, CommunityLoading, Notice } from '../ui/CommunityStates';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Bar, Button, Chip, Display, EmptyState, Panel, SectionRule, cx } from '../ui/primitives';

/* ============================================================================
   The gym board (S08): announcements, each marked read by the member, and
   polls. A member votes once and may change the vote until the poll closes;
   results stay hidden until they have voted or the poll has closed, so an
   early lead does not steer the answers (the server decides what is shown).
   ========================================================================= */

export default function BoardScreen() {
  const t = useCommunityT();
  const zone = useMemberTimeZone();
  const announcements = useQuery({
    queryKey: ['community', 'announcements'],
    queryFn: () => api<MemberAnnouncementList>('/member/engagement/announcements'),
  });
  const polls = useQuery({ queryKey: ['community', 'polls'], queryFn: () => api<{ items: PollView[] }>('/member/engagement/polls') });

  if (announcements.isLoading || polls.isLoading) return <CommunityLoading label={t('board.loading')} />;
  const loadError = announcements.error ?? polls.error;
  if (loadError || !announcements.data || !polls.data) {
    return (
      <CommunityLoadFailure
        error={loadError}
        heading={t('board.title')}
        title={t('board.error.title')}
        body={t('board.error.body')}
        onRetry={() => {
          void announcements.refetch();
          void polls.refetch();
        }}
      />
    );
  }

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('board.title')}</Display>
          <Announcements t={t} list={announcements.data} timeZone={zone} />
          <Polls t={t} polls={polls.data.items} timeZone={zone} />
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

function Announcements({ t, list, timeZone }: { t: CommunityT; list: MemberAnnouncementList; timeZone: string }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [failed, setFailed] = useState(false);
  const markRead = useMutation({
    mutationFn: (postId: string) =>
      api<{ read: true; unread: number }>(`/member/engagement/announcements/${encodeURIComponent(postId)}/read`, { method: 'POST', body: {} }),
    onMutate: () => setFailed(false),
    onSuccess: (result, postId) => {
      queryClient.setQueryData<MemberAnnouncementList>(['community', 'announcements'], (current) =>
        current ? { unread: result.unread, items: current.items.map((row) => (row.id === postId ? { ...row, read: true } : row)) } : current,
      );
    },
    onError: () => setFailed(true),
  });

  return (
    <section aria-labelledby="board-announcements" className="flex flex-col gap-2">
      <SectionRule action={list.unread > 0 ? <Chip tone="accent">{t('board.announcements.unread', { count: list.unread })}</Chip> : undefined}>
        <span id="board-announcements">{t('board.announcements.title')}</span>
      </SectionRule>
      {failed ? <Notice tone="bad" title={t('board.announcement.markFailed')} /> : null}
      {list.items.length === 0 ? (
        <EmptyState title={t('board.announcements.empty.title')} body={t('board.announcements.empty.body')} />
      ) : (
        <ul className="flex flex-col gap-2">
          {list.items.map((row) => (
            <AnnouncementRow
              key={row.id}
              t={t}
              row={row}
              timeZone={timeZone}
              busy={markRead.isPending && markRead.variables === row.id}
              onRead={online ? () => markRead.mutate(row.id) : undefined}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function AnnouncementRow({ t, row, timeZone, busy, onRead }: { t: CommunityT; row: MemberAnnouncement; timeZone: string; busy: boolean; onRead?: () => void }) {
  return (
    <li>
      <Panel tone={row.read ? 'plain' : 'accent'} className="flex flex-col gap-2 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {row.read ? null : <Chip tone="accent">{t('board.announcement.new')}</Chip>}
          <Chip>{row.branchId ? t('board.announcement.branch') : t('board.announcement.gym')}</Chip>
          <span className="text-[12px] text-foam-50">{t('board.announcement.posted', { date: formatDate(row.createdAt, timeZone, 'medium') })}</span>
        </div>
        <p className="whitespace-pre-line break-words text-[14px] leading-relaxed text-foam-80">{row.body}</p>
        {row.read || !onRead ? null : (
          <div>
            <Button variant="outline" size="md" disabled={busy} onClick={onRead}>
              {t('board.announcement.markRead')}
            </Button>
          </div>
        )}
      </Panel>
    </li>
  );
}

function Polls({ t, polls, timeZone }: { t: CommunityT; polls: PollView[]; timeZone: string }) {
  return (
    <section aria-labelledby="board-polls" className="flex flex-col gap-2">
      <SectionRule>
        <span id="board-polls">{t('board.polls.title')}</span>
      </SectionRule>
      {polls.length === 0 ? (
        <EmptyState title={t('board.polls.empty.title')} body={t('board.polls.empty.body')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {polls.map((poll) => (
            <PollCard key={poll.id} t={t} poll={poll} timeZone={timeZone} />
          ))}
        </ul>
      )}
    </section>
  );
}

function PollCard({ t, poll, timeZone }: { t: CommunityT; poll: PollView; timeZone: string }) {
  const queryClient = useQueryClient();
  const online = useOnline();
  const [choice, setChoice] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [result, setResult] = useState<{ tone: 'good' | 'bad'; title: string; body?: string | null } | null>(null);
  const open = poll.state === 'open' && !poll.withdrawn;
  const voting = open && (poll.myOptionId === null || changing);
  const selected = choice ?? (changing ? poll.myOptionId : null);

  const vote = useMutation({
    mutationFn: (optionId: string) =>
      api<PollView>(`/member/engagement/polls/${encodeURIComponent(poll.id)}/vote`, { method: 'POST', body: { optionId } }),
    onMutate: () => setResult(null),
    onSuccess: (updated) => {
      queryClient.setQueryData<{ items: PollView[] }>(['community', 'polls'], (current) =>
        current ? { items: current.items.map((row) => (row.id === updated.id ? updated : row)) } : current,
      );
      setChanging(false);
      setChoice(null);
      setResult({ tone: 'good', title: t('board.poll.voted') });
    },
    onError: (error) => {
      setResult({ tone: 'bad', title: t('board.poll.voteFailed'), body: error instanceof ApiError ? error.message : null });
      // A poll that closed meanwhile shows as closed on the next look.
      void queryClient.invalidateQueries({ queryKey: ['community', 'polls'] });
    },
  });

  const headingId = `poll-${poll.id}`;
  return (
    <li>
      <Panel className="flex flex-col gap-3 p-3.5">
        <div className="flex flex-col gap-1">
          <h3 id={headingId} className="break-words text-[15px] font-semibold leading-snug text-foam">
            {poll.question}
          </h3>
          <p className="text-[12px] text-foam-50">
            {poll.withdrawn
              ? t('board.poll.withdrawn')
              : open
                ? t('board.poll.closes', { date: formatDate(poll.closesAt, timeZone, 'medium') })
                : t('board.poll.closed', { date: formatDate(poll.closesAt, timeZone, 'medium') })}
          </p>
        </div>

        {result ? <Notice tone={result.tone} title={result.title} body={result.body} /> : null}

        {voting ? (
          <fieldset className="flex flex-col gap-2" aria-labelledby={headingId}>
            <legend className="sr-only">{t('board.poll.choose')}</legend>
            {poll.options.map((option) => (
              <label
                key={option.id}
                className={cx(
                  'flex min-h-11 cursor-pointer items-center gap-3 border px-3 py-2',
                  selected === option.id ? 'border-sonar' : 'border-line',
                )}
              >
                <input
                  type="radio"
                  name={`poll-${poll.id}`}
                  value={option.id}
                  className="h-5 w-5 flex-none accent-[var(--sf-sonar)]"
                  checked={selected === option.id}
                  onChange={() => setChoice(option.id)}
                />
                <span className="min-w-0 flex-1 break-words text-[14px]">{option.label}</span>
              </label>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button variant="cta" disabled={!selected || !online || vote.isPending} onClick={() => selected && vote.mutate(selected)}>
                {t('board.poll.vote')}
              </Button>
              {changing ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setChanging(false);
                    setChoice(null);
                  }}
                >
                  {t('board.poll.keep')}
                </Button>
              ) : null}
            </div>
            {!poll.resultsVisible ? <p className="text-[12px] leading-relaxed text-foam-50">{t('board.poll.hidden')}</p> : null}
          </fieldset>
        ) : (
          <PollResults t={t} poll={poll} />
        )}

        {open && poll.myOptionId !== null && !changing ? (
          <div className="flex flex-col items-start gap-1">
            <Button variant="outline" disabled={!online} onClick={() => setChanging(true)}>
              {t('board.poll.change')}
            </Button>
            <p className="text-[12px] text-foam-50">{t('board.poll.changeHint')}</p>
          </div>
        ) : null}
      </Panel>
    </li>
  );
}

function PollResults({ t, poll }: { t: CommunityT; poll: PollView }) {
  if (!poll.resultsVisible) return <p className="text-[13px] leading-relaxed text-foam-65">{t('board.poll.hidden')}</p>;
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {poll.options.map((option) => {
          const mine = option.id === poll.myOptionId;
          return (
            <li key={option.id} className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2">
                <span className={cx('min-w-0 flex-1 break-words text-[14px]', mine && 'font-semibold text-sonar')}>{option.label}</span>
                {mine ? <Chip tone="accent">{t('board.poll.yourVote')}</Chip> : null}
                <span className="font-utility text-[12px] text-foam-65">{t('board.poll.percent', { percent: option.percent ?? 0 })}</span>
              </div>
              <Bar value={option.percent ?? 0} tone={mine ? 'accent' : 'neutral'} />
            </li>
          );
        })}
      </ul>
      {poll.totalVotes !== null ? <p className="text-[12px] text-foam-50">{t('board.poll.total', { count: poll.totalVotes })}</p> : null}
    </div>
  );
}
