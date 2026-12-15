import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LapsedRow, LapsedView, RenewalContactOutcome, RenewalContactView, RenewalRow, RenewalsView, WinBackResult } from '@shark/contracts';
import { RENEWAL_CONTACT_OUTCOMES, formatMoney, instantOfWallClock } from '@shark/domain';
import { formatCalendarDate, formatDate } from '@shark/domain/format';
import { ApiError, api } from '../lib/api';
import { isNotLicensed } from '../lib/membership-changes';
import { moduleLabel, useT } from '../lib/i18n';
import { useBranchScope, useBranchTimeZone, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Label,
  PermissionState,
  Segmented,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  Tabs,
  TD,
  TextAreaField,
  TH,
  THead,
  TR,
  type Tone,
} from '../ui/console';
import { Modal } from '../ui/overlay';
import { outcomeName } from './crm/words';

/* ============================================================================
   Renewals (S06): memberships ending in the next 7, 15 or 30 days with the
   member's churn risk and the reasons behind it, and members whose
   membership lapsed. The desk logs its calls here and opens a win-back lead
   for a lapsed member. Nothing on this screen sends a message.
   ========================================================================= */

type Tab = '7' | '15' | '30' | 'lapsed';
type LapsedWindow = '30' | '60' | '90';

const BAND_TONE: Record<string, Tone> = { low: 'good', watch: 'warn', high: 'bad' };

export default function RenewalsScreen() {
  const t = useT();
  const canView = usePermission('lead.view');
  const canManage = usePermission('lead.manage');
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [tab, setTab] = useState<Tab>('7');
  const [lapsedDays, setLapsedDays] = useState<LapsedWindow>('30');
  const [calling, setCalling] = useState<{ memberId: string; name: string } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const queryClient = useQueryClient();

  const due = useQuery({
    queryKey: ['renewals', 'due', tab, branchId],
    queryFn: () => api<RenewalsView>(`/admin/renewals?within=${tab}`, { branchId }),
    enabled: canView && tab !== 'lapsed',
  });
  const lapsed = useQuery({
    queryKey: ['renewals', 'lapsed', lapsedDays, branchId],
    queryFn: () => api<LapsedView>(`/admin/renewals/lapsed?days=${lapsedDays}`, { branchId }),
    enabled: canView && tab === 'lapsed',
  });

  const winBack = useMutation({
    mutationFn: (row: LapsedRow) => api<WinBackResult>(`/admin/renewals/${row.memberId}/win-back`, { method: 'POST' }),
    onSuccess: (result, row) => {
      setNotice({ tone: 'good', text: result.created ? t('crm.renewals.winBackCreated', { name: row.name }) : t('crm.renewals.winBackExisting', { name: row.name }) });
      void queryClient.invalidateQueries({ queryKey: ['renewals'] });
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (error) => setNotice({ tone: 'bad', text: error instanceof ApiError ? error.message : t('crm.renewals.winBackFailed') }),
  });

  if (!canView) {
    return (
      <Page title={t('crm.renewals.title')}>
        <PermissionState what={t('crm.renewals.noPermission')} />
      </Page>
    );
  }

  const active = tab === 'lapsed' ? lapsed : due;
  const tabs = (
    <Tabs
      label={t('crm.renewals.tabs')}
      active={tab}
      onChange={(key) => {
        setNotice(null);
        setTab(key as Tab);
      }}
      items={[
        { key: '7', label: t('crm.renewals.within', { days: 7 }) },
        { key: '15', label: t('crm.renewals.within', { days: 15 }) },
        { key: '30', label: t('crm.renewals.within', { days: 30 }) },
        { key: 'lapsed', label: t('crm.renewals.lapsed') },
      ]}
    />
  );

  let body: React.ReactNode;
  if (active.isLoading) {
    body = (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('crm.renewals.loading')}>
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
    );
  } else if (active.error || !active.data) {
    body = isNotLicensed(active.error) ? (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'crm') })}</p>
      </div>
    ) : (
      <ErrorState
        title={t('crm.renewals.error')}
        body={active.error instanceof ApiError ? active.error.message : t('crm.renewals.error')}
        onRetry={() => void active.refetch()}
        requestId={active.error instanceof ApiError ? active.error.requestId : undefined}
        error={active.error}
      />
    );
  } else if (tab === 'lapsed') {
    body = (
      <LapsedTable
        view={lapsed.data!}
        timeZone={timeZone}
        canManage={canManage}
        pending={winBack.isPending}
        onCall={(row) => setCalling({ memberId: row.memberId, name: row.name })}
        onWinBack={(row) => {
          setNotice(null);
          winBack.mutate(row);
        }}
      />
    );
  } else {
    body = <DueTable view={due.data!} timeZone={timeZone} canManage={canManage} onCall={(row) => setCalling({ memberId: row.memberId, name: row.name })} />;
  }

  return (
    <Page title={t('crm.renewals.title')}>
      {tabs}
      <div className="flex flex-wrap items-end gap-3 border-b border-line p-3.5">
        <p className="max-w-[70ch] flex-1 text-[12px] text-foam-65">{t('crm.renewals.intro')}</p>
        {tab === 'lapsed' ? (
          <div className="flex flex-col gap-1.5">
            <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('crm.renewals.lapsedWindow')}</span>
            <Segmented<LapsedWindow>
              label={t('crm.renewals.lapsedWindow')}
              value={lapsedDays}
              onChange={setLapsedDays}
              options={(['30', '60', '90'] as const).map((d) => ({ value: d, label: t('crm.renewals.within', { days: Number(d) }) }))}
            />
          </div>
        ) : null}
      </div>
      {notice ? (
        <p role={notice.tone === 'bad' ? 'alert' : 'status'} className={`border-b border-line px-3.5 py-2 text-[12px] ${notice.tone === 'bad' ? 'text-flare' : 'text-kelp'}`}>
          {notice.text}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">{body}</div>
      {calling ? (
        <ContactDialog
          memberId={calling.memberId}
          name={calling.name}
          timeZone={timeZone}
          onClose={() => setCalling(null)}
          onSaved={() => {
            setNotice({ tone: 'good', text: t('crm.renewals.contact.saved', { name: calling.name }) });
            setCalling(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function LastContact({ contact, timeZone }: { contact: RenewalContactView | null; timeZone: string }) {
  const t = useT();
  if (!contact) return <span className="text-foam-45">{t('crm.renewals.noCall')}</span>;
  return (
    <span>
      {outcomeName(t, contact.outcome)}
      <span className="block text-[11px] text-foam-45">
        {formatDate(contact.at, timeZone)} · {contact.staffName}
      </span>
    </span>
  );
}

function DueTable({ view, timeZone, canManage, onCall }: { view: RenewalsView; timeZone: string; canManage: boolean; onCall: (row: RenewalRow) => void }) {
  const t = useT();
  if (view.items.length === 0) return <EmptyState title={t('crm.renewals.empty.title')} body={t('crm.renewals.empty.body', { days: view.within })} />;
  return (
    <TableScroll>
      <Table label={t('crm.renewals.title')}>
        <THead>
          <TH>{t('crm.renewals.column.member')}</TH>
          <TH>{t('crm.renewals.column.plan')}</TH>
          <TH>{t('crm.renewals.column.ends')}</TH>
          <TH numeric>{t('crm.renewals.column.dues')}</TH>
          <TH>{t('crm.renewals.column.lastVisit')}</TH>
          <TH>{t('crm.renewals.column.risk')}</TH>
          <TH>{t('crm.renewals.column.lastContact')}</TH>
          <TH>{t('crm.renewals.column.actions')}</TH>
        </THead>
        <tbody>
          {view.items.map((row) => (
            <TR key={row.membershipId}>
              <TD>
                <Link to="/members/$memberId" params={{ memberId: row.memberId }} className="text-[13px] hover:text-sonar">
                  {row.name}
                </Link>
                <span className="block text-[11px] text-foam-45">
                  {row.memberNo} · {row.branchName}
                </span>
              </TD>
              <TD>
                {row.planName}
                {row.autoRenew ? (
                  <Chip tone="neutral" className="ml-1">
                    {t('crm.renewals.autoRenew')}
                  </Chip>
                ) : null}
              </TD>
              <TD>
                {formatCalendarDate(row.endsOn)}
                <span className="block text-[11px] text-foam-45">{t('crm.renewals.daysLeft', { days: row.daysLeft })}</span>
              </TD>
              <TD numeric>{row.duesMinor === null ? '—' : formatMoney(row.duesMinor, 'INR')}</TD>
              <TD>{row.lastVisitAt ? formatDate(row.lastVisitAt, timeZone) : t('crm.renewals.never')}</TD>
              <TD>
                <Chip tone={BAND_TONE[row.risk.band] ?? 'neutral'}>
                  {t('crm.renewals.riskScore', { band: t(`crm.renewals.risk.${row.risk.band}`), score: row.risk.score })}
                </Chip>
                {row.risk.reasons.length > 0 ? (
                  <ul className="mt-1 text-[11px] text-foam-65">
                    {row.risk.reasons.map((reason) => (
                      <li key={reason.code}>{reason.label}</li>
                    ))}
                  </ul>
                ) : row.risk.suppressed ? (
                  <span className="mt-1 block text-[11px] text-foam-45">{row.risk.suppressed}</span>
                ) : null}
              </TD>
              <TD>
                <LastContact contact={row.lastContact} timeZone={timeZone} />
              </TD>
              <TD>
                {canManage ? (
                  <Button variant="outline" aria-label={t('crm.renewals.logCallLabel', { name: row.name })} onClick={() => onCall(row)}>
                    {t('crm.renewals.logCall')}
                  </Button>
                ) : null}
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </TableScroll>
  );
}

function LapsedTable({
  view,
  timeZone,
  canManage,
  pending,
  onCall,
  onWinBack,
}: {
  view: LapsedView;
  timeZone: string;
  canManage: boolean;
  pending: boolean;
  onCall: (row: LapsedRow) => void;
  onWinBack: (row: LapsedRow) => void;
}) {
  const t = useT();
  if (view.items.length === 0) return <EmptyState title={t('crm.renewals.lapsedEmpty.title')} body={t('crm.renewals.lapsedEmpty.body', { days: view.days })} />;
  return (
    <TableScroll>
      <Table label={t('crm.renewals.lapsed')}>
        <THead>
          <TH>{t('crm.renewals.column.member')}</TH>
          <TH>{t('crm.renewals.column.plan')}</TH>
          <TH>{t('crm.renewals.column.ended')}</TH>
          <TH>{t('crm.renewals.column.lastVisit')}</TH>
          <TH>{t('crm.renewals.column.lastContact')}</TH>
          <TH>{t('crm.renewals.column.actions')}</TH>
        </THead>
        <tbody>
          {view.items.map((row) => (
            <TR key={row.memberId}>
              <TD>
                <Link to="/members/$memberId" params={{ memberId: row.memberId }} className="text-[13px] hover:text-sonar">
                  {row.name}
                </Link>
                <span className="block text-[11px] text-foam-45">
                  {row.memberNo} · {row.branchName}
                </span>
              </TD>
              <TD>{row.planName}</TD>
              <TD>
                {formatCalendarDate(row.endedOn)}
                <span className="block text-[11px] text-foam-45">{t('crm.renewals.daysSince', { days: row.daysSince })}</span>
              </TD>
              <TD>{row.lastVisitAt ? formatDate(row.lastVisitAt, timeZone) : t('crm.renewals.never')}</TD>
              <TD>
                <LastContact contact={row.lastContact} timeZone={timeZone} />
              </TD>
              <TD>
                <div className="flex flex-wrap gap-1.5">
                  {row.winBackLeadId ? (
                    <Link to="/leads/$leadId" params={{ leadId: row.winBackLeadId }} className="text-[12px] underline">
                      {t('crm.renewals.openLead')}
                    </Link>
                  ) : canManage ? (
                    <Button variant="cta" disabled={pending} aria-label={t('crm.renewals.winBackLabel', { name: row.name })} onClick={() => onWinBack(row)}>
                      {t('crm.renewals.winBack')}
                    </Button>
                  ) : null}
                  {canManage ? (
                    <Button variant="outline" aria-label={t('crm.renewals.logCallLabel', { name: row.name })} onClick={() => onCall(row)}>
                      {t('crm.renewals.logCall')}
                    </Button>
                  ) : null}
                </div>
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </TableScroll>
  );
}

function ContactDialog({
  memberId,
  name,
  timeZone,
  onClose,
  onSaved,
}: {
  memberId: string;
  name: string;
  timeZone: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<RenewalContactOutcome>('reached');
  const [note, setNote] = useState('');
  const [followUp, setFollowUp] = useState('');

  const save = useMutation({
    mutationFn: () => {
      const followUpMs = followUp ? instantOfWallClock(followUp, timeZone) : null;
      return api(`/admin/renewals/${memberId}/contacts`, {
        method: 'POST',
        body: {
          outcome,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(followUpMs !== null ? { followUpAt: new Date(followUpMs).toISOString() } : {}),
        },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['renewals'] });
      onSaved();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={t('crm.renewals.contact.title', { name })}
      width="w-[min(480px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('crm.move.cancel')}
          </Button>
          <Button variant="cta" pending={save.isPending} onClick={() => save.mutate()}>
            {t('crm.renewals.contact.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <SelectField
          label={t('crm.renewals.contact.outcome')}
          value={outcome}
          onChange={(e) => setOutcome(e.target.value as RenewalContactOutcome)}
          options={RENEWAL_CONTACT_OUTCOMES.map((value) => ({ value, label: outcomeName(t, value) }))}
        />
        <TextAreaField label={t('crm.renewals.contact.note')} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        <Field label={t('crm.renewals.contact.followUp')} type="datetime-local" value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
        {save.isError ? (
          <p role="alert" className="text-[12px] text-flare">
            {save.error instanceof ApiError ? save.error.message : t('crm.renewals.contact.failed')}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
