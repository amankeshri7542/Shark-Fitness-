import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PrivacyCentreView, PrivacyRequestView } from '@shark/contracts';
import type { DownloadLinkView, HealthNoteView } from '@shark/contracts/privacy';
import { formatDate, formatTime } from '../lib/format';
import { API_ORIGIN, ApiError, api } from '../lib/api';
import type { CommunityT } from '../lib/i18n-community';
import { useLocale } from '../lib/i18n';
import { refusalCode } from '../ui/CommunityStates';
import { Button, Chip, Panel, SectionRule } from '../ui/primitives';

/* ============================================================================
   S11 parts of the privacy centre (DPDP Act 2023): the gym's notice and the
   member's acceptance, the guardian status of a member under 18, requests
   for a summary, a complaint or a nominee, the one-time download of a built
   package, and the devices signed in to the account.

   Every rule is the server's; these screens only show what it says and send
   what the member asks.
   ========================================================================= */

export type Result = { tone: 'good' | 'bad'; title: string; body?: string | null };

const errorBody = (error: unknown): string | null => (error instanceof ApiError ? error.message : null);

/* ——— The privacy notice ——————————————————————————————————————————— */

export function NoticeSection({
  t,
  notice,
  online,
  timeZone,
  onDone,
}: {
  t: CommunityT;
  notice: PrivacyCentreView['notice'];
  online: boolean;
  timeZone: string;
  onDone: (result: Result) => void;
}) {
  const locale = useLocale((state) => state.locale);
  const accept = useMutation({
    mutationFn: (version: number) => api('/me/privacy/notice/accept', { method: 'POST', body: { version } }),
    onSuccess: () => onDone({ tone: 'good', title: t('privacyCentre.notice.acceptDone') }),
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.notice.acceptFailed'), body: errorBody(error) }),
  });

  const hindi = locale === 'hi' && Boolean(notice.titleHi && notice.bodyHi);
  return (
    <section aria-labelledby="privacy-notice" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-notice">{t('privacyCentre.notice.title')}</span>
      </SectionRule>
      {notice.version === null ? (
        <p className="text-[13px] text-foam-65">{t('privacyCentre.notice.none')}</p>
      ) : (
        <Panel tone={notice.needsAcceptance ? 'warn' : 'plain'} className="flex flex-col gap-2 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-semibold">{hindi ? notice.titleHi : notice.title}</span>
            <Chip tone="neutral">{t('privacyCentre.notice.version', { version: notice.version })}</Chip>
          </div>
          {hindi ? <p className="text-[12px] text-foam-50">{t('privacyCentre.notice.hindiDraft')}</p> : null}
          <p className="whitespace-pre-line break-words text-[13px] leading-relaxed text-foam-80">{hindi ? notice.bodyHi : notice.body}</p>
          {notice.needsAcceptance ? (
            <>
              <p className="text-[13px] font-semibold">
                {notice.acceptedVersion === null
                  ? t('privacyCentre.notice.pleaseRead')
                  : t('privacyCentre.notice.updated', { version: notice.acceptedVersion })}
              </p>
              <div>
                <Button variant="outline" disabled={!online || accept.isPending} onClick={() => accept.mutate(notice.version!)}>
                  {t('privacyCentre.notice.accept')}
                </Button>
              </div>
            </>
          ) : notice.acceptedVersion !== null && notice.acceptedAt ? (
            <p className="text-[12px] text-foam-50">
              {t('privacyCentre.notice.accepted', { version: notice.acceptedVersion, date: formatDate(notice.acceptedAt, timeZone, 'medium') })}
            </p>
          ) : null}
        </Panel>
      )}
    </section>
  );
}

/* ——— Members under 18 ———————————————————————————————————————————— */

export function GuardianSection({ t, guardian }: { t: CommunityT; guardian: PrivacyCentreView['guardian'] }) {
  if (!guardian.isChild) return null;
  return (
    <section aria-labelledby="privacy-guardian" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-guardian">{t('privacyCentre.guardian.title')}</span>
      </SectionRule>
      <Panel className="flex flex-col gap-1.5 p-3.5">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('privacyCentre.guardian.body')}</p>
        <p className="text-[13px] leading-relaxed">
          {guardian.consentRecorded
            ? t('privacyCentre.guardian.recorded', { name: guardian.guardianName ?? '' })
            : t('privacyCentre.guardian.missing')}
        </p>
      </Panel>
    </section>
  );
}

/* ——— One-time download of a built package ————————————————————————————— */

export function DownloadPackage({ t, request, timeZone }: { t: CommunityT; request: PrivacyRequestView; timeZone: string }) {
  const [problem, setProblem] = useState<string | null>(null);
  const link = useMutation({
    mutationFn: () => api<DownloadLinkView>(`/me/privacy/requests/${encodeURIComponent(request.id)}/download-link`, { method: 'POST', body: {} }),
    onMutate: () => setProblem(null),
    onError: (error) =>
      setProblem(refusalCode(error) === 'STEP_UP_REQUIRED' ? t('privacyCentre.download.signInAgain') : (errorBody(error) ?? t('privacyCentre.download.failed'))),
  });

  if (link.data) {
    return (
      <div className="flex flex-col gap-1">
        <a
          href={`${API_ORIGIN}${link.data.url}`}
          download
          className="inline-flex min-h-11 items-center self-start font-utility text-[12px] font-semibold uppercase tracking-[0.12em] text-sonar underline"
        >
          {t('privacyCentre.download.ready')}
        </a>
        <p className="text-[12px] text-foam-50">{t('privacyCentre.download.expires', { time: formatTime(link.data.expiresAt, timeZone) })}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="outline" size="sm" disabled={link.isPending} onClick={() => link.mutate()}>
        {t('privacyCentre.request.download')}
      </Button>
      {problem ? (
        <p role="alert" className="text-[12px] text-chum">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/* ——— Asking the gym: a summary, a complaint, a nominee —————————————————— */

type MemberRequestBody =
  | { kind: 'access' }
  | { kind: 'grievance'; reason: string }
  | { kind: 'nomination'; nomineeName: string; nomineeContact: string; nomineeRelationship: string };

function useMemberRequest(t: CommunityT, done: string, onDone: (result: Result) => void, onCreated?: () => void) {
  return useMutation({
    mutationFn: (body: MemberRequestBody) =>
      api<{ request: PrivacyRequestView; created: boolean }>('/me/privacy/requests', { method: 'POST', body }),
    onSuccess: (response) => {
      if (response.created) onCreated?.();
      onDone({ tone: 'good', title: response.created ? done : t('privacyCentre.request.repeat') });
    },
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.request.failed'), body: errorBody(error) }),
  });
}

export function AskTheGym({ t, online, onDone }: { t: CommunityT; online: boolean; onDone: (result: Result) => void }) {
  const access = useMemberRequest(t, t('privacyCentre.access.done'), onDone);
  return (
    <section aria-labelledby="privacy-ask" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-ask">{t('privacyCentre.ask.title')}</span>
      </SectionRule>
      <Panel className="flex flex-col items-start gap-2 p-3.5">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('privacyCentre.ask.body')}</p>
        <Button variant="outline" disabled={!online || access.isPending} onClick={() => access.mutate({ kind: 'access' })}>
          {t('privacyCentre.access.action')}
        </Button>
      </Panel>
      <GrievanceForm t={t} online={online} onDone={onDone} />
      <NominationForm t={t} online={online} onDone={onDone} />
    </section>
  );
}

const labelClass = 'font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50';

function GrievanceForm({ t, online, onDone }: { t: CommunityT; online: boolean; onDone: (result: Result) => void }) {
  const [text, setText] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const submit = useMemberRequest(t, t('privacyCentre.grievance.done'), onDone, () => setText(''));
  return (
    <Panel className="flex flex-col gap-2 p-3.5">
      <p className="text-[13px] font-semibold">{t('privacyCentre.grievance.title')}</p>
      <label htmlFor="privacy-grievance" className={labelClass}>
        {t('privacyCentre.grievance.label')}
      </label>
      <textarea
        id="privacy-grievance"
        className="sf-field min-h-20 w-full"
        maxLength={500}
        value={text}
        aria-invalid={tooShort || undefined}
        aria-describedby={tooShort ? 'privacy-grievance-error' : undefined}
        onChange={(event) => {
          setText(event.target.value);
          setTooShort(false);
        }}
      />
      {tooShort ? (
        <span id="privacy-grievance-error" className="text-[12px] text-chum">
          {t('privacyCentre.grievance.tooShort')}
        </span>
      ) : null}
      <div>
        <Button
          variant="outline"
          disabled={!online || submit.isPending}
          onClick={() => {
            if (text.trim().length < 10) setTooShort(true);
            else submit.mutate({ kind: 'grievance', reason: text.trim() });
          }}
        >
          {t('privacyCentre.grievance.submit')}
        </Button>
      </div>
    </Panel>
  );
}

function NominationForm({ t, online, onDone }: { t: CommunityT; online: boolean; onDone: (result: Result) => void }) {
  const [form, setForm] = useState({ nomineeName: '', nomineeContact: '', nomineeRelationship: '' });
  const [incomplete, setIncomplete] = useState(false);
  const submit = useMemberRequest(t, t('privacyCentre.nomination.done'), onDone, () =>
    setForm({ nomineeName: '', nomineeContact: '', nomineeRelationship: '' }),
  );
  const field = (key: keyof typeof form, label: string) => (
    <label className="flex flex-col gap-1.5">
      <span className={labelClass}>{label}</span>
      <input
        className="sf-field min-h-11"
        maxLength={120}
        value={form[key]}
        onChange={(event) => {
          setForm({ ...form, [key]: event.target.value });
          setIncomplete(false);
        }}
      />
    </label>
  );
  return (
    <Panel className="flex flex-col gap-2 p-3.5">
      <p className="text-[13px] font-semibold">{t('privacyCentre.nomination.title')}</p>
      <p className="text-[12px] leading-relaxed text-foam-65">{t('privacyCentre.nomination.body')}</p>
      {field('nomineeName', t('privacyCentre.nomination.name'))}
      {field('nomineeContact', t('privacyCentre.nomination.contact'))}
      {field('nomineeRelationship', t('privacyCentre.nomination.relationship'))}
      {incomplete ? (
        <span role="alert" className="text-[12px] text-chum">
          {t('privacyCentre.nomination.incomplete')}
        </span>
      ) : null}
      <div>
        <Button
          variant="outline"
          disabled={!online || submit.isPending}
          onClick={() => {
            const trimmed = {
              nomineeName: form.nomineeName.trim(),
              nomineeContact: form.nomineeContact.trim(),
              nomineeRelationship: form.nomineeRelationship.trim(),
            };
            if (trimmed.nomineeName.length < 2 || trimmed.nomineeContact.length < 3 || trimmed.nomineeRelationship.length < 2) setIncomplete(true);
            else submit.mutate({ kind: 'nomination', ...trimmed });
          }}
        >
          {t('privacyCentre.nomination.submit')}
        </Button>
      </div>
    </Panel>
  );
}

/* ——— Devices signed in to the account ——————————————————————————————— */

interface SessionRow {
  id: string;
  userAgent: string;
  ip: string;
  current: boolean;
}

export function DevicesSection({ t, online, onDone }: { t: CommunityT; online: boolean; onDone: (result: Result) => void }) {
  const queryClient = useQueryClient();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<{ items: SessionRow[] }>('/me/sessions') });
  const revoke = useMutation({
    mutationFn: (sessionId: string) => api(`/me/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      onDone({ tone: 'good', title: t('privacyCentre.devices.signedOut') });
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.devices.failed'), body: errorBody(error) }),
  });
  return (
    <section aria-labelledby="privacy-devices" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-devices">{t('privacyCentre.devices.title')}</span>
      </SectionRule>
      {sessions.isLoading ? null : sessions.error || !sessions.data ? (
        <p className="text-[13px] text-foam-65">{t('privacyCentre.devices.failed')}</p>
      ) : (
        <Panel className="flex flex-col gap-1 p-3.5">
          {sessions.data.items.map((row) => (
            <div key={row.id} className="flex min-h-11 items-center gap-3 border-b border-line py-1.5 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px]">{row.userAgent || t('privacyCentre.devices.unknown')}</p>
                <p className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">{row.ip}</p>
              </div>
              {row.current ? (
                <Chip tone="accent">{t('privacyCentre.devices.current')}</Chip>
              ) : (
                <Button variant="outline" size="sm" disabled={!online || revoke.isPending} onClick={() => revoke.mutate(row.id)}>
                  {t('privacyCentre.devices.signOut')}
                </Button>
              )}
            </div>
          ))}
        </Panel>
      )}
    </section>
  );
}

/* ——— The member's own health notes (S11) ————————————————————————————————— */

const NOTE_KINDS = ['injury', 'condition', 'medication', 'other'] as const;
type NoteKind = (typeof NOTE_KINDS)[number];

const kindKey = {
  injury: 'privacyCentre.health.kind.injury',
  condition: 'privacyCentre.health.kind.condition',
  medication: 'privacyCentre.health.kind.medication',
  other: 'privacyCentre.health.kind.other',
} as const;

/**
 * Injuries, conditions and medication the member wants their coach to know.
 * Stored encrypted; read by the member, their own trainer and the owner only,
 * and every staff read is logged on the server.
 */
export function HealthNotesSection({ t, online, timeZone, onDone }: { t: CommunityT; online: boolean; timeZone: string; onDone: (result: Result) => void }) {
  const queryClient = useQueryClient();
  const notes = useQuery({ queryKey: ['privacy', 'health-notes'], queryFn: () => api<{ notes: HealthNoteView[] }>('/me/privacy/health-notes') });
  const [kind, setKind] = useState<NoteKind>('injury');
  const [text, setText] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const refresh = (): void => void queryClient.invalidateQueries({ queryKey: ['privacy', 'health-notes'] });
  const add = useMutation({
    mutationFn: () => api<HealthNoteView>('/me/privacy/health-notes', { method: 'POST', body: { kind, body: text.trim() } }),
    onSuccess: () => {
      setText('');
      onDone({ tone: 'good', title: t('privacyCentre.health.added') });
      refresh();
    },
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.health.addFailed'), body: errorBody(error) }),
  });
  const remove = useMutation({
    mutationFn: (noteId: string) => api(`/me/privacy/health-notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      onDone({ tone: 'good', title: t('privacyCentre.health.deleted') });
      refresh();
    },
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.health.deleteFailed'), body: errorBody(error) }),
  });

  return (
    <section aria-labelledby="privacy-health" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-health">{t('privacyCentre.health.title')}</span>
      </SectionRule>
      <p className="text-[13px] leading-relaxed text-foam-65">{t('privacyCentre.health.body')}</p>
      {notes.isLoading ? (
        <p aria-busy="true" className="text-[13px] text-foam-50">
          {t('privacyCentre.health.loading')}
        </p>
      ) : notes.error || !notes.data ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-[13px] text-foam-65">
            {t('privacyCentre.health.failed')}
          </p>
          <Button variant="outline" size="sm" onClick={() => void notes.refetch()}>
            {t('privacyCentre.health.retry')}
          </Button>
        </div>
      ) : notes.data.notes.length === 0 ? (
        <p className="text-[13px] text-foam-65">{t('privacyCentre.health.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {notes.data.notes.map((note) => (
            <li key={note.id}>
              <Panel className="flex flex-col gap-1.5 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Chip tone="neutral">{t(kindKey[note.kind])}</Chip>
                  <span className="text-[12px] text-foam-50">
                    {note.author === 'member'
                      ? t('privacyCentre.health.byYou', { date: formatDate(note.createdAt, timeZone, 'medium') })
                      : t('privacyCentre.health.byStaff', { date: formatDate(note.createdAt, timeZone, 'medium') })}
                  </span>
                </div>
                <p className="whitespace-pre-line break-words text-[13px] leading-relaxed">{note.body}</p>
                {note.author === 'member' ? (
                  <div>
                    <Button variant="outline" size="sm" disabled={!online || remove.isPending} onClick={() => remove.mutate(note.id)}>
                      {t('privacyCentre.health.delete')}
                    </Button>
                  </div>
                ) : null}
              </Panel>
            </li>
          ))}
        </ul>
      )}
      <Panel className="flex flex-col gap-2 p-3.5">
        {/* An explicit label: a select wrapped in its label gets the chosen option in its
            accessible name ("Kind Injury"), which screen readers repeat and browsers expose. */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="privacy-health-kind" className={labelClass}>
            {t('privacyCentre.health.kind')}
          </label>
          <select id="privacy-health-kind" className="sf-field min-h-11" value={kind} onChange={(event) => setKind(event.target.value as NoteKind)}>
            {NOTE_KINDS.map((value) => (
              <option key={value} value={value}>
                {t(kindKey[value])}
              </option>
            ))}
          </select>
        </div>
        <label htmlFor="privacy-health-note" className={labelClass}>
          {t('privacyCentre.health.note')}
        </label>
        <textarea
          id="privacy-health-note"
          className="sf-field min-h-20 w-full"
          maxLength={2000}
          value={text}
          aria-invalid={tooShort || undefined}
          aria-describedby={tooShort ? 'privacy-health-error' : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setTooShort(false);
          }}
        />
        {tooShort ? (
          <span id="privacy-health-error" className="text-[12px] text-chum">
            {t('privacyCentre.health.tooShort')}
          </span>
        ) : null}
        <div>
          <Button
            variant="outline"
            disabled={!online || add.isPending}
            onClick={() => {
              if (text.trim().length < 2) setTooShort(true);
              else add.mutate();
            }}
          >
            {t('privacyCentre.health.add')}
          </Button>
        </div>
      </Panel>
    </section>
  );
}
