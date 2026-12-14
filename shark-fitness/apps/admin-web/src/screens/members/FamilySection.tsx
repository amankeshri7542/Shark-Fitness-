import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FamilyDependent, FamilyView } from '@shark/contracts';
import { formatCalendarDate } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, memberBillingPath } from '../../lib/membership-changes';
import { useAdmin, usePermission } from '../../lib/store';
import { Button, Chip, Field, Label, Panel, Skeleton, TextAreaField } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { NotLicensedLine, ReadFailure } from './MembershipActions';

/* ============================================================================
   Family and couple plans on the member page (S04 round 2).

   One person pays; the people on their plan share its dates. Whether a plan
   takes anyone else, and how many, is the owner's choice on the plan. Staff
   with `membership.manage` add a member who has no membership of their own,
   or take one off: that ends the dependent's access today and refunds
   nothing. Everyone who can see the member sees who is on the plan. The
   server decides every rule; these controls only ask, and its refusals are
   said in the console's language.
   ========================================================================= */

/** Matches the server: a reason of at least three characters. */
const REASON_MIN = 3;

export function FamilySection({ memberId }: { memberId: string }) {
  const t = useT();
  const modules = useAdmin((s) => s.viewer?.modules);
  const canView = usePermission('member.view');
  const title = t('family.title');

  if (modules && !modules.includes('billing')) {
    return (
      <Panel title={title} className="border-b border-line">
        <NotLicensedLine />
      </Panel>
    );
  }
  if (!canView) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="flex flex-col items-start gap-1.5 p-3.5">
          <Label>{t('family.noPermission.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('family.noPermission.body')}</p>
        </div>
      </Panel>
    );
  }
  return (
    <Panel title={title} className="border-b border-line">
      <FamilyBody memberId={memberId} />
    </Panel>
  );
}

function FamilyBody({ memberId }: { memberId: string }) {
  const t = useT();
  const canManage = usePermission('membership.manage');
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<FamilyDependent | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const query = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.family(memberId),
    queryFn: () => api<FamilyView>(`${memberBillingPath(memberId)}/family`),
  });

  const finished = (family: FamilyView, message: string): void => {
    // The server's answer is this member's family now; other members' pages (the dependent's) may be stale.
    client.setQueryData(MEMBERSHIP_CHANGE_KEYS.family(memberId), family);
    void client.invalidateQueries({ queryKey: ['membership-family'], predicate: (q) => q.queryKey[1] !== memberId });
    for (const key of [['member'], ['members']]) void client.invalidateQueries({ queryKey: key });
    setAdding(false);
    setRemoving(null);
    setDone(message);
  };

  if (query.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('family.loading')} className="p-3.5">
        <Skeleton className="h-12" />
      </div>
    );
  }
  if (query.error || !query.data) {
    return (
      <div className="p-3.5">
        <ReadFailure error={query.error} title={t('family.error')} onRetry={() => void query.refetch()} />
      </div>
    );
  }

  const family = query.data;
  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="max-w-[70ch] text-[12px] leading-relaxed text-foam-65">{t('family.intro')}</p>
      {done ? (
        <p role="status" className="border border-kelp bg-wash-kelp px-3 py-2 text-[12px]">
          {done}
        </p>
      ) : null}
      {family.role === 'none' && family.membershipId === null ? (
        <p className="text-[12px] text-foam-65">{t('family.none')}</p>
      ) : family.role === 'none' ? (
        <p role="status" className="text-[12px] text-foam-65">
          {t('family.single')}
        </p>
      ) : family.role === 'dependent' ? (
        <DependentLine family={family} />
      ) : (
        <PayerView
          family={family}
          canManage={canManage}
          onAdd={() => setAdding(true)}
          onRemove={(dependent) => setRemoving(dependent)}
        />
      )}
      {!canManage && family.role === 'primary' ? <p className="text-[12px] text-foam-45">{t('family.readOnly')}</p> : null}
      {adding ? <AddDependentSheet memberId={memberId} onClose={() => setAdding(false)} onDone={finished} /> : null}
      {removing ? (
        <RemoveDependentSheet memberId={memberId} dependent={removing} onClose={() => setRemoving(null)} onDone={finished} />
      ) : null}
    </div>
  );
}

function DependentLine({ family }: { family: FamilyView }) {
  const t = useT();
  return (
    <div role="status" className="flex flex-col gap-1 text-[12px]">
      <span>
        {t('family.dependent', { name: family.primary?.name ?? '', number: family.primary?.memberNo ?? '' })}
      </span>
      <span className="text-foam-65">{t('family.dependentRules')}</span>
      {family.endsOn ? <span className="text-foam-45">{t('family.endsOn', { date: formatCalendarDate(family.endsOn) })}</span> : null}
    </div>
  );
}

function PayerView({ family, canManage, onAdd, onRemove }: {
  family: FamilyView;
  canManage: boolean;
  onAdd: () => void;
  onRemove: (dependent: FamilyDependent) => void;
}) {
  const t = useT();
  return (
    <>
      <p className="text-[12px]">
        {t('family.seats', { used: family.seatsUsed, max: family.rules.maxMembers, left: family.seatsLeft })}
      </p>
      <ul className="flex flex-col divide-y divide-line border border-line text-[12px]" aria-label={t('family.listLabel')}>
        {family.primary ? (
          <li className="flex min-h-11 flex-wrap items-center gap-2 px-3 py-2">
            <span>{family.primary.name}</span>
            <span className="font-utility text-[11px] text-foam-45">{family.primary.memberNo}</span>
            <Chip tone="accent">{t('family.payer')}</Chip>
          </li>
        ) : null}
        {family.dependents.map((dependent) => (
          <li key={dependent.memberId} className="flex min-h-11 flex-wrap items-center gap-2 px-3 py-2">
            <span>{dependent.name}</span>
            <span className="font-utility text-[11px] text-foam-45">{dependent.memberNo}</span>
            <span className="text-foam-65">{t('family.linkedOn', { date: formatCalendarDate(dependent.linkedOn) })}</span>
            {canManage ? (
              <Button
                variant="ghost"
                size="md"
                className="ml-auto"
                aria-label={t('family.removeNamed', { name: dependent.name })}
                onClick={() => onRemove(dependent)}
              >
                {t('family.remove')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {family.dependents.length === 0 ? <p className="text-[12px] text-foam-65">{t('family.noDependents')}</p> : null}
      {canManage ? (
        family.seatsLeft > 0 ? (
          <div>
            <Button variant="outline" size="md" onClick={onAdd}>
              {t('family.add')}
            </Button>
          </div>
        ) : (
          <p className="text-[12px] text-foam-65">{t('family.full')}</p>
        )
      ) : null}
    </>
  );
}

type Found = { id: string; name: string; memberNo: string };
type FamilyAnswer = { family: FamilyView; message: string };

function AddDependentSheet({ memberId, onClose, onDone }: {
  memberId: string;
  onClose: () => void;
  onDone: (family: FamilyView, message: string) => void;
}) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Found | null>(null);
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const attempt = useIdempotentAttempt('staff-family-add', memberId);
  const term = search.trim();
  const found = useQuery({
    queryKey: ['membership-family', 'lookup', term],
    queryFn: () => api<{ items: Found[] }>(`/admin/members?q=${encodeURIComponent(term)}&limit=6`),
    enabled: term.length >= 2 && chosen === null,
    staleTime: 30_000,
  });
  const add = useMutation({
    mutationFn: (who: Found) => {
      const body = { memberId: who.id, reason: reason.trim() };
      return api<FamilyAnswer & { linkedMembershipId: string }>(`${memberBillingPath(memberId)}/family/dependents`, {
        method: 'POST',
        body,
        idempotencyKey: attempt.keyFor(body),
      });
    },
    onSuccess: (result, who) => {
      attempt.retire();
      onDone(result.family, result.message || t('family.added', { name: who.name }));
    },
    onError: (error) => setShown(changeErrorText(t, error)),
  });
  const candidates = (found.data?.items ?? []).filter((item) => item.id !== memberId);

  return (
    <Modal open onClose={onClose} title={t('family.addTitle')} width="w-[min(520px,100%)]">
      <div className="flex flex-col gap-3.5 p-4">
        <p className="text-[12px] leading-relaxed text-foam-65">{t('family.addIntro')}</p>
        {chosen ? (
          <div className="flex flex-wrap items-center gap-2 border border-line px-3 py-2 text-[13px]">
            <span>{t('family.chosen', { name: chosen.name, number: chosen.memberNo })}</span>
            <Button variant="ghost" size="md" onClick={() => setChosen(null)}>
              {t('family.change')}
            </Button>
          </div>
        ) : (
          <>
            <Field
              label={t('family.search')}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              hint={t('family.searchHint')}
            />
            {found.isFetching ? <Skeleton className="h-9" /> : null}
            {found.error ? (
              <p role="alert" className="text-[12px] text-chum">
                {changeErrorText(t, found.error)}
              </p>
            ) : null}
            {found.data && candidates.length === 0 ? <p className="text-[12px] text-foam-65">{t('family.noMatches')}</p> : null}
            {candidates.length > 0 ? (
              <ul className="flex flex-col divide-y divide-line border border-line" aria-label={t('family.results')}>
                {candidates.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:text-sonar"
                      onClick={() => setChosen(item)}
                    >
                      <span>{item.name}</span>
                      <span className="font-utility text-[11px] text-foam-45">{item.memberNo}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
        <TextAreaField
          label={t('family.reason')}
          hint={t('family.reasonHint')}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
        {shown ? (
          <p role="alert" className="text-[12px] text-chum">
            {shown}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onClose}>
            {t('family.close')}
          </Button>
          <Button
            variant="cta"
            size="md"
            disabled={!chosen || reason.trim().length < REASON_MIN}
            pending={add.isPending}
            pendingLabel={t('family.working')}
            onClick={() => chosen && add.mutate(chosen)}
          >
            {chosen ? t('family.addConfirm', { name: chosen.name }) : t('family.addConfirmEmpty')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RemoveDependentSheet({ memberId, dependent, onClose, onDone }: {
  memberId: string;
  dependent: FamilyDependent;
  onClose: () => void;
  onDone: (family: FamilyView, message: string) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () =>
      api<FamilyAnswer>(`${memberBillingPath(memberId)}/family/dependents/${dependent.memberId}/remove`, {
        method: 'POST',
        body: { reason: reason.trim() },
      }),
    onSuccess: (result) => onDone(result.family, result.message || t('family.removed', { name: dependent.name })),
    onError: (error) => setShown(changeErrorText(t, error)),
  });
  return (
    <Modal open onClose={onClose} title={t('family.removeTitle', { name: dependent.name })} width="w-[min(480px,100%)]">
      <div className="flex flex-col gap-3.5 p-4">
        <p role="note" className="border border-flare px-3 py-2 text-[12px] leading-relaxed">
          {t('family.removeConsequence', { name: dependent.name })}
        </p>
        <TextAreaField
          label={t('family.reason')}
          hint={t('family.reasonHint')}
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
        {shown ? (
          <p role="alert" className="text-[12px] text-chum">
            {shown}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onClose}>
            {t('family.keep')}
          </Button>
          <Button
            variant="danger"
            size="md"
            disabled={reason.trim().length < REASON_MIN}
            pending={remove.isPending}
            pendingLabel={t('family.working')}
            onClick={() => remove.mutate()}
          >
            {t('family.removeConfirm', { name: dependent.name })}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
