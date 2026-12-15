import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDateTime, formatMoney } from '@shark/domain/format';
import { ApiError, OfflineError, api, idempotencyKey } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useAdmin, useBranchTimeZone, usePermission } from '../../lib/store';
import { useOnline } from '../../lib/realtime';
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
  SelectField,
  Skeleton,
  Toolbar,
  type Tone,
} from '../../ui/console';
import { Drawer, Modal } from '../../ui/overlay';
import type { ChannelAvailability } from '../../ui/channels';

/* ============================================================================
   Marketing → Campaigns (S06).

   A campaign is a broadcast with a code and a template, to members (a segment)
   or to leads (by stage, source, campaign code, branch). The code is what ties
   enquiries back to it in Reports → Sales. The send path is the broadcasts'
   one: the preview runs every check the send runs, so the number shown is the
   number that goes. Leads are reached only with their marketing consent on
   that channel.

   Every number here is the gym's or the platform's: the approval threshold,
   the SMS allowance and the DLT rule are read from the server, never set here
   (the DLT rule is a switch the owner turns on).
   ========================================================================= */

type Channel = ChannelAvailability['channel'];
type State = 'draft' | 'scheduled' | 'sent' | 'cancelled';

export interface CampaignPreview {
  channel: Channel;
  label: string;
  audienceSize: number;
  recipients: number;
  heldForQuietHours: number;
  excluded: Record<string, number>;
  excludedTotal: number;
  ratePerMessageMinor: number;
  estimatedCostMinor: number;
  approvalThreshold: number;
  approvalRequired: boolean;
  approvedFor: number | null;
  dlt: { required: boolean; ready: boolean };
  smsQuota: { limit: number | null; used: number; pending: number; remaining: number | null; enough: boolean } | null;
}

export interface CampaignRow {
  id: string;
  name: string;
  code: string;
  channel: Channel;
  purpose: 'promotional' | 'operational';
  title: string;
  templateId: string;
  template: { id: string; code: string; version: number; body: string; dltReady: boolean } | null;
  audienceKind: 'members' | 'leads';
  audience: Record<string, unknown>;
  branchIds: string[];
  state: State;
  scheduledAt: string | null;
  recipientCount: number;
  excludedCount: number;
  estimatedCostMinor: number;
  approvalRequired: boolean;
  approved: boolean;
  lastDryRunAt: string | null;
  sentAt: string | null;
  createdRelative: string;
}

export interface CampaignTemplate {
  id: string;
  code: string;
  channel: Channel;
  version: number;
  body: string;
  dltReady: boolean;
}

export interface CampaignList {
  items: CampaignRow[];
  templates: CampaignTemplate[];
  approvalThreshold: number;
  channels: ChannelAvailability[];
  settings: { requireDltForSms: boolean };
}

interface CampaignDetail {
  campaign: CampaignRow;
  preview: CampaignPreview | null;
  report: {
    counts: Record<string, number>;
    reasons: Array<{ reason: string; count: number }>;
    attribution: { leads: number; won: number };
  } | null;
}

interface Settings {
  settings: { requireDltForSms: boolean };
  smsQuota: { limit: number | null; used: number; pending: number };
}

export const CAMPAIGNS_KEY = ['campaigns'] as const;

const STATE_TONE: Record<State, Tone> = { draft: 'neutral', scheduled: 'accent', sent: 'good', cancelled: 'neutral' };
const MEMBER_STATUSES = ['active', 'trial', 'frozen', 'grace', 'expired', 'former'] as const;
const LEAD_STAGES = ['new', 'contacted', 'qualified', 'trial_booked', 'trial_completed', 'nurture', 'lost', 'reopened'] as const;
const LEAD_CHANNELS: Channel[] = ['email', 'sms', 'whatsapp'];
// Exclusion codes from the API (snake_case) to catalogue keys (camelCase).
const REASONS = {
  no_consent: 'campaigns.reason.noConsent',
  opted_out: 'campaigns.reason.optedOut',
  no_destination: 'campaigns.reason.noDestination',
  channel_unavailable: 'campaigns.reason.channelUnavailable',
  inactive: 'campaigns.reason.inactive',
  missing_variable: 'campaigns.reason.missingVariable',
  minor: 'campaigns.reason.minor',
  converted: 'campaigns.reason.converted',
  duplicate: 'campaigns.reason.duplicate',
} as const;
const RESULT_KEYS = ['sent', 'logged', 'queued', 'deferred', 'suppressed', 'failed'] as const;

function reasonText(t: T, code: string): string {
  return Object.hasOwn(REASONS, code) ? t(REASONS[code as keyof typeof REASONS]) : t('campaigns.reason.other');
}

/** The words for a refused campaign action, in the console's language where the code is known. */
export function campaignErrorText(t: T, error: unknown, fallback: string): string {
  if (error instanceof OfflineError) return t('campaigns.offline');
  if (error instanceof ApiError) {
    const code = error.details?.code;
    if (code === 'DLT_TEMPLATE_REQUIRED') return t('campaigns.refusal.dlt');
    if (code === 'SMS_QUOTA_EXCEEDED') {
      return t('campaigns.refusal.quota', { needed: Number(error.details?.needed ?? 0), remaining: Number(error.details?.remaining ?? 0) });
    }
    if (code === 'CAMPAIGN_APPROVAL_REQUIRED') return t('campaigns.refusal.approval');
    return error.message;
  }
  return fallback;
}

const csv = (value: string): string[] =>
  value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);

export default function Campaigns() {
  const t = useT();
  const canSend = usePermission('broadcast.send');
  const online = useOnline();
  const [editing, setEditing] = useState<CampaignRow | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: CAMPAIGNS_KEY,
    queryFn: () => api<CampaignList>('/admin/campaigns'),
    enabled: canSend,
  });

  if (!canSend) return <PermissionState what={t('campaigns.noPermission')} />;
  if (isNotLicensed(list.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'messaging') })}</p>
      </div>
    );
  }

  return (
    <section aria-label={t('campaigns.title')} className="flex flex-col">
      <Toolbar>
        <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-foam-65">{t('campaigns.intro')}</p>
        <Button variant="cta" disabled={!online || !list.data} onClick={() => setEditing('new')}>
          {t('campaigns.new')}
        </Button>
      </Toolbar>
      {!online ? (
        <Panel tone="warn" className="p-3">
          <p className="text-[13px] text-foam-80">{t('campaigns.offline')}</p>
        </Panel>
      ) : null}
      <MessagingSettings />
      <div className="p-4">
        {list.isPending ? (
          <div aria-busy="true" aria-label={t('campaigns.loading')}>
            <Skeleton className="h-40" />
          </div>
        ) : list.isError ? (
          <ErrorState
            title={t('campaigns.error')}
            body={list.error instanceof ApiError ? list.error.message : t('campaigns.errorBody')}
            onRetry={() => void list.refetch()}
            error={list.error}
          />
        ) : list.data.items.length === 0 ? (
          <EmptyState
            title={t('campaigns.empty.title')}
            body={t('campaigns.empty.body')}
            action={
              <Button variant="outline" disabled={!online} onClick={() => setEditing('new')}>
                {t('campaigns.new')}
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.data.items.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(c.id)}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 border border-line bg-panel px-3.5 py-3 text-left hover:border-sonar"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px]">{c.name}</span>
                    <span className="block text-[12px] text-foam-65">
                      {c.code} · {c.channel.replace('_', '-')} · {t('campaigns.row.audience', { kind: c.audienceKind })} · {c.createdRelative}
                    </span>
                  </span>
                  <span className="text-[12px] text-foam-80">{t('campaigns.row.people', { count: c.recipientCount })}</span>
                  <Chip tone={STATE_TONE[c.state]}>{t(`campaigns.state.${c.state}`)}</Chip>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {editing && list.data ? (
        <Editor
          list={list.data}
          campaign={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(id) => {
            setEditing(null);
            setOpenId(id);
          }}
        />
      ) : null}
      {openId && list.data ? (
        <CampaignDrawer
          campaignId={openId}
          online={online}
          onClose={() => setOpenId(null)}
          onEdit={(row) => {
            setOpenId(null);
            setEditing(row);
          }}
        />
      ) : null}
    </section>
  );
}

/** The month's SMS allowance and the gym's DLT rule. */
function MessagingSettings() {
  const t = useT();
  const canManage = usePermission('settings.manage');
  const client = useQueryClient();
  const settings = useQuery({ queryKey: [...CAMPAIGNS_KEY, 'settings'], queryFn: () => api<Settings>('/admin/campaigns/settings') });
  const save = useMutation({
    mutationFn: (requireDltForSms: boolean) => api<Settings>('/admin/campaigns/settings', { method: 'PUT', body: { requireDltForSms } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: CAMPAIGNS_KEY }),
  });
  if (!settings.data) return null;
  const { smsQuota, settings: current } = settings.data;
  return (
    <div className="flex flex-col gap-2 border-b border-line px-4 py-3">
      <p className="text-[12px] text-foam-65">
        {smsQuota.limit === null
          ? t('campaigns.quota.none')
          : t('campaigns.quota.limit', { used: smsQuota.used, pending: smsQuota.pending, limit: smsQuota.limit })}
      </p>
      {canManage ? (
        <Checkbox
          label={t('campaigns.dltRule.label')}
          hint={t('campaigns.dltRule.hint')}
          checked={current.requireDltForSms}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
      ) : (
        <p className="text-[12px] text-foam-65">{current.requireDltForSms ? t('campaigns.dltRule.on') : t('campaigns.dltRule.off')}</p>
      )}
      {save.isError ? (
        <p role="alert" className="text-[12px] text-chum">
          {save.error instanceof ApiError ? save.error.message : t('campaigns.dltRule.failed')}
        </p>
      ) : null}
    </div>
  );
}

function PreviewPanel({ preview }: { preview: CampaignPreview }) {
  const t = useT();
  const excluded = Object.entries(preview.excluded).filter(([, n]) => n > 0);
  return (
    <section aria-label={t('campaigns.preview.title')} className="flex flex-col gap-2 border border-line p-3">
      <Label>{t('campaigns.preview.title')}</Label>
      <p className="text-[14px]">{t('campaigns.preview.reach', { recipients: preview.recipients, size: preview.audienceSize, channel: preview.label })}</p>
      {preview.heldForQuietHours > 0 ? (
        <p className="text-[12px] text-foam-65">{t('campaigns.preview.quiet', { count: preview.heldForQuietHours })}</p>
      ) : null}
      {excluded.length ? (
        <ul className="text-[12px] text-foam-65">
          {excluded.map(([code, n]) => (
            <li key={code}>{t('campaigns.preview.excluded', { count: n, reason: reasonText(t, code) })}</li>
          ))}
        </ul>
      ) : null}
      <p className="text-[12px] text-foam-80">
        {t('campaigns.preview.cost', { cost: formatMoney(preview.estimatedCostMinor), rate: formatMoney(preview.ratePerMessageMinor) })}
      </p>
      {preview.dlt.required && !preview.dlt.ready ? <p className="text-[12px] text-chum">{t('campaigns.preview.dltMissing')}</p> : null}
      {preview.smsQuota && !preview.smsQuota.enough ? (
        <p className="text-[12px] text-chum">{t('campaigns.preview.quotaShort', { remaining: preview.smsQuota.remaining ?? 0, needed: preview.recipients })}</p>
      ) : null}
      {preview.approvalRequired ? <p className="text-[12px] text-flare">{t('campaigns.preview.approval', { threshold: preview.approvalThreshold })}</p> : null}
    </section>
  );
}

function Editor({ list, campaign, onClose, onSaved }: { list: CampaignList; campaign: CampaignRow | null; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useT();
  const client = useQueryClient();
  const branches = useAdmin((s) => s.branches);
  const audience = (campaign?.audience ?? {}) as {
    segment?: { statuses?: string[]; branchIds?: string[] };
    stages?: string[];
    sources?: string[];
    campaigns?: string[];
    branchIds?: string[];
  };
  const [name, setName] = useState(campaign?.name ?? '');
  const [code, setCode] = useState(campaign?.code ?? '');
  const [kind, setKind] = useState<'members' | 'leads'>(campaign?.audienceKind ?? 'leads');
  const [channel, setChannel] = useState<Channel>(campaign?.channel ?? 'sms');
  const [purpose, setPurpose] = useState<'promotional' | 'operational'>(campaign?.purpose ?? 'promotional');
  const [templateId, setTemplateId] = useState(campaign?.templateId ?? '');
  const [title, setTitle] = useState(campaign?.title ?? '');
  const [statuses, setStatuses] = useState<string[]>(audience.segment?.statuses ?? ['active']);
  const [stages, setStages] = useState<string[]>(audience.stages ?? ['new', 'contacted']);
  const [sources, setSources] = useState((audience.sources ?? []).join(', '));
  const [codes, setCodes] = useState((audience.campaigns ?? []).join(', '));
  const [branch, setBranch] = useState((kind === 'members' ? audience.segment?.branchIds?.[0] : audience.branchIds?.[0]) ?? '');
  const [key] = useState(() => idempotencyKey('campaign'));

  const channels = list.channels.filter((c) => (kind === 'leads' ? LEAD_CHANNELS.includes(c.channel) : true));
  const templates = list.templates.filter((tpl) => tpl.channel === channel);
  const chosenTemplate = templates.find((tpl) => tpl.id === templateId) ? templateId : (templates[0]?.id ?? '');
  const effectivePurpose = kind === 'leads' ? 'promotional' : purpose;
  const input = {
    name: name.trim(),
    code: code.trim().toLowerCase(),
    channel,
    purpose: effectivePurpose,
    templateId: chosenTemplate,
    title: title.trim(),
    audience:
      kind === 'members'
        ? { kind, segment: { ...(statuses.length ? { statuses } : {}), ...(branch ? { branchIds: [branch] } : {}) } }
        : {
            kind,
            ...(stages.length ? { stages } : {}),
            ...(csv(sources).length ? { sources: csv(sources) } : {}),
            ...(csv(codes).length ? { campaigns: csv(codes) } : {}),
            ...(branch ? { branchIds: [branch] } : {}),
          },
  };
  const complete = input.name.length >= 3 && input.title.length >= 3 && input.code.length >= 2 && Boolean(input.templateId);

  const preview = useMutation({ mutationFn: () => api<CampaignPreview>('/admin/campaigns/preview', { method: 'POST', body: input }) });
  const save = useMutation({
    mutationFn: () =>
      campaign
        ? api<CampaignDetail>(`/admin/campaigns/${campaign.id}`, { method: 'PATCH', body: input })
        : api<CampaignDetail>('/admin/campaigns', { method: 'POST', body: input, idempotencyKey: key }),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
      onSaved(result.campaign.id);
    },
  });

  const toggle = (list: string[], value: string, on: boolean) => (on ? [...list, value] : list.filter((v) => v !== value));

  return (
    <Modal open title={campaign ? t('campaigns.editor.editTitle') : t('campaigns.editor.newTitle')} onClose={onClose} width="w-[min(760px,100%)]">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (complete) save.mutate();
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('campaigns.editor.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          <Field label={t('campaigns.editor.code')} hint={t('campaigns.editor.codeHint')} value={code} maxLength={60} onChange={(e) => setCode(e.target.value.toLowerCase())} />
        </div>
        <fieldset className="flex flex-wrap gap-4 border border-line p-3">
          <legend className="px-1 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{t('campaigns.editor.who')}</legend>
          {(['leads', 'members'] as const).map((k) => (
            <label key={k} className="flex items-center gap-2 text-[13px]">
              <input
                type="radio"
                name="campaign-audience"
                value={k}
                checked={kind === k}
                onChange={() => {
                  setKind(k);
                  if (k === 'leads' && !LEAD_CHANNELS.includes(channel)) setChannel('sms');
                }}
              />
              {t(`campaigns.editor.kind.${k}`)}
            </label>
          ))}
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <SelectField
            label={t('campaigns.editor.channel')}
            hint={kind === 'leads' ? t('campaigns.editor.leadChannels') : undefined}
            value={channel}
            onChange={(e) => setChannel(e.target.value as Channel)}
            options={channels.map((c) => ({ value: c.channel, label: c.label }))}
          />
          {kind === 'members' ? (
            <SelectField
              label={t('campaigns.editor.purpose')}
              hint={t('campaigns.editor.purposeHint')}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value as 'promotional' | 'operational')}
              options={[
                { value: 'promotional', label: t('campaigns.editor.purpose.promotional') },
                { value: 'operational', label: t('campaigns.editor.purpose.operational') },
              ]}
            />
          ) : null}
        </div>
        {templates.length ? (
          <SelectField
            label={t('campaigns.editor.template')}
            hint={t('campaigns.editor.templateHint', { token: '{{firstName}}' })}
            value={chosenTemplate}
            onChange={(e) => setTemplateId(e.target.value)}
            options={templates.map((tpl) => ({
              value: tpl.id,
              label: tpl.dltReady
                ? t('campaigns.editor.templateOptionDlt', { code: tpl.code, version: tpl.version })
                : t('campaigns.editor.templateOption', { code: tpl.code, version: tpl.version }),
            }))}
          />
        ) : (
          <p role="status" className="text-[12px] text-flare">
            {t('campaigns.editor.noTemplate')}
          </p>
        )}
        <Field label={t('campaigns.editor.title')} value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        <fieldset className="flex flex-col gap-2 border border-line p-3">
          {kind === 'members' ? (
            <>
              <Label>{t('campaigns.editor.statuses')}</Label>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {MEMBER_STATUSES.map((s) => (
                  <Checkbox key={s} label={s} checked={statuses.includes(s)} onChange={(e) => setStatuses((prev) => toggle(prev, s, e.target.checked))} />
                ))}
              </div>
            </>
          ) : (
            <>
              <Label>{t('campaigns.editor.stages')}</Label>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {LEAD_STAGES.map((s) => (
                  <Checkbox key={s} label={s.replace('_', ' ')} checked={stages.includes(s)} onChange={(e) => setStages((prev) => toggle(prev, s, e.target.checked))} />
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t('campaigns.editor.sources')} value={sources} onChange={(e) => setSources(e.target.value)} />
                <Field label={t('campaigns.editor.campaigns')} value={codes} onChange={(e) => setCodes(e.target.value)} />
              </div>
            </>
          )}
          {branches.length > 1 ? (
            <SelectField
              label={t('campaigns.editor.branch')}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              options={[{ value: '', label: t('campaigns.editor.allBranches') }, ...branches.map((b) => ({ value: b.id, label: b.name }))]}
            />
          ) : null}
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!complete} pending={preview.isPending} pendingLabel={t('campaigns.editor.checking')} onClick={() => preview.mutate()}>
            {t('campaigns.editor.check')}
          </Button>
          {preview.isError ? (
            <span role="alert" className="text-[12px] text-chum">
              {campaignErrorText(t, preview.error, t('campaigns.editor.checkFailed'))}
            </span>
          ) : null}
        </div>
        {preview.data ? <PreviewPanel preview={preview.data} /> : null}
        {save.isError ? (
          <p role="alert" className="text-[12px] text-chum">
            {campaignErrorText(t, save.error, t('campaigns.editor.failed'))}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('campaigns.editor.cancel')}
          </Button>
          <Button type="submit" variant="cta" disabled={!complete} pending={save.isPending} pendingLabel={t('campaigns.editor.saving')}>
            {t('campaigns.editor.save')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CampaignDrawer({ campaignId, online, onClose, onEdit }: { campaignId: string; online: boolean; onClose: () => void; onEdit: (row: CampaignRow) => void }) {
  const t = useT();
  const canApprove = usePermission('broadcast.approve');
  const timeZone = useBranchTimeZone();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<'now' | 'later' | null>(null);
  const [when, setWhen] = useState('');
  const [sendKey] = useState(() => idempotencyKey('campaign-send', campaignId));
  const detail = useQuery({ queryKey: [...CAMPAIGNS_KEY, 'detail', campaignId], queryFn: () => api<CampaignDetail>(`/admin/campaigns/${campaignId}`) });
  const refresh = (): void => void client.invalidateQueries({ queryKey: CAMPAIGNS_KEY });
  const dryRun = useMutation({
    mutationFn: () => api<{ preview: CampaignPreview }>(`/admin/campaigns/${campaignId}/dry-run`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const approve = useMutation({ mutationFn: () => api(`/admin/campaigns/${campaignId}/approve`, { method: 'POST', body: {} }), onSuccess: refresh });
  const scheduledAt = confirm === 'later' && when ? new Date(when).toISOString() : null;
  const send = useMutation({
    mutationFn: () =>
      api(`/admin/campaigns/${campaignId}/send`, {
        method: 'POST',
        body: scheduledAt ? { scheduledAt } : {},
        idempotencyKey: `${sendKey}${scheduledAt ? `-${scheduledAt}` : ''}`,
      }),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
    onError: () => {
      setConfirm(null);
      refresh();
    },
  });
  const cancel = useMutation({ mutationFn: () => api(`/admin/campaigns/${campaignId}/cancel`, { method: 'POST', body: {} }), onSuccess: refresh });

  const c = detail.data?.campaign;
  const preview = detail.data?.preview ?? null;
  return (
    <Drawer open title={c?.name ?? t('campaigns.drawer.title')} onClose={onClose} width="w-[min(640px,100vw)]">
      {detail.isPending ? (
        <div aria-busy="true" aria-label={t('campaigns.drawer.loading')}>
          <Skeleton className="h-48" />
        </div>
      ) : detail.isError || !c ? (
        <ErrorState
          title={t('campaigns.drawer.error')}
          body={detail.error instanceof ApiError ? detail.error.message : t('campaigns.errorBody')}
          onRetry={() => void detail.refetch()}
          error={detail.error}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={STATE_TONE[c.state]}>{t(`campaigns.state.${c.state}`)}</Chip>
            <span className="text-[12px] text-foam-65">
              {t('campaigns.drawer.meta', { channel: c.channel.replace('_', '-'), audience: t('campaigns.row.audience', { kind: c.audienceKind }), code: c.code })}
            </span>
          </div>
          {c.scheduledAt && c.state === 'scheduled' ? (
            <p className="text-[12px] text-foam-80">{t('campaigns.drawer.scheduledFor', { time: formatDateTime(c.scheduledAt, timeZone) })}</p>
          ) : null}
          <Panel className="p-3">
            <p className="text-[13px] font-semibold">{c.title}</p>
            {c.template ? <p className="mt-1 whitespace-pre-wrap text-[13px] text-foam-80">{c.template.body}</p> : null}
          </Panel>

          {preview ? <PreviewPanel preview={preview} /> : null}
          {dryRun.data ? (
            <p role="status" className="text-[12px] text-foam-65">
              {t('campaigns.drawer.dryRunDone', { count: dryRun.data.preview.recipients })}
            </p>
          ) : null}

          {detail.data.report ? (
            <section aria-label={t('campaigns.results.title')} className="border border-line p-3">
              <Label>{t('campaigns.results.title')}</Label>
              <dl className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
                {RESULT_KEYS.map((k) => (
                  <div key={k}>
                    <dt className="text-foam-50">{t(`campaigns.results.${k}`)}</dt>
                    <dd className="text-[14px]">{detail.data.report!.counts[k] ?? 0}</dd>
                  </div>
                ))}
              </dl>
              {detail.data.report.reasons.length ? (
                <ul className="mt-2 text-[12px] text-foam-65">
                  {detail.data.report.reasons.map((r) => (
                    <li key={r.reason}>{t('campaigns.results.reason', { count: r.count, reason: r.reason })}</li>
                  ))}
                </ul>
              ) : null}
              <p className="mt-2 text-[12px] text-foam-80">
                {t('campaigns.results.attribution', { leads: detail.data.report.attribution.leads, won: detail.data.report.attribution.won })}
              </p>
            </section>
          ) : null}

          {c.state === 'draft' ? (
            <div className="flex flex-col gap-2">
              {c.approvalRequired && !c.approved && !canApprove ? <p className="text-[12px] text-flare">{t('campaigns.drawer.approveWait')}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button variant="ghost" disabled={!online} onClick={() => onEdit(c)}>
                  {t('campaigns.drawer.edit')}
                </Button>
                <Button variant="outline" disabled={!online} pending={dryRun.isPending} pendingLabel={t('campaigns.drawer.dryRunning')} onClick={() => dryRun.mutate()}>
                  {t('campaigns.drawer.dryRun')}
                </Button>
                {canApprove && (preview?.approvalRequired ?? c.approvalRequired) && !c.approved ? (
                  <Button variant="outline" disabled={!online} pending={approve.isPending} onClick={() => approve.mutate()}>
                    {t('campaigns.drawer.approve')}
                  </Button>
                ) : null}
                <Button variant="cta" disabled={!online || !preview} onClick={() => setConfirm('now')}>
                  {t('campaigns.drawer.send')}
                </Button>
                <Button variant="outline" disabled={!online || !preview} onClick={() => setConfirm('later')}>
                  {t('campaigns.drawer.schedule')}
                </Button>
              </div>
            </div>
          ) : null}
          {c.state === 'draft' || c.state === 'scheduled' ? (
            <div>
              <Button variant="ghost" disabled={!online} pending={cancel.isPending} onClick={() => cancel.mutate()}>
                {t('campaigns.drawer.cancelCampaign')}
              </Button>
            </div>
          ) : null}
          {[approve, send, cancel, dryRun].map((m, i) =>
            m.isError ? (
              <p key={i} role="alert" className="text-[12px] text-chum">
                {campaignErrorText(t, m.error, t('campaigns.drawer.failed'))}
              </p>
            ) : null,
          )}

          {confirm && preview ? (
            <Modal open title={t('campaigns.drawer.confirmTitle')} onClose={() => setConfirm(null)}>
              <div className="flex flex-col gap-3">
                {confirm === 'later' ? (
                  <Field
                    label={t('campaigns.drawer.when')}
                    hint={t('campaigns.drawer.whenHint')}
                    type="datetime-local"
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                  />
                ) : null}
                <p className="text-[13px] leading-relaxed">
                  {confirm === 'later' && scheduledAt
                    ? t('campaigns.drawer.confirmScheduled', { count: preview.recipients, title: c.title, channel: preview.label, time: formatDateTime(scheduledAt, timeZone) })
                    : t('campaigns.drawer.confirmBody', { count: preview.recipients, title: c.title, channel: preview.label, cost: formatMoney(preview.estimatedCostMinor) })}
                </p>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setConfirm(null)}>
                    {t('campaigns.drawer.notYet')}
                  </Button>
                  <Button
                    variant="cta"
                    disabled={confirm === 'later' && !scheduledAt}
                    pending={send.isPending}
                    pendingLabel={t('campaigns.drawer.sending')}
                    onClick={() => send.mutate()}
                  >
                    {confirm === 'later' ? t('campaigns.drawer.schedule') : t('campaigns.drawer.sendNow')}
                  </Button>
                </div>
              </div>
            </Modal>
          ) : null}
        </div>
      )}
    </Drawer>
  );
}
