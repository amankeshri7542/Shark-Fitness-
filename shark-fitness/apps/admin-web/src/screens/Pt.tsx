import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useT } from '../lib/i18n';
import { useOnline } from '../lib/realtime';
import { useAdmin, useBranchScope, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { EmptyState, PermissionState, Segmented, SelectField, Skeleton } from '../ui/console';
import { LoadError } from './Trainer';
import { Availability } from './pt/Availability';
import { BookForMember } from './pt/BookForMember';

/* ============================================================================
   Personal training at the desk (S07, K-67), at `/pt`.

   - Book PT: book a session for a member (member, trainer, open time), and
     see or cancel the upcoming sessions.
   - Availability: a trainer's weekly times and dated changes (a day off,
     extra times). A trainer edits their own; a manager anyone's. The server
     says which (`canEdit`) and refuses the rest.

   Built like the trainer console: one column that works at 360 px, 44 px
   targets, every state (loading, empty, error, no permission, not licensed).
   ========================================================================= */

export const PT_TABS = ['book', 'availability'] as const;
export type PtTab = (typeof PT_TABS)[number];
export interface PtSearch {
  tab: PtTab;
}

export interface PtTrainer {
  trainerId: string;
  name: string;
  hasAvailability: boolean;
}

export default function PtScreen() {
  const t = useT();
  const canUse = usePermission('pt.manage');
  const online = useOnline();
  const search = useSearch({ strict: false }) as Partial<PtSearch>;
  const navigate = useNavigate();
  const tab: PtTab = PT_TABS.includes(search.tab as PtTab) ? (search.tab as PtTab) : 'book';
  const scope = useBranchScope();
  const branches = useAdmin((s) => s.branches);
  const [pickedBranch, setPickedBranch] = useState<string | null>(null);
  // "All branches" is not a place a session happens: the desk names one.
  const branchId = scope.branchId ?? pickedBranch ?? branches[0]?.id ?? null;

  const trainers = useQuery({
    enabled: canUse && Boolean(branchId),
    queryKey: ['ptdesk', 'trainers', branchId],
    queryFn: () => api<{ branchId: string; items: PtTrainer[] }>(`/admin/pt/trainers?branchId=${encodeURIComponent(branchId!)}`, { branchId }),
  });

  if (!canUse) {
    return (
      <Page title={t('ptdesk.title')}>
        <PermissionState what={t('ptdesk.noPermission')} />
      </Page>
    );
  }

  let body: React.ReactNode;
  if (trainers.isLoading) {
    body = (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('ptdesk.trainers.loading')}>
        <Skeleton className="h-11" />
        <Skeleton className="h-24" />
      </div>
    );
  } else if (trainers.error || !trainers.data) {
    body = <LoadError t={t} title={t('ptdesk.trainers.error')} error={trainers.error} onRetry={() => void trainers.refetch()} />;
  } else if (trainers.data.items.length === 0) {
    body = <EmptyState title={t('ptdesk.trainers.empty.title')} body={t('ptdesk.trainers.empty.body')} />;
  } else if (tab === 'availability') {
    body = <Availability branchId={trainers.data.branchId} trainers={trainers.data.items} />;
  } else {
    body = <BookForMember branchId={trainers.data.branchId} trainers={trainers.data.items} />;
  }

  return (
    <Page title={t(`ptdesk.tabs.${tab}`)} kicker={t('ptdesk.kicker')}>
      <div className="mx-auto flex w-full max-w-[640px] flex-col">
        <div className="flex flex-col gap-3 border-b border-line p-3.5">
          <Segmented<PtTab>
            label={t('ptdesk.tabs.label')}
            size="md"
            value={tab}
            onChange={(next) => void navigate({ to: '/pt', search: { tab: next } as never })}
            options={PT_TABS.map((value) => ({ value, label: t(`ptdesk.tabs.${value}`) }))}
          />
          {scope.branchId === null && branches.length > 1 ? (
            <SelectField
              label={t('ptdesk.branch')}
              value={branchId ?? ''}
              onChange={(event) => setPickedBranch(event.target.value)}
              options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
            />
          ) : null}
        </div>
        {!online ? (
          <p role="status" className="border-b border-line bg-wash-flare px-3.5 py-2 text-[12px]">
            {t('ptdesk.offline')}
          </p>
        ) : null}
        {body}
      </div>
    </Page>
  );
}
