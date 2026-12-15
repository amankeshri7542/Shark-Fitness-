import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReferralPolicyView, ReferralRow, ReferralsView } from '@shark/contracts';
import { formatDate } from '@shark/domain/format';
import { ApiError, api } from '../lib/api';
import { isNotLicensed } from '../lib/membership-changes';
import { moduleLabel, useT, type T } from '../lib/i18n';
import { useBranchScope, useBranchTimeZone, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import {
  Button,
  Checkbox,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Label,
  Panel,
  PermissionState,
  Segmented,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TextAreaField,
  TH,
  THead,
  TR,
  type Tone,
} from '../ui/console';
import { Modal } from '../ui/overlay';
import { referralStateName } from './crm/words';

/* ============================================================================
   Referrals (S06): friends who came in with a member's code, at the desk or
   on the website, and what the gym gives for them. The reward is the owner's
   rule (off until set) and is only ever credits on the referrer's account,
   issued once; a referral that looks wrong waits for a person.
   ========================================================================= */

type Filter = 'all' | 'converted' | 'pending' | 'approved' | 'rejected';

const STATE_TONE: Record<string, Tone> = { pending: 'neutral', converted: 'accent', approved: 'good', rejected: 'bad', invited: 'neutral', joined: 'good' };

function rewardText(t: T, kind: string | null, units: number | null): string {
  if (!kind || !units) return t('crm.referrals.reward.none');
  return kind === 'pt' ? t('crm.referrals.reward.pt', { units }) : t('crm.referrals.reward.class', { units });
}

export default function ReferralsScreen() {
  const t = useT();
  const canView = usePermission('lead.view');
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [filter, setFilter] = useState<Filter>('converted');
  const [rejecting, setRejecting] = useState<ReferralRow | null>(null);
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const queryClient = useQueryClient();

  const list = useQuery({
    queryKey: ['referrals', filter, branchId],
    queryFn: () => api<ReferralsView>(`/admin/referrals${filter === 'all' ? '' : `?state=${filter}`}`, { branchId }),
    enabled: canView,
  });

  const approve = useMutation({
    mutationFn: (row: ReferralRow) => api<{ referral: ReferralRow; alreadyApproved: boolean }>(`/admin/referrals/${row.id}/approve`, { method: 'POST' }),
    onSuccess: (_, row) => {
      setNotice({ tone: 'good', text: t('crm.referrals.approved', { name: row.referrer.name }) });
      void queryClient.invalidateQueries({ queryKey: ['referrals'] });
    },
    onError: (error) => setNotice({ tone: 'bad', text: error instanceof ApiError ? error.message : t('crm.referrals.failed') }),
  });

  if (!canView) {
    return (
      <Page title={t('crm.referrals.title')}>
        <PermissionState what={t('crm.referrals.noPermission')} />
      </Page>
    );
  }

  let body: React.ReactNode;
  if (list.isLoading) {
    body = (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('crm.referrals.loading')}>
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
    );
  } else if (list.error || !list.data) {
    body = isNotLicensed(list.error) ? (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'crm') })}</p>
      </div>
    ) : (
      <ErrorState
        title={t('crm.referrals.error')}
        body={list.error instanceof ApiError ? list.error.message : t('crm.referrals.error')}
        onRetry={() => void list.refetch()}
        requestId={list.error instanceof ApiError ? list.error.requestId : undefined}
        error={list.error}
      />
    );
  } else {
    const { items, canApprove, policy } = list.data;
    body = (
      <>
        {canApprove && !policy.configured ? <p className="border-b border-line px-3.5 py-2 text-[12px] text-foam-65">{t('crm.referrals.noRule')}</p> : null}
        {items.length === 0 ? (
          <EmptyState title={t('crm.referrals.empty.title')} body={t('crm.referrals.empty.body')} />
        ) : (
          <TableScroll>
            <Table label={t('crm.referrals.title')}>
              <THead>
                <TH>{t('crm.referrals.column.referrer')}</TH>
                <TH>{t('crm.referrals.column.friend')}</TH>
                <TH>{t('crm.referrals.column.state')}</TH>
                <TH>{t('crm.referrals.column.reward')}</TH>
                <TH>{t('crm.referrals.column.actions')}</TH>
              </THead>
              <tbody>
                {items.map((row) => (
                  <TR key={row.id}>
                    <TD>
                      <Link to="/members/$memberId" params={{ memberId: row.referrer.memberId }} className="text-[13px] hover:text-sonar">
                        {row.referrer.name}
                      </Link>
                      <span className="block text-[11px] text-foam-45">
                        {row.referrer.memberNo} · {row.code}
                      </span>
                    </TD>
                    <TD>
                      {row.leadId ? (
                        <Link to="/leads/$leadId" params={{ leadId: row.leadId }} className="text-[13px] hover:text-sonar">
                          {row.inviteeName ?? '—'}
                        </Link>
                      ) : (
                        <span className="text-[13px]">{row.inviteeName ?? '—'}</span>
                      )}
                      <span className="block text-[11px] text-foam-45">{formatDate(row.createdAt, timeZone)}</span>
                    </TD>
                    <TD>
                      <Chip tone={STATE_TONE[row.state] ?? 'neutral'}>{referralStateName(t, row.state)}</Chip>
                      {row.suspiciousReason ? (
                        <Chip tone="warn" className="ml-1">
                          {t('crm.referrals.check', { reason: row.suspiciousReason })}
                        </Chip>
                      ) : null}
                      {row.rejectedReason ? <span className="mt-1 block text-[11px] text-foam-45">{row.rejectedReason}</span> : null}
                    </TD>
                    <TD>{row.reward ? rewardText(t, row.reward.kind, row.reward.units) : t('crm.referrals.reward.none')}</TD>
                    <TD>
                      {canApprove && (row.state === 'converted' || row.state === 'pending') ? (
                        <div className="flex flex-wrap gap-1.5">
                          {row.state === 'converted' ? (
                            <Button
                              variant="cta"
                              disabled={!policy.configured || approve.isPending}
                              aria-label={t('crm.referrals.approveLabel', { name: row.referrer.name })}
                              onClick={() => {
                                setNotice(null);
                                approve.mutate(row);
                              }}
                            >
                              {t('crm.referrals.approve')}
                            </Button>
                          ) : null}
                          <Button variant="danger" aria-label={t('crm.referrals.rejectLabel', { name: row.inviteeName ?? row.code })} onClick={() => setRejecting(row)}>
                            {t('crm.referrals.reject')}
                          </Button>
                        </div>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        )}
        <ReferralRulePanel policy={policy} />
      </>
    );
  }

  return (
    <Page title={t('crm.referrals.title')}>
      <div className="flex flex-wrap items-end gap-3 border-b border-line p-3.5">
        <p className="max-w-[70ch] flex-1 text-[12px] text-foam-65">{t('crm.referrals.intro')}</p>
        <Segmented<Filter>
          label={t('crm.referrals.filter')}
          value={filter}
          onChange={(value) => {
            setNotice(null);
            setFilter(value);
          }}
          options={(['converted', 'pending', 'approved', 'rejected', 'all'] as const).map((value) => ({
            value,
            label: t(`crm.referrals.filter.${value}`),
          }))}
        />
      </div>
      {notice ? (
        <p role={notice.tone === 'bad' ? 'alert' : 'status'} className={`border-b border-line px-3.5 py-2 text-[12px] ${notice.tone === 'bad' ? 'text-flare' : 'text-kelp'}`}>
          {notice.text}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      {rejecting ? (
        <RejectDialog
          row={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            setNotice({ tone: 'good', text: t('crm.referrals.rejected') });
            setRejecting(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function RejectDialog({ row, onClose, onDone }: { row: ReferralRow; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const reject = useMutation({
    mutationFn: () => api(`/admin/referrals/${row.id}/reject`, { method: 'POST', body: { reason: reason.trim() } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['referrals'] });
      onDone();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('crm.referrals.rejectTitle', { name: row.inviteeName ?? row.code })}
      width="w-[min(440px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('crm.move.cancel')}
          </Button>
          <Button variant="danger" disabled={reason.trim().length < 3} pending={reject.isPending} onClick={() => reject.mutate()}>
            {t('crm.referrals.rejectSave')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <TextAreaField label={t('crm.referrals.rejectReason')} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        {reject.isError ? (
          <p role="alert" className="text-[12px] text-flare">
            {reject.error instanceof ApiError ? reject.error.message : t('crm.referrals.failed')}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** The owner's referral reward rule. Shown to everyone who sees referrals; changed only with settings.manage. */
export function ReferralRulePanel({ policy }: { policy: ReferralPolicyView }) {
  const t = useT();
  const canEdit = usePermission('settings.manage');
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(policy.enabled);
  const [kind, setKind] = useState<string>(policy.rewardKind ?? '');
  const [units, setUnits] = useState(policy.rewardUnits?.toString() ?? '');
  const [validDays, setValidDays] = useState(policy.rewardValidDays?.toString() ?? '');
  const [requiresApproval, setRequiresApproval] = useState(policy.requiresApproval);
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: () =>
      api<ReferralPolicyView>('/admin/referrals/settings', {
        method: 'PUT',
        body: {
          enabled,
          rewardKind: kind || null,
          rewardUnits: units.trim() ? Number(units) : null,
          rewardValidDays: validDays.trim() ? Number(validDays) : null,
          requiresApproval,
        },
      }),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['referrals'] });
    },
  });

  const summary = policy.configured
    ? t('crm.rule.on', { reward: rewardText(t, policy.rewardKind, policy.rewardUnits), approval: policy.requiresApproval ? 'yes' : 'no' })
    : t('crm.rule.off');

  return (
    <Panel title={t('crm.rule.title')} className="border-t border-line">
      <p className="px-3.5 pt-3 text-[12px] text-foam-80">{summary}</p>
      {canEdit ? (
        <div className="flex flex-col gap-3 p-3.5">
          <Checkbox
            label={t('crm.rule.enabled')}
            checked={enabled}
            onChange={(e) => {
              setSaved(false);
              setEnabled(e.target.checked);
            }}
          />
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <SelectField
              label={t('crm.rule.kind')}
              value={kind}
              onChange={(e) => {
                setSaved(false);
                setKind(e.target.value);
              }}
              options={[
                { value: '', label: t('crm.rule.kind.choose') },
                { value: 'class', label: t('crm.rule.kind.class') },
                { value: 'pt', label: t('crm.rule.kind.pt') },
              ]}
            />
            <Field
              label={t('crm.rule.units')}
              inputMode="numeric"
              value={units}
              onChange={(e) => {
                setSaved(false);
                setUnits(e.target.value);
              }}
            />
            <Field
              label={t('crm.rule.valid')}
              hint={t('crm.rule.validHint')}
              inputMode="numeric"
              value={validDays}
              onChange={(e) => {
                setSaved(false);
                setValidDays(e.target.value);
              }}
            />
          </div>
          <Checkbox
            label={t('crm.rule.approval')}
            hint={t('crm.rule.approvalHint')}
            checked={requiresApproval}
            onChange={(e) => {
              setSaved(false);
              setRequiresApproval(e.target.checked);
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="cta" pending={save.isPending} onClick={() => save.mutate()}>
              {t('crm.rule.save')}
            </Button>
            {saved ? (
              <span role="status" className="text-[12px] text-kelp">
                {t('crm.rule.saved')}
              </span>
            ) : null}
            {save.isError ? (
              <span role="alert" className="text-[12px] text-flare">
                {save.error instanceof ApiError ? save.error.message : t('crm.rule.failed')}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="px-3.5 py-2.5 text-[12px] text-foam-45">{t('crm.rule.ownerOnly')}</p>
      )}
    </Panel>
  );
}
