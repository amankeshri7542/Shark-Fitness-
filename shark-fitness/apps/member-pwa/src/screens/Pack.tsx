import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, OfflineError, api } from '../lib/api';
import { FeedPostCard, type FeedPost } from './pack/FeedPostCard';
import { BoardLinks } from './community/Links';
import { formatDate, formatNumber } from '../lib/format';
import { useCopy, useMemberTimeZone } from '../lib/store';
import { useT } from '../lib/i18n';
import { referralRewardNote, referralShareMessage, type ReferralReward } from './pack/referral';
import { usePackT } from './pack/copy';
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

interface BoardRow {
  rank: number;
  memberId: string | null;
  displayName: string;
  initials: string;
  score: number;
  isYou: boolean;
  isPrivate: boolean;
  flagged: boolean;
}

interface Challenge {
  id: string;
  name: string;
  description: string;
  metricLabel: string;
  fairnessNote: string;
  daysLeft: number;
  teamMode: boolean;
  teamName: string | null;
  teamTarget: number | null;
  teamProgress: number | null;
  teamShort: number | null;
  teamProgressPct: number | null;
  participantCount: number;
  joined: boolean;
  anonymous: boolean;
  myScore: number | null;
  myRank: number | null;
  rewardLabel: string | null;
  lateJoinNote: string | null;
  board: BoardRow[];
}

interface Referral {
  code: string;
  /** Null: no gym sets a referral target, so no progress bar is shown (K-56). */
  target: number | null;
  invited: number;
  joined: number;
  gymName?: string;
  branchName?: string;
  /** Absent from an older server: treated as "no reward", the safe reading. */
  reward?: ReferralReward | null;
  invitees: Array<{ name: string; state: string; at: string }>;
}

interface EngagementPayload {
  fairnessNote: string;
  level: { level: number; name: string; progressPct: number; xpIntoLevel: number; xpForNextLevel: number; nextName: string | null };
  streak: { current: number; longest: number; thisWeek: number; weeklyTarget: number; week: boolean[]; restNote: string };
  achievements: Array<{ id: string; name: string; description: string; tier: string; earnedAt: string | null; progressPct: number }>;
  achievementsEarned: number;
  achievementsTotal: number;
  challenges: Challenge[];
  referral: Referral;
}

export default function PackScreen() {
  const copy = useCopy('community');
  const t = useT();
  const p = usePackT();
  const queryClient = useQueryClient();
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');

  const engagement = useQuery({
    queryKey: ['pack'],
    queryFn: () => api<EngagementPayload>('/member/engagement'),
  });

  const feed = useQuery({
    queryKey: ['pack', 'feed'],
    queryFn: () => api<{ items: FeedPost[] }>('/member/engagement/feed'),
  });

  const refreshFeed = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['pack'] });
  };

  const kudos = useMutation({
    mutationFn: (input: { id: string; on: boolean }) =>
      api(`/member/engagement/feed/${input.id}/kudos`, { method: input.on ? 'POST' : 'DELETE' }),
    onSuccess: refreshFeed,
  });

  const [postNotice, setPostNotice] = useState<string | null>(null);
  const post = useMutation({
    mutationFn: (body: string) =>
      api<{ awaitingApproval?: boolean; safetyNote?: string | null }>('/member/engagement/feed', { method: 'POST', body: { body } }),
    onSuccess: (result) => {
      setDraft('');
      setComposerOpen(false);
      setPostNotice(
        result.awaitingApproval
          ? p('pack.posted')
          : (result.safetyNote ?? null),
      );
      refreshFeed();
    },
  });
  const postError =
    post.error instanceof ApiError
      ? post.error.status === 429
        ? p('pack.tooMany')
        : post.error.message
      : post.error instanceof OfflineError
        ? p('pack.offline')
        : post.error
          ? p('pack.notPosted')
          : null;

  if (engagement.isLoading) return <PackSkeleton />;

  if (engagement.error || !engagement.data) {
    return (
      <ScreenBody>
        <Stack>
          <ErrorState error={engagement.error}
            title={p('pack.error.title')}
            body={p('pack.error.body')}
            retryLabel={t('common.retry')}
            onRetry={() => void engagement.refetch()}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const d = engagement.data;
  const challenges = d.challenges;

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <div>
            <Eyebrow>{p('pack.eyebrow')}</Eyebrow>
            <Display size="lg" className="mt-1.5">
              {copy('packTitle')}
            </Display>
          </div>

          {/* Level and streak */}
          <Seam>
            <SeamCell>
              <Label>{p('pack.tier')}</Label>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <Metric value={d.level.level} size="md" tone="accent" />
                <span className="text-[12px] text-sonar">{d.level.name}</span>
              </div>
              <Bar className="mt-2" value={d.level.progressPct} height="h-[3px]" />
              <p className="mt-1.5 text-[11px] text-foam-50">
                {d.level.nextName
                  ? p('pack.tierProgress', {
                      into: formatNumber(d.level.xpIntoLevel),
                      next: formatNumber(d.level.xpForNextLevel),
                      name: d.level.nextName,
                    })
                  : p('pack.topTier')}
              </p>
            </SeamCell>
            <SeamCell>
              <Label>{copy('streakLabel')}</Label>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <Metric value={d.streak.current} size="md" />
                <span className="text-[11px] text-foam-45">{p('pack.best', { count: d.streak.longest })}</span>
              </div>
              <div className="mt-2 flex gap-1" aria-hidden="true">
                {d.streak.week.map((done, i) => (
                  <span key={i} className={cx('h-3 flex-1 border', done ? 'border-sonar bg-sonar' : 'border-line')} />
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-foam-50">
                {p('pack.thisWeek', { done: d.streak.thisWeek, target: d.streak.weeklyTarget })}
              </p>
            </SeamCell>
          </Seam>

          {d.streak.restNote ? (
            <p className="-mt-1.5 text-[11px] leading-relaxed text-foam-35">{d.streak.restNote}</p>
          ) : null}

          {/* Private challenge invitations — PF-GAME-003.
              Placed above the challenge card on purpose: an invitation is a
              decision waiting on the member, and a decision waiting is worth
              more room than a leaderboard they are already on. */}
          <Invitations />
          <BoardLinks />

          {/* Challenge */}
          {challenges.length > 0 ? (
            <div>
              <SectionRule
                action={
                  <span className="text-[11px] text-foam-45">{p('pack.active', { count: challenges.length })}</span>
                }
              >
                {copy('challengeTitle')}
              </SectionRule>

              <div className="flex flex-col gap-2.5">
                {challenges.map((challenge) => (
                  <div key={challenge.id}>
              <Panel tone="accent" className="p-3.5">
                <div className="flex items-center gap-2">
                  <span className="font-display text-[15px] tracking-[0.06em] text-sonar">{challenge.name}</span>
                  <span className="flex-1" />
                  <span className="text-[11px] text-foam-50">{p('pack.daysLeft', { count: challenge.daysLeft })}</span>
                </div>

                {challenge.teamMode && challenge.teamTarget ? (
                  <>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-foam-65">
                      {p('pack.teamTarget', { target: challenge.teamTarget, metric: challenge.metricLabel })}{' '}
                      {challenge.teamShort && challenge.teamShort > 0
                        ? p('pack.teamShort', { team: challenge.teamName ?? p('pack.yourSquad'), short: challenge.teamShort })
                        : p('pack.targetMet')}
                    </p>
                    <Bar className="mt-2.5" value={challenge.teamProgressPct ?? 0} height="h-2" />
                  </>
                ) : (
                  <p className="mt-1.5 text-[13px] leading-relaxed text-foam-65">{challenge.description}</p>
                )}

                {challenge.lateJoinNote ? (
                  <p className="mt-2.5 border-t border-line pt-2.5 text-[11px] leading-relaxed text-foam-45">
                    {challenge.lateJoinNote}
                  </p>
                ) : null}
              </Panel>

              {/* Leaderboard */}
              <Panel className="mt-2.5">
                {challenge.board.map((row) => (
                  <div
                    key={`${row.rank}-${row.displayName}`}
                    className={cx(
                      'flex items-center gap-3 border-b border-line-10 px-3 py-2.5 last:border-0',
                      row.isYou && 'bg-wash-sonar',
                    )}
                  >
                    <span
                      className={cx(
                        'w-6 flex-none font-display text-[17px]',
                        row.isYou ? 'text-sonar' : 'text-foam-35',
                      )}
                    >
                      {row.rank}
                    </span>
                    <span className="grid h-7 w-7 flex-none place-items-center bg-[var(--sf-data-track)] font-utility text-[11px] font-semibold">
                      {row.isPrivate ? '··' : row.initials}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-utility text-[14px] font-semibold">
                      {row.displayName}
                      {row.isPrivate ? <span className="ml-1.5 text-[11px] font-normal text-foam-35">{p('pack.private')}</span> : null}
                    </span>
                    <span className="font-display text-[16px] tabular-nums">{row.score}</span>
                  </div>
                ))}
                {challenge.myRank && challenge.myRank > challenge.board.length ? (
                  <div className="flex items-center gap-3 border-t border-line bg-wash-sonar px-3 py-2.5">
                    <span className="w-6 flex-none font-display text-[17px] text-sonar">{challenge.myRank}</span>
                    <span className="min-w-0 flex-1 font-utility text-[14px] font-semibold">{p('pack.you')}</span>
                    <span className="font-display text-[16px] tabular-nums">{challenge.myScore}</span>
                  </div>
                ) : null}
              </Panel>

              {/* Fairness is stated in the open, not buried in terms. */}
              <p className="mt-2 text-[11px] leading-relaxed text-foam-45">{challenge.fairnessNote}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <EmptyState
              title={p('pack.noChallenge.title')}
              body={p('pack.noChallenge.body')}
            />
          )}

          {/* Referral: plain register, it is about a reward (K-56). */}
          <section aria-label={t('pack.referral.title')}>
            <SectionRule>{t('pack.referral.title')}</SectionRule>
            <Panel className="p-3.5">
              <p className="font-utility text-[15px] font-semibold">
                {d.referral.target
                  ? t('pack.referral.progress', { joined: d.referral.joined, target: d.referral.target })
                  : t('pack.referral.joined', { count: d.referral.joined })}
              </p>
              {d.referral.target ? (
                <Bar
                  className="mt-2"
                  value={d.referral.joined}
                  max={d.referral.target}
                  height="h-[3px]"
                  label={t('pack.referral.progress', { joined: d.referral.joined, target: d.referral.target })}
                />
              ) : null}
              <div className="mt-3 flex gap-2">
                <div
                  aria-label={t('pack.referral.code')}
                  className="flex-1 border border-dashed border-line-strong px-3 py-2.5 text-center font-display text-[16px] tracking-[0.14em] text-sonar"
                >
                  {d.referral.code}
                </div>
                <Button
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard?.writeText(referralShareMessage(t, d.referral));
                  }}
                >
                  {t('pack.referral.copy')}
                </Button>
              </div>
              <p className="mt-2.5 text-[11px] leading-relaxed text-foam-45">{referralRewardNote(t, d.referral.reward)}</p>
            </Panel>
          </section>

          {/* Achievements */}
          <div>
            <SectionRule>
              {p('pack.achievements', { earned: d.achievementsEarned, total: d.achievementsTotal })}
            </SectionRule>
            <div className="grid grid-cols-2 gap-2">
              {d.achievements.slice(0, 6).map((a) => (
                <Panel key={a.id} className={cx('p-2.5', !a.earnedAt && 'opacity-55')}>
                  <div className="flex items-center gap-1.5">
                    <span className="font-utility text-[12px] font-semibold">{a.name}</span>
                    {a.earnedAt ? <Chip tone="good" glyph={false}>✓</Chip> : null}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-foam-45">{a.description}</p>
                  {!a.earnedAt ? <Bar className="mt-1.5" value={a.progressPct} height="h-[3px]" /> : null}
                </Panel>
              ))}
            </div>
          </div>

          {/* Feed */}
          <div>
            <SectionRule
              action={
                <Button variant="ghost" size="sm" onClick={() => setComposerOpen((v) => !v)}>
                  {composerOpen ? p('pack.close') : p('pack.post')}
                </Button>
              }
            >
              {p('pack.feed')}
            </SectionRule>

            {composerOpen ? (
              <Panel className="mb-2.5 p-3">
                <label htmlFor="post_body" className="sr-only">
                  {p('pack.write')}
                </label>
                <textarea
                  id="post_body"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={3}
                  maxLength={500}
                  placeholder={p('pack.placeholder')}
                  className="sf-field resize-none"
                />
                {postError ? (
                  <p role="alert" className="mt-2 text-[12px] text-chum">
                    {postError}
                  </p>
                ) : null}
                <div className="mt-2 flex items-center gap-2">
                  <span className="font-utility text-[10px] uppercase tracking-[0.1em] text-foam-35">
                    {draft.length}/500
                  </span>
                  <span className="flex-1" />
                  <Button
                    variant="cta"
                    size="sm"
                    disabled={draft.trim().length < 3 || post.isPending}
                    onClick={() => post.mutate(draft.trim())}
                  >
                    {post.isPending ? p('pack.posting') : p('pack.post')}
                  </Button>
                </div>
              </Panel>
            ) : null}

            {postNotice ? (
              <Panel tone="accent" className="mb-2.5 p-3" role="status">
                <p className="text-[13px] leading-relaxed">{postNotice}</p>
              </Panel>
            ) : null}

            {feed.isLoading ? (
              <Skeleton className="h-32 w-full" />
            ) : !feed.data || feed.data.items.length === 0 ? (
              <EmptyState
                title={p('pack.emptyFeed.title')}
                body={p('pack.emptyFeed.body')}
              />
            ) : (
              <div className="flex flex-col gap-2.5">
                {feed.data.items.map((p) => (
                  <FeedPostCard key={p.id} post={p} onChanged={refreshFeed} onKudos={(on) => kudos.mutate({ id: p.id, on })} />
                ))}
              </div>
            )}
          </div>
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

function PackSkeleton() {
  return (
    <ScreenBody>
      <Stack>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-48 w-full" />
      </Stack>
    </ScreenBody>
  );
}

/**
 * Invitations to private challenges.
 *
 * Renders nothing at all when there are none — this is the common case, and a
 * permanent empty "no invitations" block on the busiest screen in the app is
 * clutter rather than information.
 *
 * Joining is what accepts; there is no separate accept button, because a
 * member who wants in should not have to press twice.
 */
function Invitations() {
  const timeZone = useMemberTimeZone();
  const p = usePackT();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const invitations = useQuery({
    queryKey: ['engagement', 'invitations'],
    queryFn: () =>
      api<{
        invitations: Array<{
          challengeId: string;
          name: string;
          description: string;
          startsOn: string;
          endsOn: string;
          rewardLabel: string | null;
          expiresAt: number | null;
        }>;
      }>('/member/engagement/invitations'),
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['engagement'] });
  };

  const join = useMutation({
    mutationFn: (challengeId: string) =>
      api(`/member/engagement/challenge/${challengeId}/join`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: () => setError(p('pack.failed')),
  });

  const decline = useMutation({
    mutationFn: (challengeId: string) =>
      api(`/member/engagement/challenge/${challengeId}/invitation/decline`, { method: 'POST', body: {} }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: () => setError(p('pack.failed')),
  });

  const rows = invitations.data?.invitations ?? [];
  if (rows.length === 0) return null;

  return (
    <div>
      <SectionRule>{p('pack.invited')}</SectionRule>
      {error ? <p className="mb-2 text-[12px] text-signal-bad">{error}</p> : null}
      <div className="grid gap-2">
        {rows.map((row) => (
          <Panel key={row.challengeId} tone="accent" className="p-3.5">
            <div className="flex items-center gap-2">
              <span className="font-display text-[15px] tracking-[0.06em] text-sonar">{row.name}</span>
              <span className="flex-1" />
              {row.expiresAt ? (
                <Chip tone="neutral">
                  {p('pack.replyBy', { date: formatDate(row.expiresAt, timeZone, 'short') })}
                </Chip>
              ) : null}
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-foam-65">{row.description}</p>
            <p className="mt-1 text-[11px] text-foam-45">
              {row.startsOn} → {row.endsOn}
              {row.rewardLabel ? ` · ${row.rewardLabel}` : ''}
            </p>
            <div className="mt-3 flex gap-2">
              <Button
                variant="cta"
                size="sm"
                disabled={join.isPending}
                onClick={() => join.mutate(row.challengeId)}
              >
                {p('pack.join')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={decline.isPending}
                onClick={() => decline.mutate(row.challengeId)}
              >
                {p('pack.noThanks')}
              </Button>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}
