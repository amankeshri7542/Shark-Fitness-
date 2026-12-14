import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { MemberOrigin, MemberReferralCode } from '@shark/contracts';
import { formatDate } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useBranchTimeZone, usePermission } from '../../lib/store';
import { Button, Label, Panel } from '../../ui/console';
import { SOURCE_LABEL } from '../lead-source';

/**
 * S06, on the member profile: the lead this member came from (needs
 * lead.view; the server leaves it null otherwise) and their referral code.
 * Rendered only when the gym holds CRM: the server omits both keys without it.
 */
export function MemberCrmPanel({ memberId, origin, referralCode }: { memberId: string; origin: MemberOrigin | null; referralCode: string | null }) {
  const t = useT();
  const canLeads = usePermission('lead.view');
  const canManage = usePermission('lead.manage');
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const make = useMutation({
    mutationFn: () => api<MemberReferralCode>(`/admin/members/${memberId}/referral-code`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['member', memberId] }),
  });
  const code = referralCode ?? (make.isSuccess ? make.data.code : null);

  return (
    <>
      {canLeads ? (
        <Panel title={t('crm.origin.title')}>
          {origin ? (
            <div className="flex flex-col gap-1 px-3.5 py-3 text-[13px]">
              <p>
                {t('crm.origin.lead', {
                  source: SOURCE_LABEL[origin.source] ?? origin.source.replace(/_/g, ' '),
                  date: formatDate(origin.capturedAt, timeZone),
                })}
              </p>
              {origin.campaign ? <p className="text-[12px] text-foam-65">{t('crm.origin.campaign', { campaign: origin.campaign })}</p> : null}
              {origin.referralCode ? <p className="text-[12px] text-foam-65">{t('crm.origin.referral', { code: origin.referralCode })}</p> : null}
              <Link to="/leads/$leadId" params={{ leadId: origin.leadId }} className="text-[12px] underline hover:text-sonar">
                {t('crm.origin.open')}
              </Link>
            </div>
          ) : (
            <p className="px-3.5 py-3 text-[12px] text-foam-45">{t('crm.origin.none')}</p>
          )}
        </Panel>
      ) : null}
      <Panel title={t('crm.code.title')}>
        <div className="flex flex-wrap items-center gap-3 px-3.5 py-3">
          {code ? (
            <>
              <Label>{t('crm.code.title')}</Label>
              <span className="font-mono text-[14px] tracking-wider">{code}</span>
            </>
          ) : (
            <>
              <span className="text-[12px] text-foam-45">{t('crm.code.none')}</span>
              {canManage ? (
                <Button variant="outline" pending={make.isPending} pendingLabel={t('crm.code.making')} onClick={() => make.mutate()}>
                  {t('crm.code.make')}
                </Button>
              ) : null}
            </>
          )}
          {make.isError ? (
            <p role="alert" className="w-full text-[12px] text-flare">
              {make.error instanceof ApiError ? make.error.message : t('crm.code.failed')}
            </p>
          ) : null}
        </div>
      </Panel>
    </>
  );
}
