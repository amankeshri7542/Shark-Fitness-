import { useQuery } from '@tanstack/react-query';
import type { FamilyView } from '@shark/contracts';
import { formatCalendarDate } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_API, MEMBERSHIP_QK } from '../../lib/membership-changes';
import { ChangeScreen, LoadFailure, LoadingRows, NotInPlan } from '../../ui/MembershipStates';
import { Chip, EmptyState, Label, Panel, SectionRule } from '../../ui/primitives';

/* ============================================================================
   Who is on my plan (S04 round 2, family and couple plans).

   Read only: reception adds and removes people. The payer sees everyone the
   plan covers and how many places are left. Someone covered by another
   person's plan sees who pays and that their dates follow that plan, so
   pausing, moving branch and autopay are the payer's (the server refuses
   them with FAMILY_DEPENDENT). When the role is `primary` the member is the
   payer. Other people covered by the same plan are not
   listed to a dependent: the payer chose to share the plan with each of
   them, not to show them to each other.
   ========================================================================= */

const day = (iso: string): string => formatCalendarDate(iso);

export default function FamilyScreen() {
  const t = useT();
  const query = useQuery({
    queryKey: MEMBERSHIP_QK.family,
    queryFn: () => api<FamilyView>(`${MEMBERSHIP_API}/family`),
  });

  return (
    <ChangeScreen title={t('family.title')}>
      {query.isLoading ? (
        <LoadingRows />
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('family.error.title')} onRetry={() => void query.refetch()} />
      ) : (
        <FamilyBody family={query.data} />
      )}
    </ChangeScreen>
  );
}

function FamilyBody({ family }: { family: FamilyView }) {
  const t = useT();
  if (family.role === 'none' && family.membershipId === null) {
    return <EmptyState title={t('membership.noMembership.title')} body={t('membership.noMembership.body')} />;
  }
  if (family.role === 'none') {
    return <NotInPlan title={t('family.single.title')} body={t('family.single.body')} />;
  }
  const dates = family.endsOn ? t('family.until', { date: day(family.endsOn) }) : t('family.noEnd');
  if (family.role === 'dependent') {
    const name = family.primary?.name ?? '';
    return (
      <Panel tone="accent" as="section" aria-labelledby="family-dependent-title">
        <div className="flex flex-col gap-2 p-4">
          <h2 id="family-dependent-title" className="font-display text-[20px] uppercase">
            {t('family.dependent.title')}
          </h2>
          <p className="text-[14px] leading-relaxed">{t('family.dependent.body', { name })}</p>
          <p className="text-[13px] text-foam-65">{dates}</p>
          <p className="text-[13px] leading-relaxed text-foam-65">{t('family.dependent.rules', { name })}</p>
        </div>
      </Panel>
    );
  }
  return <PayerView family={family} dates={dates} />;
}

function PayerView({ family, dates }: { family: FamilyView; dates: string }) {
  const t = useT();
  return (
    <>
      <Panel as="section" aria-labelledby="family-payer-title">
        <div className="flex flex-col gap-2 p-4">
          <h2 id="family-payer-title" className="font-display text-[20px] uppercase">
            {t('family.payer.title')}
          </h2>
          <p className="text-[14px]">{t('family.payer.seats', { used: family.seatsUsed, max: family.rules.maxMembers, left: family.seatsLeft })}</p>
          <p className="text-[13px] text-foam-65">{dates}</p>
        </div>
      </Panel>

      <SectionRule>{t('family.people')}</SectionRule>
      <ul aria-label={t('family.people')} className="flex flex-col divide-y divide-line border border-line">
        {family.primary ? (
          <li className="flex min-h-11 items-center justify-between gap-3 p-3 text-[14px]">
            <span className="flex flex-col">
              <span>{t('family.youNamed', { name: family.primary.name })}</span>
              <span className="text-[12px] text-foam-45">{family.primary.memberNo}</span>
            </span>
            <Chip tone="accent">{t('family.payerChip')}</Chip>
          </li>
        ) : null}
        {family.dependents.map((person) => (
          <li key={person.memberId} className="flex min-h-11 flex-col justify-center p-3 text-[14px]">
            <span>{person.name}</span>
            <span className="text-[12px] text-foam-45">
              {person.memberNo} · {t('family.since', { date: day(person.linkedOn) })}
            </span>
          </li>
        ))}
      </ul>
      {family.dependents.length === 0 ? <p className="text-[13px] text-foam-45">{t('family.nobody')}</p> : null}

      <Panel className="flex flex-col gap-1 p-4">
        <Label>{t('membership.links.familyHint')}</Label>
        <p className="text-[13px] leading-relaxed text-foam-65">{t('family.howTo')}</p>
      </Panel>
    </>
  );
}
