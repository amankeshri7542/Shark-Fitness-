import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { MemberAnnouncementList } from '@shark/contracts';
import { api } from '../../lib/api';
import { useCommunityT } from '../../lib/i18n-community';
import { useRouteLicensed } from '../../lib/modules';
import { Chip, cx } from '../../ui/primitives';

/**
 * The ways into the S08 screens from existing ones: Pack (gym board and
 * leaderboards), Progress (steps and sleep) and Profile (privacy centre and
 * notification settings). Each is one line in its host screen, so the host
 * barely changes. A link to an area the gym has not bought is not shown.
 */

type To = '/pack/board' | '/pack/leaderboards' | '/progress/wearables' | '/privacy' | '/notifications/preferences';

function LinkRow({ to, title, hint, badge, className }: { to: To; title: string; hint: string; badge?: string | null; className?: string }) {
  return (
    <Link
      to={to}
      className={cx('flex min-h-11 items-center gap-3 border border-line px-3.5 py-2.5 transition-colors hover:border-sonar', className)}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-utility text-[13px] font-semibold uppercase tracking-[0.1em]">{title}</span>
        <span className="block text-[12px] text-foam-50">{hint}</span>
      </span>
      {badge ? <Chip tone="accent">{badge}</Chip> : null}
      <span aria-hidden="true" className="font-display text-[15px] text-sonar">
        →
      </span>
    </Link>
  );
}

/** On Pack: the gym board, with the number of unread announcements, and the leaderboards. */
export function BoardLinks() {
  const t = useCommunityT();
  const licensed = useRouteLicensed()('/pack/board');
  const announcements = useQuery({
    enabled: licensed,
    queryKey: ['community', 'announcements'],
    queryFn: () => api<MemberAnnouncementList>('/member/engagement/announcements'),
  });
  if (!licensed) return null;
  const unread = announcements.data?.unread ?? 0;
  return (
    <div className="flex flex-col gap-2">
      <LinkRow
        to="/pack/board"
        title={t('communityLink.board.title')}
        hint={t('communityLink.board.hint')}
        badge={unread > 0 ? t('communityLink.board.unread', { count: unread }) : null}
      />
      <LinkRow to="/pack/leaderboards" title={t('communityLink.leaders.title')} hint={t('communityLink.leaders.hint')} />
    </div>
  );
}

/** On Progress: importing steps and sleep. */
export function WearablesLink({ className }: { className?: string } = {}) {
  const t = useCommunityT();
  const licensed = useRouteLicensed()('/progress/wearables');
  if (!licensed) return null;
  return (
    <LinkRow
      to="/progress/wearables"
      title={t('communityLink.wearables.title')}
      hint={t('communityLink.wearables.hint')}
      className={className}
    />
  );
}

/** On Profile: the privacy centre and notification settings (core, never licence-gated). */
export function PrivacyLinks() {
  const t = useCommunityT();
  return (
    <div className="flex flex-col gap-2">
      <LinkRow to="/privacy" title={t('communityLink.privacy.title')} hint={t('communityLink.privacy.hint')} />
      <LinkRow to="/notifications/preferences" title={t('communityLink.notifications.title')} hint={t('communityLink.notifications.hint')} />
    </div>
  );
}
