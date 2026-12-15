import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IncidentView, PrivacyNoticeView, PrivacySettingsView, RetentionPreviewView } from '@shark/contracts';
import { formatDate, formatDateTime } from '@shark/domain/format';
import { ApiError, api, idempotencyKey } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useBranchTimeZone, usePermission } from '../../lib/store';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Label,
  Panel,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TextAreaField,
  TH,
  THead,
  TR,
  Toolbar,
} from '../../ui/console';

/* ============================================================================
   Settings → Privacy, S11 (DPDP Act 2023 and the DPDP Rules).

   - The owner's numbers: days to answer each kind of request and days to keep
     each category of personal data. Every one starts "not set": no timer is
     shown and nothing is deleted until the owner (with their counsel) types a
     number. The screen says which are still unset; it never suggests one.
   - The gym's privacy notice as numbered versions: a draft is edited, a
     published one is frozen, publishing asks every member to accept again.
   - Retention: a dry run first, then the daily job applies what the owner set.
   - Breach incidents: the owner's own record (docs/privacy/BREACH-RUNBOOK.md).
   - On the request queue: the due date and late flag, the identity check for
     a request raised on someone's behalf, and the written answer to an access,
     grievance or nomination request.
   ========================================================================= */

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.message : fallback);

export const REQUEST_KINDS = ['access', 'export', 'correction', 'deletion', 'grievance', 'nomination'] as const;
const RETENTION_KEYS = ['former_member_profile', 'former_member_health', 'former_member_photos', 'unconverted_leads', 'privacy_packages'] as const;
type RetentionKey = (typeof RETENTION_KEYS)[number];

const RETENTION_LABEL: Record<RetentionKey, Parameters<T>[0]> = {
  former_member_profile: 'privacyAdmin.retention.cat.formerMemberProfile',
  former_member_health: 'privacyAdmin.retention.cat.formerMemberHealth',
  former_member_photos: 'privacyAdmin.retention.cat.formerMemberPhotos',
  unconverted_leads: 'privacyAdmin.retention.cat.unconvertedLeads',
  privacy_packages: 'privacyAdmin.retention.cat.privacyPackages',
};

export function kindLabel(t: T, kind: string): string {
  switch (kind) {
    case 'access':
      return t('privacyAdmin.kind.access');
    case 'export':
      return t('privacyAdmin.kind.export');
    case 'correction':
      return t('privacyAdmin.kind.correction');
    case 'deletion':
      return t('privacyAdmin.kind.deletion');
    case 'grievance':
      return t('privacyAdmin.kind.grievance');
    case 'nomination':
      return t('privacyAdmin.kind.nomination');
    default:
      return kind;
  }
}

/** One state for every read on this screen: loading, not licensed, error, or the content. */
function QueryFrame({
  query,
  loading,
  errorTitle,
  children,
}: {
  query: { isLoading: boolean; error: unknown; data: unknown; refetch: () => unknown };
  loading: string;
  errorTitle: string;
  children: () => ReactNode;
}) {
  const t = useT();
  if (isNotLicensed(query.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'core') })}</p>
      </div>
    );
  }
  if (query.isLoading) {
    return (
      <div aria-busy="true" aria-label={loading}>
        <Skeleton className="h-32" />
      </div>
    );
  }
  if (query.error || !query.data) {
    return <ErrorState title={errorTitle} body={messageOf(query.error, t('privacyAdmin.error.body'))} onRetry={() => void query.refetch()} error={query.error} />;
  }
  return <>{children()}</>;
}

function OwnerOnly({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col items-start gap-2 p-6">
      <Label>{title}</Label>
      <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{body}</p>
    </div>
  );
}

function Banner({ tone, text, onDismiss }: { tone: 'good' | 'bad'; text: string; onDismiss: () => void }) {
  const t = useT();
  return (
    <div className="flex items-start gap-3 border-b border-line px-3.5 py-2.5" role={tone === 'bad' ? 'alert' : 'status'}>
      <p className={`flex-1 text-[12px] leading-relaxed ${tone === 'bad' ? 'text-signal-bad' : ''}`}>{text}</p>
      <Button variant="ghost" onClick={onDismiss}>
        {t('privacyAdmin.dismiss')}
      </Button>
    </div>
  );
}

/* ——— On the request queue ———————————————————————————————————————— */

export interface RequestTiming {
  dueAt?: string | null;
  overdue?: boolean;
  timerSet?: boolean;
}

/** The due date, a late flag, or that the owner has set no timer for this kind. */
export function RequestTimer({ row, open }: { row: RequestTiming; open: boolean }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  if (!open) return null;
  if (row.overdue && row.dueAt) {
    return <Chip tone="bad">{t('privacyAdmin.timer.overdue', { date: formatDate(row.dueAt, timeZone) })}</Chip>;
  }
  if (row.dueAt) return <span className="text-[12px] text-foam-65">{t('privacyAdmin.timer.due', { date: formatDate(row.dueAt, timeZone) })}</span>;
  if (row.timerSet === false) return <span className="text-[11px] text-foam-45">{t('privacyAdmin.timer.notSet')}</span>;
  return null;
}

export interface S11RequestDetail {
  id: string;
  kind: string;
  state: string;
  artifactId: string | null;
  reason?: string | null;
  identityConfirmed?: boolean;
  identityMethod?: string | null;
  nomineeName?: string | null;
  nomineeContact?: string | null;
  nomineeRelationship?: string | null;
}

const IDENTITY_METHODS = ['in_person_id', 'signed_in_app', 'call_back_on_file_number', 'email_from_file_address', 'other'] as const;

function identityMethodLabel(t: T, method: string): string {
  switch (method) {
    case 'in_person_id':
      return t('privacyAdmin.identity.method.inPersonId');
    case 'signed_in_app':
      return t('privacyAdmin.identity.method.signedInApp');
    case 'call_back_on_file_number':
      return t('privacyAdmin.identity.method.callBack');
    case 'email_from_file_address':
      return t('privacyAdmin.identity.method.emailOnFile');
    default:
      return t('privacyAdmin.identity.method.other');
  }
}

/**
 * What S11 adds to an open request: the identity check (nothing is released
 * for a request raised on someone's behalf before it), the access summary,
 * and the written answer to an access, grievance or nomination request.
 */
export function RequestS11Actions({
  request,
  onDone,
  onError,
}: {
  request: S11RequestDetail;
  onDone: (message: string) => void;
  onError: (error: unknown) => void;
}) {
  const t = useT();
  const open = ['submitted', 'in_review', 'on_hold'].includes(request.state);
  const [method, setMethod] = useState<string>('in_person_id');
  const [idNote, setIdNote] = useState('');
  const [decision, setDecision] = useState<'completed' | 'refused'>('completed');
  const [answer, setAnswer] = useState('');

  const verify = useMutation({
    mutationFn: () => api(`/admin/privacy/requests/${request.id}/verify-identity`, { method: 'POST', body: { method, note: idNote.trim() } }),
    onSuccess: () => {
      setIdNote('');
      onDone(t('privacyAdmin.identity.done'));
    },
    onError,
  });
  const summary = useMutation({
    mutationFn: () =>
      api<{ artifactId: string; checksum: string }>(`/admin/privacy/requests/${request.id}/summary`, {
        method: 'POST',
        idempotencyKey: idempotencyKey('privacy-summary', request.id),
      }),
    onSuccess: () => onDone(t('privacyAdmin.summary.done')),
    onError,
  });
  const respond = useMutation({
    mutationFn: () => api(`/admin/privacy/requests/${request.id}/respond`, { method: 'POST', body: { decision, note: answer.trim() } }),
    onSuccess: () => {
      setAnswer('');
      onDone(t('privacyAdmin.respond.done'));
    },
    onError,
  });

  const answerable = ['access', 'grievance', 'nomination'].includes(request.kind);

  return (
    <div className="flex flex-col gap-3 border-t border-line px-3.5 py-3">
      {request.kind === 'grievance' && request.reason ? (
        <div>
          <Label>{t('privacyAdmin.grievance.label')}</Label>
          <p className="mt-1 whitespace-pre-line break-words text-[12px] leading-relaxed">{request.reason}</p>
        </div>
      ) : null}
      {request.kind === 'nomination' && request.nomineeName ? (
        <div>
          <Label>{t('privacyAdmin.nominee.label')}</Label>
          <p className="mt-1 break-words text-[12px] leading-relaxed">
            {t('privacyAdmin.nominee.detail', {
              name: request.nomineeName,
              relationship: request.nomineeRelationship ?? '',
              contact: request.nomineeContact ?? '',
            })}
          </p>
        </div>
      ) : null}

      {request.identityConfirmed === false && open ? (
        <form
          className="flex flex-col gap-2"
          aria-label={t('privacyAdmin.identity.title')}
          onSubmit={(event) => {
            event.preventDefault();
            if (idNote.trim().length >= 4) verify.mutate();
          }}
        >
          <Label>{t('privacyAdmin.identity.title')}</Label>
          <p className="text-[11px] leading-relaxed text-signal-warn">{t('privacyAdmin.identity.needed')}</p>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
            <SelectField
              label={t('privacyAdmin.identity.method')}
              value={method}
              onChange={(event) => setMethod(event.target.value)}
              options={IDENTITY_METHODS.map((value) => ({ value, label: identityMethodLabel(t, value) }))}
            />
            <Field label={t('privacyAdmin.identity.note')} hint={t('privacyAdmin.identity.noteHint')} value={idNote} maxLength={500} onChange={(event) => setIdNote(event.target.value)} />
          </div>
          <div>
            <Button type="submit" disabled={verify.isPending || idNote.trim().length < 4}>
              {t('privacyAdmin.identity.save')}
            </Button>
          </div>
        </form>
      ) : request.identityMethod ? (
        <p className="text-[11px] text-foam-45">{t('privacyAdmin.identity.recorded', { method: identityMethodLabel(t, request.identityMethod) })}</p>
      ) : null}

      {request.kind === 'access' && open && request.identityConfirmed !== false ? (
        <div>
          <Button variant="cta" disabled={summary.isPending} onClick={() => summary.mutate()}>
            {request.artifactId ? t('privacyAdmin.summary.rebuild') : t('privacyAdmin.summary.build')}
          </Button>
        </div>
      ) : null}

      {answerable && open ? (
        <form
          className="flex flex-col gap-2"
          aria-label={t('privacyAdmin.respond.title')}
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim().length >= 4) respond.mutate();
          }}
        >
          <Label>{t('privacyAdmin.respond.title')}</Label>
          <SelectField
            label={t('privacyAdmin.respond.decision')}
            value={decision}
            onChange={(event) => setDecision(event.target.value as 'completed' | 'refused')}
            options={[
              { value: 'completed', label: t('privacyAdmin.respond.completed') },
              { value: 'refused', label: t('privacyAdmin.respond.refused') },
            ]}
          />
          <TextAreaField label={t('privacyAdmin.respond.note')} hint={t('privacyAdmin.respond.noteHint')} value={answer} maxLength={2000} onChange={(event) => setAnswer(event.target.value)} />
          <div>
            <Button type="submit" disabled={respond.isPending || answer.trim().length < 4}>
              {t('privacyAdmin.respond.send')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/* ——— The whole S11 part of Settings → Privacy ——————————————————————————— */

export default function PrivacyCompliance({ canManage }: { canManage: boolean }) {
  // The Settings screen already says what a role without settings access cannot reach.
  if (!canManage) return null;
  return (
    <>
      <PrivacyOwnerSettings />
      <PrivacyNotices />
      <RetentionPanel />
      <IncidentsPanel />
    </>
  );
}

/* ——— Owner settings: timers and retention ——————————————————————————————— */

type DraftNumbers = Record<string, string>;

const toDraft = (values: Record<string, number | null> | undefined): DraftNumbers =>
  Object.fromEntries(Object.entries(values ?? {}).map(([key, value]) => [key, value === null ? '' : String(value)]));

const fromDraft = (draft: DraftNumbers, keys: readonly string[]): Record<string, number | null> =>
  Object.fromEntries(keys.map((key) => [key, draft[key]?.trim() ? Number(draft[key]) : null]));

export function PrivacyOwnerSettings() {
  const t = useT();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ['privacy', 'settings'], queryFn: () => api<PrivacySettingsView>('/admin/privacy/settings') });
  const [sla, setSla] = useState<DraftNumbers | null>(null);
  const [retention, setRetention] = useState<DraftNumbers | null>(null);
  const [minutes, setMinutes] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<PrivacySettingsView>('/admin/privacy/settings', { method: 'PUT', body }),
    onSuccess: (next) => {
      queryClient.setQueryData(['privacy', 'settings'], next);
      setSla(null);
      setRetention(null);
      setMinutes(null);
      setBanner({ tone: 'good', text: t('privacyAdmin.settings.saved') });
    },
    onError: (error) => setBanner({ tone: 'bad', text: messageOf(error, t('privacyAdmin.error.save')) }),
  });

  return (
    <Panel title={t('privacyAdmin.settings.title')}>
      {banner ? <Banner tone={banner.tone} text={banner.text} onDismiss={() => setBanner(null)} /> : null}
      <QueryFrame query={settings} loading={t('privacyAdmin.settings.loading')} errorTitle={t('privacyAdmin.settings.error')}>
        {() => {
          const view = settings.data!;
          const slaDraft = sla ?? toDraft(view.slaDays);
          const retentionDraft = retention ?? toDraft(view.retentionDays);
          const minutesDraft = minutes ?? (view.downloadLinkMinutes ? String(view.downloadLinkMinutes) : '');
          const dirty = sla !== null || retention !== null || minutes !== null;
          return (
            <div className="flex flex-col gap-3 px-3.5 py-3">
              <p className="text-[12px] leading-relaxed text-foam-65">{t('privacyAdmin.settings.intro')}</p>
              {(view.unset?.length ?? 0) > 0 ? (
                <p role="status" className="text-[12px] leading-relaxed text-signal-warn">
                  {t('privacyAdmin.settings.unset', { count: view.unset?.length ?? 0 })}
                </p>
              ) : null}
              <Label>{t('privacyAdmin.settings.slaTitle')}</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {REQUEST_KINDS.map((kind) => (
                  <Field
                    key={kind}
                    label={t('privacyAdmin.settings.slaFor', { kind: kindLabel(t, kind) })}
                    type="number"
                    min={1}
                    max={3650}
                    placeholder={t('privacyAdmin.settings.notSet')}
                    value={slaDraft[kind] ?? ''}
                    onChange={(event) => setSla({ ...slaDraft, [kind]: event.target.value })}
                  />
                ))}
              </div>
              <Label>{t('privacyAdmin.settings.retentionTitle')}</Label>
              <p className="text-[11px] leading-relaxed text-foam-45">{t('privacyAdmin.settings.retentionHint')}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {RETENTION_KEYS.map((key) => (
                  <Field
                    key={key}
                    label={t(RETENTION_LABEL[key])}
                    type="number"
                    min={1}
                    max={3650}
                    placeholder={t('privacyAdmin.settings.notSet')}
                    value={retentionDraft[key] ?? ''}
                    onChange={(event) => setRetention({ ...retentionDraft, [key]: event.target.value })}
                  />
                ))}
              </div>
              <Field
                label={t('privacyAdmin.settings.linkMinutes')}
                hint={t('privacyAdmin.settings.linkMinutesHint')}
                type="number"
                min={1}
                max={60}
                value={minutesDraft}
                onChange={(event) => setMinutes(event.target.value)}
              />
              <p className="text-[11px] leading-relaxed text-foam-45">{t('privacyAdmin.settings.counsel')}</p>
              <Toolbar className="border-t">
                <Button
                  variant="cta"
                  disabled={!dirty || save.isPending}
                  onClick={() => {
                    const body: Record<string, unknown> = { slaDays: fromDraft(slaDraft, REQUEST_KINDS) };
                    // Only a retention change asks for a fresh sign-in on the server.
                    if (retention !== null) body.retentionDays = fromDraft(retentionDraft, RETENTION_KEYS);
                    body.downloadLinkMinutes = minutesDraft.trim() ? Number(minutesDraft) : null;
                    save.mutate(body);
                  }}
                >
                  {t('privacyAdmin.settings.save')}
                </Button>
              </Toolbar>
            </div>
          );
        }}
      </QueryFrame>
    </Panel>
  );
}

/* ——— Privacy notices ————————————————————————————————————————————————— */

interface NoticeDraft {
  title: string;
  body: string;
  titleHi: string;
  bodyHi: string;
}

export function PrivacyNotices() {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const notices = useQuery({ queryKey: ['privacy', 'notices'], queryFn: () => api<{ notices: PrivacyNoticeView[] }>('/admin/privacy/notices') });
  const [draft, setDraft] = useState<NoticeDraft | null>(null);
  const [banner, setBanner] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: ['privacy', 'notices'] });
  const fail = (error: unknown): void => setBanner({ tone: 'bad', text: messageOf(error, t('privacyAdmin.error.save')) });

  const rows = notices.data?.notices ?? [];
  const openDraft = rows.find((row) => row.state === 'draft') ?? null;
  const published = rows.find((row) => row.state === 'published') ?? null;

  const bodyOf = (value: NoticeDraft) => ({
    title: value.title.trim(),
    body: value.body.trim(),
    titleHi: value.titleHi.trim() || null,
    bodyHi: value.bodyHi.trim() || null,
  });
  const saveDraft = useMutation({
    mutationFn: (value: NoticeDraft) =>
      openDraft
        ? api(`/admin/privacy/notices/${openDraft.id}`, { method: 'PUT', body: bodyOf(value) })
        : api('/admin/privacy/notices', { method: 'POST', body: bodyOf(value) }),
    onSuccess: () => {
      setDraft(null);
      setBanner({ tone: 'good', text: t('privacyAdmin.notice.saved') });
      refresh();
    },
    onError: fail,
  });
  const publish = useMutation({
    mutationFn: (noticeId: string) => api(`/admin/privacy/notices/${noticeId}/publish`, { method: 'POST' }),
    onSuccess: () => {
      setBanner({ tone: 'good', text: t('privacyAdmin.notice.publishedDone') });
      refresh();
    },
    onError: fail,
  });

  const startEditing = (): void => {
    const from = openDraft ?? published;
    setDraft({ title: from?.title ?? '', body: from?.body ?? '', titleHi: from?.titleHi ?? '', bodyHi: from?.bodyHi ?? '' });
  };

  const stateLabel = (state: PrivacyNoticeView['state']): string =>
    state === 'draft' ? t('privacyAdmin.notice.state.draft') : state === 'published' ? t('privacyAdmin.notice.state.published') : t('privacyAdmin.notice.state.retired');

  return (
    <Panel title={t('privacyAdmin.notice.title')}>
      {banner ? <Banner tone={banner.tone} text={banner.text} onDismiss={() => setBanner(null)} /> : null}
      <QueryFrame query={notices} loading={t('privacyAdmin.notice.loading')} errorTitle={t('privacyAdmin.notice.error')}>
        {() => (
          <div className="flex flex-col">
            <p className="border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">{t('privacyAdmin.notice.intro')}</p>
            {rows.length === 0 ? (
              <EmptyState title={t('privacyAdmin.notice.empty.title')} body={t('privacyAdmin.notice.empty.body')} />
            ) : (
              <TableScroll>
                <Table label={t('privacyAdmin.notice.table')}>
                  <THead>
                    <TH>{t('privacyAdmin.notice.col.version')}</TH>
                    <TH>{t('privacyAdmin.notice.col.title')}</TH>
                    <TH>{t('privacyAdmin.notice.col.state')}</TH>
                    <TH>{t('privacyAdmin.notice.col.accepted')}</TH>
                  </THead>
                  <tbody>
                    {rows.map((row) => (
                      <TR key={row.id}>
                        <TD>{row.version}</TD>
                        <TD>{row.title}</TD>
                        <TD>
                          <Chip tone={row.state === 'published' ? 'good' : row.state === 'draft' ? 'accent' : 'neutral'}>{stateLabel(row.state)}</Chip>
                          {row.publishedAt ? <span className="ml-2 text-[11px] text-foam-45">{formatDate(row.publishedAt, timeZone)}</span> : null}
                        </TD>
                        <TD>{row.acceptedCount ?? 0}</TD>
                      </TR>
                    ))}
                  </tbody>
                </Table>
              </TableScroll>
            )}
            {draft ? (
              <form
                className="flex flex-col gap-2 border-t border-line px-3.5 py-3"
                aria-label={t('privacyAdmin.notice.editTitle')}
                onSubmit={(event) => {
                  event.preventDefault();
                  saveDraft.mutate(draft);
                }}
              >
                <Field label={t('privacyAdmin.notice.field.title')} value={draft.title} maxLength={160} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
                <TextAreaField label={t('privacyAdmin.notice.field.body')} rows={8} value={draft.body} maxLength={20000} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
                <Field label={t('privacyAdmin.notice.field.titleHi')} hint={t('privacyAdmin.notice.field.hiHint')} value={draft.titleHi} maxLength={160} onChange={(event) => setDraft({ ...draft, titleHi: event.target.value })} />
                <TextAreaField label={t('privacyAdmin.notice.field.bodyHi')} rows={6} value={draft.bodyHi} maxLength={20000} onChange={(event) => setDraft({ ...draft, bodyHi: event.target.value })} />
                <Toolbar>
                  <Button type="submit" variant="cta" disabled={saveDraft.isPending || draft.title.trim().length < 3 || draft.body.trim().length < 20}>
                    {t('privacyAdmin.notice.saveDraft')}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                    {t('privacyAdmin.cancel')}
                  </Button>
                </Toolbar>
              </form>
            ) : (
              <Toolbar className="border-t">
                <Button onClick={startEditing}>{openDraft ? t('privacyAdmin.notice.editDraft') : t('privacyAdmin.notice.newVersion')}</Button>
                {openDraft ? (
                  <Button variant="cta" disabled={publish.isPending} onClick={() => publish.mutate(openDraft.id)}>
                    {t('privacyAdmin.notice.publish', { version: openDraft.version })}
                  </Button>
                ) : null}
              </Toolbar>
            )}
            {openDraft && !draft ? <p className="px-3.5 pb-3 text-[11px] leading-relaxed text-foam-45">{t('privacyAdmin.notice.publishWarning')}</p> : null}
          </div>
        )}
      </QueryFrame>
    </Panel>
  );
}

/* ——— Retention: dry run and history ——————————————————————————————————— */

export function RetentionPanel() {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const runs = useQuery({ queryKey: ['privacy', 'retention'], queryFn: () => api<{ runs: RetentionPreviewView[] }>('/admin/privacy/retention/runs') });
  const [error, setError] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: () => api<RetentionPreviewView>('/admin/privacy/retention/preview', { method: 'POST' }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['privacy', 'retention'] });
    },
    onError: (err) => setError(messageOf(err, t('privacyAdmin.error.save'))),
  });

  return (
    <Panel
      title={t('privacyAdmin.retention.title')}
      action={
        <Button disabled={preview.isPending} onClick={() => preview.mutate()}>
          {t('privacyAdmin.retention.preview')}
        </Button>
      }
    >
      {error ? <Banner tone="bad" text={error} onDismiss={() => setError(null)} /> : null}
      <QueryFrame query={runs} loading={t('privacyAdmin.retention.loading')} errorTitle={t('privacyAdmin.retention.error')}>
        {() => {
          const list = runs.data?.runs ?? [];
          const latest = list[0];
          return (
            <div className="flex flex-col">
              <p className="border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">{t('privacyAdmin.retention.intro')}</p>
              {!latest ? (
                <EmptyState title={t('privacyAdmin.retention.empty.title')} body={t('privacyAdmin.retention.empty.body')} />
              ) : (
                <>
                  <p className="px-3.5 py-2 text-[12px]">
                    {latest.mode === 'dry_run'
                      ? t('privacyAdmin.retention.latestDry', { at: formatDateTime(latest.at, timeZone) })
                      : t('privacyAdmin.retention.latestApplied', { at: formatDateTime(latest.at, timeZone) })}
                  </p>
                  <TableScroll>
                    <Table label={t('privacyAdmin.retention.table')}>
                      <THead>
                        <TH>{t('privacyAdmin.retention.col.category')}</TH>
                        <TH>{t('privacyAdmin.retention.col.period')}</TH>
                        <TH>{t('privacyAdmin.retention.col.eligible')}</TH>
                        <TH>{t('privacyAdmin.retention.col.held')}</TH>
                        <TH>{t('privacyAdmin.retention.col.applied')}</TH>
                      </THead>
                      <tbody>
                        {latest.categories.map((row) => (
                          <TR key={row.category}>
                            <TD>{t(RETENTION_LABEL[row.category])}</TD>
                            <TD>{row.notSet ? <Chip tone="neutral">{t('privacyAdmin.settings.notSet')}</Chip> : t('privacyAdmin.retention.days', { days: row.days ?? 0 })}</TD>
                            <TD>{row.eligible}</TD>
                            <TD>{row.skippedForLegalHold + row.skippedForOpenRequest}</TD>
                            <TD>{row.applied}</TD>
                          </TR>
                        ))}
                      </tbody>
                    </Table>
                  </TableScroll>
                </>
              )}
            </div>
          );
        }}
      </QueryFrame>
    </Panel>
  );
}

/* ——— Breach incidents (owner only) ——————————————————————————————————— */

const NEXT_STATES: Record<IncidentView['state'], IncidentView['state'][]> = {
  open: ['contained', 'notified', 'closed'],
  contained: ['notified', 'closed'],
  notified: ['closed'],
  closed: [],
};

function incidentStateLabel(t: T, state: IncidentView['state']): string {
  switch (state) {
    case 'open':
      return t('privacyAdmin.incident.state.open');
    case 'contained':
      return t('privacyAdmin.incident.state.contained');
    case 'notified':
      return t('privacyAdmin.incident.state.notified');
    default:
      return t('privacyAdmin.incident.state.closed');
  }
}

export function IncidentsPanel() {
  const t = useT();
  const canManage = usePermission('privacy.incident.manage');
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const incidents = useQuery({
    queryKey: ['privacy', 'incidents'],
    queryFn: () => api<{ incidents: IncidentView[] }>('/admin/privacy/incidents'),
    enabled: canManage,
  });
  const [form, setForm] = useState<{ title: string; description: string; detectedAt: string; categories: string; affected: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [nextState, setNextState] = useState<string>('');
  const [note, setNote] = useState('');
  const [banner, setBanner] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: ['privacy', 'incidents'] });
  const fail = (error: unknown): void => setBanner({ tone: 'bad', text: messageOf(error, t('privacyAdmin.error.save')) });

  const record = useMutation({
    mutationFn: (value: NonNullable<typeof form>) =>
      api('/admin/privacy/incidents', {
        method: 'POST',
        body: {
          title: value.title.trim(),
          description: value.description.trim(),
          detectedAt: new Date(value.detectedAt).toISOString(),
          dataCategories: value.categories.split(',').map((part) => part.trim()).filter((part) => part.length >= 2),
          affectedCount: value.affected.trim() ? Number(value.affected) : null,
        },
      }),
    onSuccess: () => {
      setForm(null);
      setBanner({ tone: 'good', text: t('privacyAdmin.incident.recorded') });
      refresh();
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (incidentId: string) =>
      api(`/admin/privacy/incidents/${incidentId}`, { method: 'PATCH', body: { ...(nextState ? { state: nextState } : {}), note: note.trim() } }),
    onSuccess: () => {
      setNote('');
      setNextState('');
      setBanner({ tone: 'good', text: t('privacyAdmin.incident.updated') });
      refresh();
    },
    onError: fail,
  });

  if (!canManage) {
    return (
      <Panel title={t('privacyAdmin.incident.title')}>
        <OwnerOnly title={t('privacyAdmin.noPermission.title')} body={t('privacyAdmin.incident.noPermission')} />
      </Panel>
    );
  }

  const formValid = form !== null && form.title.trim().length >= 4 && form.description.trim().length >= 10 && form.detectedAt !== '';

  return (
    <Panel
      title={t('privacyAdmin.incident.title')}
      action={
        form ? null : (
          <Button onClick={() => setForm({ title: '', description: '', detectedAt: '', categories: '', affected: '' })}>{t('privacyAdmin.incident.new')}</Button>
        )
      }
    >
      {banner ? <Banner tone={banner.tone} text={banner.text} onDismiss={() => setBanner(null)} /> : null}
      <p className="border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">{t('privacyAdmin.incident.intro')}</p>
      {form ? (
        <form
          className="flex flex-col gap-2 border-b border-line px-3.5 py-3"
          aria-label={t('privacyAdmin.incident.new')}
          onSubmit={(event) => {
            event.preventDefault();
            if (formValid) record.mutate(form);
          }}
        >
          <Field label={t('privacyAdmin.incident.field.title')} value={form.title} maxLength={160} onChange={(event) => setForm({ ...form, title: event.target.value })} />
          <TextAreaField label={t('privacyAdmin.incident.field.description')} value={form.description} maxLength={5000} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
            <Field label={t('privacyAdmin.incident.field.detectedAt')} type="datetime-local" value={form.detectedAt} onChange={(event) => setForm({ ...form, detectedAt: event.target.value })} />
            <Field label={t('privacyAdmin.incident.field.categories')} hint={t('privacyAdmin.incident.field.categoriesHint')} value={form.categories} onChange={(event) => setForm({ ...form, categories: event.target.value })} />
            <Field label={t('privacyAdmin.incident.field.affected')} type="number" min={0} value={form.affected} onChange={(event) => setForm({ ...form, affected: event.target.value })} />
          </div>
          <Toolbar>
            <Button type="submit" variant="cta" disabled={!formValid || record.isPending}>
              {t('privacyAdmin.incident.record')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setForm(null)}>
              {t('privacyAdmin.cancel')}
            </Button>
          </Toolbar>
        </form>
      ) : null}
      <QueryFrame query={incidents} loading={t('privacyAdmin.incident.loading')} errorTitle={t('privacyAdmin.incident.error')}>
        {() => {
          const rows = incidents.data?.incidents ?? [];
          if (rows.length === 0) return <EmptyState title={t('privacyAdmin.incident.empty.title')} body={t('privacyAdmin.incident.empty.body')} />;
          return (
            <ul className="flex flex-col">
              {rows.map((row) => (
                <li key={row.id} className="border-b border-line px-3.5 py-2.5 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold">{row.title}</span>
                    <Chip tone={row.state === 'closed' ? 'neutral' : row.state === 'open' ? 'bad' : 'warn'}>{incidentStateLabel(t, row.state)}</Chip>
                    <span className="text-[11px] text-foam-45">{t('privacyAdmin.incident.detected', { at: formatDateTime(row.detectedAt, timeZone) })}</span>
                    <Button variant="ghost" onClick={() => setOpenId(openId === row.id ? null : row.id)}>
                      {openId === row.id ? t('privacyAdmin.close') : t('privacyAdmin.open')}
                    </Button>
                  </div>
                  {openId === row.id ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <p className="whitespace-pre-line break-words text-[12px] leading-relaxed">{row.description}</p>
                      <ol className="flex flex-col gap-1 text-[11px] text-foam-65">
                        {row.log.map((entry, index) => (
                          <li key={`${entry.at}-${index}`}>
                            {t('privacyAdmin.incident.logEntry', { at: formatDateTime(entry.at, timeZone), state: incidentStateLabel(t, entry.state as IncidentView['state']), note: entry.note })}
                          </li>
                        ))}
                      </ol>
                      {row.state === 'closed' ? null : (
                        <form
                          className="flex flex-col gap-2"
                          aria-label={t('privacyAdmin.incident.updateTitle')}
                          onSubmit={(event) => {
                            event.preventDefault();
                            if (note.trim().length >= 4) update.mutate(row.id);
                          }}
                        >
                          <SelectField
                            label={t('privacyAdmin.incident.field.state')}
                            value={nextState}
                            onChange={(event) => setNextState(event.target.value)}
                            options={[
                              { value: '', label: t('privacyAdmin.incident.keepState') },
                              ...NEXT_STATES[row.state].map((state) => ({ value: state, label: incidentStateLabel(t, state) })),
                            ]}
                          />
                          <TextAreaField label={t('privacyAdmin.incident.field.note')} value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} />
                          <div>
                            <Button type="submit" disabled={update.isPending || note.trim().length < 4}>
                              {t('privacyAdmin.incident.update')}
                            </Button>
                          </div>
                        </form>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          );
        }}
      </QueryFrame>
    </Panel>
  );
}
