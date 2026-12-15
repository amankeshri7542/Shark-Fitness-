import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../lib/api';
import { useAdmin, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { buttonClass, Button, Chip, EmptyState, ErrorState, Field, Panel, PermissionState, Segmented, SelectField, Skeleton } from '../ui/console';
import { Modal } from '../ui/overlay';
import { SOURCE_LABEL } from './lead-source';
import type { LeadStage } from '@shark/contracts';
import { isOpenLeadStage } from '@shark/domain';
import { useT } from '../lib/i18n';
import { LeadMoveMenu } from './crm/MoveMenu';
import { FollowUpPool } from './crm/Pool';
import { stageName } from './crm/words';

interface LeadRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  source: string;
  stage: string;
  branchName: string;
  ownerName: string | null;
  expectedValueMinor: number;
  nextActionLabel: string | null;
  slaBreached: boolean;
  duplicateOfId: string | null;
  convertedMemberId: string | null;
  campaign: string | null;
  utm: { source: string | null; medium: string | null; campaign: string | null } | null;
  trial: { requestedAt: string | null; confirmedAt: string | null } | null;
}

interface LeadsPayload {
  total: number;
  byStage: Record<string, number>;
  items: LeadRow[];
  hasMore: boolean;
}

const STAGES = ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'nurture', 'won', 'lost', 'disqualified'] as const;

type SourceFilter = 'all' | 'website';
type View = 'board' | 'pool';

const SOURCES = [
  { value: 'walk_in', label: 'Walk-in' },
  { value: 'web_form', label: 'Web form' },
  { value: 'referral', label: 'Referral' },
  { value: 'campaign', label: 'Campaign' },
  { value: 'trial', label: 'Trial' },
  { value: 'call', label: 'Call' },
  { value: 'import', label: 'Import' },
  { value: 'api', label: 'API' },
] as const;

export default function LeadsScreen() {
  const t = useT();
  const canView = usePermission('lead.view');
  const canManage = usePermission('lead.manage');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<SourceFilter>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [view, setView] = useState<View>('board');
  const [moveNotice, setMoveNotice] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const boardKey = ['leads', search, source] as const;

  /* S06 "Move to…": the card moves at once and moves back if the server
     refuses, with the server's reason. The board is refetched either way. */
  const move = useMutation({
    mutationFn: ({ lead, to, reason }: { lead: LeadRow; to: LeadStage; reason?: string }) =>
      api(`/admin/leads/${lead.id}/stage`, { method: 'POST', body: { to, ...(reason ? { reason } : {}) } }),
    onMutate: async ({ lead, to }) => {
      setMoveNotice(null);
      await queryClient.cancelQueries({ queryKey: boardKey });
      const previous = queryClient.getQueryData<LeadsPayload>(boardKey);
      if (previous) {
        const byStage = { ...previous.byStage };
        byStage[lead.stage] = Math.max(0, (byStage[lead.stage] ?? 1) - 1);
        byStage[to] = (byStage[to] ?? 0) + 1;
        queryClient.setQueryData<LeadsPayload>(boardKey, {
          ...previous,
          byStage,
          items: previous.items.map((item) => (item.id === lead.id ? { ...item, stage: to } : item)),
        });
      }
      return { previous };
    },
    onError: (error, { lead }, context) => {
      if (context?.previous) queryClient.setQueryData(boardKey, context.previous);
      setMoveNotice({
        tone: 'bad',
        text: t('crm.move.failed', { name: lead.name, reason: error instanceof ApiError ? error.message : '' }),
      });
    },
    onSuccess: (_, { lead, to }) => setMoveNotice({ tone: 'good', text: t('crm.move.moved', { name: lead.name, stage: stageName(t, to) }) }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
    },
  });

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: boardKey,
    queryFn: () =>
      api<LeadsPayload>(
        `/admin/leads?limit=500${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ''}${source === 'website' ? '&source=website' : ''}`,
      ),
    enabled: canView,
  });

  if (!canView) {
    return (
      <Page title="Leads">
        <PermissionState what="The lead pipeline" />
      </Page>
    );
  }

  const viewSwitch = (
    <Segmented<View>
      label={t('crm.leads.view')}
      value={view}
      onChange={setView}
      size="md"
      options={[
        { value: 'board', label: t('crm.leads.view.board') },
        { value: 'pool', label: t('crm.leads.view.pool') },
      ]}
    />
  );

  if (view === 'pool') {
    return (
      <Page title="Leads" kicker={t('crm.leads.view.pool')} actions={viewSwitch}>
        <FollowUpPool />
      </Page>
    );
  }

  if (isLoading) {
    return (
      <Page title="Leads" kicker="Loading" actions={viewSwitch}>
        <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      </Page>
    );
  }

  if (error || !data) {
    return (
      <Page title="Leads">
        <ErrorState
          title="Could not load the pipeline"
          body="The API did not answer. Nothing has changed."
          onRetry={() => void refetch()}
          error={error}
        />
      </Page>
    );
  }

  const breachCount = data.items.filter((l) => l.slaBreached).length;

  return (
    <Page
      title="Leads"
      kicker={`${data.total} in view`}
      actions={
        <div className="flex items-center gap-3">
          {viewSwitch}
          <span className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">
            {breachCount > 0 ? `${breachCount} overdue` : 'All on schedule'}
          </span>
          {canManage ? (
            <Button variant="cta" onClick={() => setShowCreate(true)}>
              New lead
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-wrap items-end gap-3 border-b border-line p-3.5">
        <Field
          label="Search"
          placeholder="Name, phone or email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-[320px]"
        />
        <div className="flex flex-col gap-1.5">
          <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">Source</span>
          <Segmented<SourceFilter>
            label="Lead source"
            value={source}
            onChange={setSource}
            size="md"
            options={[
              { value: 'all', label: 'All sources' },
              { value: 'website', label: 'Website' },
            ]}
          />
        </div>
      </div>

      {data.hasMore ? (
        <Panel tone="warn" className="border-b border-line">
          <p className="px-3.5 py-2.5 text-[12px] leading-relaxed">
            Showing {data.items.length} of {data.total} leads. Narrow your search to see the rest — the board does not hide them, it
            just can't fit that many in one request.
          </p>
        </Panel>
      ) : null}

      {moveNotice ? (
        <p role={moveNotice.tone === 'bad' ? 'alert' : 'status'} className={`border-b border-line px-3.5 py-2 text-[12px] ${moveNotice.tone === 'bad' ? 'text-flare' : 'text-kelp'}`}>
          {moveNotice.text}
        </p>
      ) : null}

      {data.items.length === 0 ? (
        <EmptyState
          title={source === 'website' && !search ? 'No website leads yet' : 'No leads yet'}
          body={
            search
              ? 'Nothing matches that search.'
              : source === 'website'
                ? 'Nobody has sent the website’s free-trial or contact form yet. Enquiries appear here the moment they arrive.'
                : 'Capture your first lead to start the pipeline.'
          }
          action={
            search || source !== 'all' ? (
              <Button
                variant="outline"
                onClick={() => {
                  setSearch('');
                  setSource('all');
                }}
              >
                Clear filters
              </Button>
            ) : canManage ? (
              <Button variant="cta" onClick={() => setShowCreate(true)}>
                New lead
              </Button>
            ) : undefined
          }
        />
      ) : (
        // A named, focusable region: the board scrolls sideways inside its own
        // box (never the page), and `relative` keeps the cards' screen-reader
        // text inside it (UX-ADM-007/008).
        <div
          role="region"
          aria-label="Pipeline board"
          tabIndex={0}
          className="relative grid min-w-0 grid-flow-col auto-cols-[260px] gap-px overflow-x-auto bg-line"
        >
          {STAGES.map((stage) => {
            const items = data.items.filter((l) => l.stage === stage);
            return (
              <Panel key={stage} title={`${stage.replace(/_/g, ' ')} · ${data.byStage[stage] ?? 0}`} className="bg-hull">
                <ul className="flex flex-col gap-2 p-2.5">
                  {items.map((lead) => (
                    <li key={lead.id}>
                      <Link
                        to="/leads/$leadId"
                        params={{ leadId: lead.id }}
                        className="block border border-line-strong p-2.5 hover:border-sonar"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px]">{lead.name}</span>
                          {lead.slaBreached ? <Chip tone="bad">overdue</Chip> : null}
                        </div>
                        <div className="mt-1 font-utility text-[10px] uppercase tracking-[0.1em] text-foam-45">
                          {lead.branchName} · {SOURCE_LABEL[lead.source] ?? lead.source.replace(/_/g, ' ')}
                        </div>
                        {lead.trial || lead.campaign ? (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {lead.trial ? (
                              <Chip tone={lead.trial.confirmedAt ? 'good' : 'accent'}>
                                {lead.trial.confirmedAt ? 'trial confirmed' : 'trial requested'}
                              </Chip>
                            ) : null}
                            {lead.campaign ? (
                              <Chip tone="neutral" glyph={false} className="max-w-full truncate">
                                <span className="sr-only">Campaign: </span>
                                {lead.utm?.source ? `${lead.utm.source} · ` : ''}
                                {lead.campaign}
                              </Chip>
                            ) : null}
                          </div>
                        ) : null}
                        {lead.duplicateOfId ? (
                          <Chip tone="warn" className="mt-1.5">
                            possible duplicate
                          </Chip>
                        ) : null}
                        {lead.nextActionLabel ? (
                          <div className="mt-1.5 text-[11px] text-foam-65">{lead.nextActionLabel}</div>
                        ) : null}
                      </Link>
                      {canManage && isOpenLeadStage(lead.stage) && !lead.convertedMemberId ? (
                        <div className="border-x border-b border-line-strong px-2.5 py-1.5">
                          <LeadMoveMenu
                            leadId={lead.id}
                            name={lead.name}
                            stage={lead.stage}
                            disabled={move.isPending && move.variables?.lead.id === lead.id}
                            onMove={(to, reason) => move.mutate({ lead, to, reason })}
                          />
                        </div>
                      ) : null}
                    </li>
                  ))}
                  {items.length === 0 ? <li className="p-2 text-[11px] text-foam-35">Empty</li> : null}
                </ul>
              </Panel>
            );
          })}
        </div>
      )}

      {showCreate ? <CreateLeadSheet onClose={() => setShowCreate(false)} /> : null}
    </Page>
  );
}

interface Owner {
  id: string;
  name: string;
}

/** UX-A02 "Add lead": name/contact/source/branch/owner/value/next action/tags,
 *  with loading, validation, error, and an explicit duplicate-warning state
 *  that never silently merges — the new lead is always created as its own
 *  record and left for a person to review. */
function CreateLeadSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const branches = useAdmin((s) => s.branches);
  const activeBranchId = useAdmin((s) => s.activeBranchId);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [source, setSource] = useState<string>('walk_in');
  const [campaign, setCampaign] = useState('');
  const [branchId, setBranchId] = useState(activeBranchId ?? branches[0]?.id ?? '');
  const [ownerId, setOwnerId] = useState('');
  const [expectedValue, setExpectedValue] = useState('');
  const [nextActionLabel, setNextActionLabel] = useState('');
  const [tags, setTags] = useState('');
  const [referralCode, setReferralCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const owners = useQuery({
    queryKey: ['leads', 'owners', branchId],
    queryFn: () => api<{ items: Owner[] }>(`/admin/leads/owners?branchId=${branchId}`),
    enabled: Boolean(branchId),
  });

  const create = useMutation({
    mutationFn: () =>
      api<{ id: string; duplicateOfId: string | null }>('/admin/leads', {
        method: 'POST',
        body: {
          name: name.trim(),
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          source,
          ...(campaign.trim() ? { campaign: campaign.trim() } : {}),
          branchId,
          ...(ownerId ? { ownerId } : {}),
          expectedValueMinor: expectedValue.trim() ? Math.round(Number(expectedValue) * 100) : 0,
          ...(nextActionLabel.trim() ? { nextActionLabel: nextActionLabel.trim() } : {}),
          ...(referralCode.trim() ? { referralCode: referralCode.trim() } : {}),
          tags: tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      // A flagged duplicate keeps the sheet open (below) so the warning is seen.
      if (!result.duplicateOfId) onClose();
    },
  });

  const submit = (): void => {
    setFieldError(null);
    if (!name.trim()) {
      setFieldError('Name is required.');
      return;
    }
    if (!branchId) {
      setFieldError('Choose a branch.');
      return;
    }
    if (!phone.trim() && !email.trim()) {
      setFieldError('Add a phone number or an email so this lead can be reached.');
      return;
    }
    create.mutate();
  };

  const apiErrorMessage = create.error instanceof ApiError ? create.error.message : create.isError ? 'That did not work.' : null;

  // Success with a flagged duplicate: keep the sheet open so staff can review
  // before dismissing it, rather than closing and losing the warning.
  if (create.isSuccess && create.data.duplicateOfId) {
    return (
      <Modal
        open
        onClose={onClose}
        title="Lead created"
        width="w-[min(480px,100%)]"
        footer={
          <>
            <Link to="/leads/$leadId" params={{ leadId: create.data.duplicateOfId }} onClick={onClose} className={buttonClass('outline')}>
              View the other lead
            </Link>
            <Link to="/leads/$leadId" params={{ leadId: create.data.id }} onClick={onClose} className={buttonClass('cta')}>
              View this lead
            </Link>
          </>
        }
      >
        <div className="p-4">
          <Panel tone="warn">
            <p className="px-3 py-2.5 text-[12px] leading-relaxed text-foam-80">
              {name.trim()} was created, but may be the same person as an existing lead. Both records exist separately —
              review them and merge if they match.
            </p>
          </Panel>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="New lead"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="cta" size="md" pending={create.isPending} pendingLabel="Creating…" onClick={submit}>
            Create lead
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
          <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" autoFocus />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 …" />
            <Field label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label="Source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              options={SOURCES.map((s) => ({ value: s.value, label: s.label }))}
            />
            <Field label="Campaign" value={campaign} onChange={(e) => setCampaign(e.target.value)} placeholder="Optional" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label="Branch"
              value={branchId}
              onChange={(e) => {
                setBranchId(e.target.value);
                setOwnerId('');
              }}
              options={[
                { value: '', label: 'Choose a branch' },
                ...branches.map((b) => ({ value: b.id, label: b.name })),
              ]}
            />
            <SelectField
              label="Owner"
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
              disabled={!branchId || owners.isLoading}
              options={[
                { value: '', label: 'Unassigned (defaults to you)' },
                ...(owners.data?.items ?? []).map((o) => ({ value: o.id, label: o.name })),
              ]}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Expected value (₹)"
              type="number"
              min={0}
              value={expectedValue}
              onChange={(e) => setExpectedValue(e.target.value)}
              placeholder="0"
            />
            <Field
              label="Next action"
              value={nextActionLabel}
              onChange={(e) => setNextActionLabel(e.target.value)}
              placeholder="e.g. Call tomorrow"
            />
          </div>

          <Field
            label={t('crm.create.referralCode')}
            hint={t('crm.create.referralHint')}
            value={referralCode}
            onChange={(e) => setReferralCode(e.target.value)}
            placeholder="ASHA-4821"
          />

          <Field label="Tags" value={tags} onChange={(e) => setTags(e.target.value)} hint="Comma-separated" placeholder="corporate, referred" />

          {fieldError ? (
            <Panel tone="bad">
              <p className="px-3 py-2.5 text-[12px] leading-relaxed">{fieldError}</p>
            </Panel>
          ) : null}
          {apiErrorMessage ? (
            <Panel tone="bad">
              <p className="px-3 py-2.5 text-[12px] leading-relaxed">{apiErrorMessage}</p>
            </Panel>
          ) : null}
      </div>
    </Modal>
  );
}
