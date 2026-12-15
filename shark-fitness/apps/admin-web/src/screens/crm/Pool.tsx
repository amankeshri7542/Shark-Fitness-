import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LeadPoolItem, LeadPoolView, LeadSlaPolicyView } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { isNotLicensed } from '../../lib/membership-changes';
import { moduleLabel, useT } from '../../lib/i18n';
import { usePermission } from '../../lib/store';
import { Button, Chip, EmptyState, ErrorState, Field, Label, Panel, PermissionState, SelectField, Skeleton, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { SOURCE_LABEL } from '../lead-source';
import { spanText, stageName } from './words';

/* ============================================================================
   Leads → Follow-up pool (S06): open leads nobody owns, soonest due first.
   Anyone with lead.manage claims one for themselves; a manager (lead.assign)
   gives one to someone. Countdowns run from the server's clock, read with
   the list, so a browser set to the wrong time does not move a deadline.
   ========================================================================= */

export const POOL_KEY = ['leads', 'pool'] as const;

/**
 * The server's "now", carried forward by the browser's clock since the list
 * arrived: only the time elapsed on the browser counts, never its own date.
 */
function useServerClock(serverNow: string | undefined, receivedAt: number | undefined): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!serverNow || receivedAt === undefined) return tick;
  return Date.parse(serverNow) + Math.max(0, tick - receivedAt);
}

export function FollowUpPool() {
  const t = useT();
  const canView = usePermission('lead.view');
  const canManage = usePermission('lead.manage');
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const [assigning, setAssigning] = useState<LeadPoolItem | null>(null);

  const pool = useQuery({
    queryKey: POOL_KEY,
    // When the answer arrived, on the browser's clock, so the countdown can run on from serverNow.
    queryFn: async () => ({ ...(await api<LeadPoolView>('/admin/leads/pool')), receivedAt: Date.now() }),
    enabled: canView,
    refetchInterval: 60_000,
  });
  const at = useServerClock(pool.data?.serverNow, pool.data?.receivedAt);

  const claim = useMutation({
    mutationFn: (lead: LeadPoolItem) => api(`/admin/leads/${lead.id}/claim`, { method: 'POST' }),
    onSuccess: (_, lead) => setNotice({ tone: 'good', text: t('crm.pool.claimed', { name: lead.name }) }),
    onError: (error, lead) =>
      setNotice({
        tone: 'bad',
        text:
          error instanceof ApiError && error.details?.code === 'LEAD_ALREADY_CLAIMED'
            ? t('crm.pool.taken', { name: lead.name })
            : error instanceof ApiError
              ? error.message
              : t('crm.pool.failed'),
      }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
    },
  });

  if (!canView) return <PermissionState what={t('crm.pool.noPermission')} />;
  if (pool.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('crm.pool.loading')}>
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
    );
  }
  if (pool.error || !pool.data) {
    if (isNotLicensed(pool.error)) {
      return (
        <div role="status" className="flex flex-col items-start gap-1.5 p-6">
          <Label>{t('licence.notIncluded.title')}</Label>
          <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'crm') })}</p>
        </div>
      );
    }
    return (
      <ErrorState
        title={t('crm.pool.error')}
        body={pool.error instanceof ApiError ? pool.error.message : t('crm.pool.failed')}
        onRetry={() => void pool.refetch()}
        requestId={pool.error instanceof ApiError ? pool.error.requestId : undefined}
        error={pool.error}
      />
    );
  }

  const { items, canAssign } = pool.data;

  return (
    <div className="flex flex-col">
      <Panel title={t('crm.pool.title')} className="border-b border-line">
        <p className="px-3.5 pt-3 text-[12px] text-foam-65">{t('crm.pool.intro')}</p>
        {notice ? (
          <p role="status" className={notice.tone === 'good' ? 'px-3.5 pt-2 text-[12px] text-kelp' : 'px-3.5 pt-2 text-[12px] text-flare'}>
            {notice.text}
          </p>
        ) : null}
        {items.length === 0 ? (
          <EmptyState title={t('crm.pool.empty.title')} body={t('crm.pool.empty.body')} />
        ) : (
          <TableScroll>
            <Table label={t('crm.pool.title')}>
              <THead>
                <TH>{t('crm.pool.column.lead')}</TH>
                <TH>{t('crm.pool.column.stage')}</TH>
                <TH>{t('crm.pool.column.due')}</TH>
                <TH>{t('crm.pool.column.actions')}</TH>
              </THead>
              <tbody>
                {items.map((lead) => {
                  const due = lead.dueAt ? Date.parse(lead.dueAt) : null;
                  const overdue = due !== null && due < at;
                  return (
                    <TR key={lead.id}>
                      <TD>
                        <Link to="/leads/$leadId" params={{ leadId: lead.id }} className="text-[13px] hover:text-sonar">
                          {lead.name}
                        </Link>
                        <span className="block text-[11px] text-foam-45">
                          {lead.branchName} · {SOURCE_LABEL[lead.source] ?? lead.source.replace(/_/g, ' ')}
                        </span>
                      </TD>
                      <TD>{stageName(t, lead.stage)}</TD>
                      <TD>
                        {due === null ? (
                          t('crm.pool.noDue')
                        ) : overdue ? (
                          <Chip tone="bad">{t('crm.pool.overdueBy', { time: spanText(t, at - due) })}</Chip>
                        ) : (
                          <Chip tone="accent">{t('crm.pool.dueIn', { time: spanText(t, due - at) })}</Chip>
                        )}
                      </TD>
                      <TD>
                        <div className="flex gap-1.5">
                          {canManage ? (
                            <Button
                              variant="outline"
                              aria-label={t('crm.pool.claimLabel', { name: lead.name })}
                              disabled={claim.isPending}
                              onClick={() => {
                                setNotice(null);
                                claim.mutate(lead);
                              }}
                            >
                              {t('crm.pool.claim')}
                            </Button>
                          ) : null}
                          {canAssign ? (
                            <Button variant="ghost" aria-label={t('crm.pool.assignLabel', { name: lead.name })} onClick={() => setAssigning(lead)}>
                              {t('crm.pool.assign')}
                            </Button>
                          ) : null}
                        </div>
                      </TD>
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      <SlaHoursPanel />

      {assigning ? (
        <AssignDialog
          lead={assigning}
          onClose={() => setAssigning(null)}
          onDone={() => {
            setNotice({ tone: 'good', text: t('crm.pool.assigned', { name: assigning.name }) });
            setAssigning(null);
          }}
        />
      ) : null}
    </div>
  );
}

function AssignDialog({ lead, onClose, onDone }: { lead: LeadPoolItem; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [ownerId, setOwnerId] = useState('');
  const owners = useQuery({
    queryKey: ['leads', 'owners', lead.branchId],
    queryFn: () => api<{ items: Array<{ id: string; name: string }> }>(`/admin/leads/owners?branchId=${lead.branchId}`),
  });
  const assign = useMutation({
    mutationFn: () => api(`/admin/leads/${lead.id}/assign`, { method: 'POST', body: { ownerId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      onDone();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t('crm.pool.assignTitle', { name: lead.name })}
      width="w-[min(440px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('crm.move.cancel')}
          </Button>
          <Button variant="cta" disabled={!ownerId} pending={assign.isPending} onClick={() => assign.mutate()}>
            {t('crm.pool.assignSave')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <SelectField
          label={t('crm.pool.assignOwner')}
          value={ownerId}
          onChange={(e) => setOwnerId(e.target.value)}
          disabled={owners.isLoading}
          options={[{ value: '', label: t('crm.pool.assignChoose') }, ...(owners.data?.items ?? []).map((o) => ({ value: o.id, label: o.name }))]}
        />
        {assign.isError ? (
          <p role="alert" className="text-[12px] text-flare">
            {assign.error instanceof ApiError ? assign.error.message : t('crm.pool.failed')}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** The gym's follow-up hours per stage. Read by anyone who sees leads; changed only with settings.manage. */
export function SlaHoursPanel() {
  const t = useT();
  const canEdit = usePermission('settings.manage');
  const queryClient = useQueryClient();
  const policy = useQuery({ queryKey: ['leads', 'sla-policy'], queryFn: () => api<LeadSlaPolicyView>('/admin/leads/sla-policy') });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [saved, setSaved] = useState(false);

  const save = useMutation({
    mutationFn: (values: Record<string, string>) => {
      const hours: Record<string, number> = {};
      for (const [stage, value] of Object.entries(values)) if (value.trim()) hours[stage] = Number(value);
      return api<LeadSlaPolicyView>('/admin/leads/sla-policy', {
        method: 'PUT',
        body: { slaHoursByStage: Object.keys(hours).length ? hours : null },
      });
    },
    onSuccess: () => {
      setSaved(true);
      setDraft(null);
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
    },
  });

  if (policy.isLoading || !policy.data) return policy.error ? null : <Skeleton className="m-3.5 h-16" />;
  const view = policy.data;
  const values = draft ?? Object.fromEntries(view.stages.map((stage) => [stage, view.slaHoursByStage?.[stage]?.toString() ?? '']));
  const invalid = Object.values(values).some((v) => v.trim() !== '' && (!/^\d+$/.test(v.trim()) || Number(v) < view.minHours || Number(v) > view.maxHours));

  return (
    <Panel
      title={t('crm.sla.title')}
      action={<Chip tone={view.source === 'tenant' ? 'accent' : 'neutral'}>{view.source === 'tenant' ? t('crm.sla.custom') : t('crm.sla.standard')}</Chip>}
    >
      <p className="px-3.5 pt-3 text-[12px] text-foam-65">{t('crm.sla.intro', { hours: view.defaultStaleHours })}</p>
      <div className="grid grid-cols-2 gap-3 p-3.5 md:grid-cols-4">
        {view.stages.map((stage) => (
          <Field
            key={stage}
            label={stageName(t, stage)}
            inputMode="numeric"
            value={values[stage] ?? ''}
            disabled={!canEdit}
            placeholder={String(view.defaultStaleHours)}
            onChange={(e) => {
              setSaved(false);
              setDraft({ ...values, [stage]: e.target.value });
            }}
          />
        ))}
      </div>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-line px-3.5 py-2.5">
          <Button variant="cta" disabled={invalid || draft === null} pending={save.isPending} onClick={() => save.mutate(values)}>
            {t('crm.sla.save')}
          </Button>
          <span className={invalid ? 'text-[12px] text-flare' : 'text-[12px] text-foam-45'}>{t('crm.sla.range', { min: view.minHours, max: view.maxHours })}</span>
          {saved ? (
            <span role="status" className="text-[12px] text-kelp">
              {t('crm.sla.saved')}
            </span>
          ) : null}
          {save.isError ? (
            <span role="alert" className="text-[12px] text-flare">
              {save.error instanceof ApiError ? save.error.message : t('crm.sla.failed')}
            </span>
          ) : null}
        </div>
      ) : (
        <p className="border-t border-line px-3.5 py-2.5 text-[12px] text-foam-45">{t('crm.sla.ownerOnly')}</p>
      )}
    </Panel>
  );
}
