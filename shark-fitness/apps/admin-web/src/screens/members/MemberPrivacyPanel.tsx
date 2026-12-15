import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GuardianStatusView, HealthNoteView } from '@shark/contracts';
import { formatDate } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useBranchTimeZone, usePermission } from '../../lib/store';
import { Button, Chip, EmptyState, ErrorState, Field, Label, Panel, SelectField, Skeleton, TextAreaField, Toolbar } from '../../ui/console';

/* ============================================================================
   A member's personal-data panel on the member page (S11).

   - Under 18 (DPDP Act 2023 s. 2(f)): by date of birth, or the desk's
     "under 18" mark when no date of birth is on file. A child's optional
     consents need a parent's or lawful guardian's verified consent (s. 9(1)),
     recorded here with how the desk checked who the guardian is; marketing and
     public boards stay off for a child whatever is recorded (s. 9(3)).
   - Health notes: only the owner and the member's own trainer may read them
     (`member.health.view`, the assignment checked on the server). They load
     only when asked, because every staff read is written to the audit log.
   ========================================================================= */

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.message : fallback);
const notFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

const GUARDIAN_METHODS = ['in_person_id', 'existing_adult_member', 'signed_form', 'other'] as const;
const NOTE_KINDS = ['injury', 'condition', 'medication', 'other'] as const;

function methodLabel(t: T, method: string): string {
  switch (method) {
    case 'in_person_id':
      return t('memberPrivacy.guardian.method.inPersonId');
    case 'existing_adult_member':
      return t('memberPrivacy.guardian.method.existingMember');
    case 'signed_form':
      return t('memberPrivacy.guardian.method.signedForm');
    default:
      return t('memberPrivacy.guardian.method.other');
  }
}

function noteKindLabel(t: T, kind: string): string {
  switch (kind) {
    case 'injury':
      return t('memberPrivacy.health.kind.injury');
    case 'condition':
      return t('memberPrivacy.health.kind.condition');
    case 'medication':
      return t('memberPrivacy.health.kind.medication');
    default:
      return t('memberPrivacy.health.kind.other');
  }
}

export function MemberPrivacyPanel({ memberId }: { memberId: string }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const canEdit = usePermission('member.edit');
  const canHealth = usePermission('member.health.view');
  const queryClient = useQueryClient();
  const key = ['privacy', 'guardian', memberId];
  const status = useQuery({ queryKey: key, queryFn: () => api<GuardianStatusView>(`/admin/privacy/members/${memberId}/guardian`) });
  const [banner, setBanner] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);
  const [minorNote, setMinorNote] = useState('');
  const [guardian, setGuardian] = useState<{ guardianName: string; relationship: string; contact: string; method: string; note: string } | null>(null);
  const [withdrawNote, setWithdrawNote] = useState('');

  const done = (result: GuardianStatusView & { consentsWithdrawn?: string[] }, text: string): void => {
    queryClient.setQueryData(key, result);
    const withdrawn = result.consentsWithdrawn ?? [];
    setBanner({ tone: 'good', text: withdrawn.length ? t('memberPrivacy.consentsWithdrawn', { count: withdrawn.length }) : text });
  };
  const fail = (error: unknown): void => setBanner({ tone: 'bad', text: messageOf(error, t('memberPrivacy.error.save')) });

  const setMinor = useMutation({
    mutationFn: (minor: boolean) =>
      api<GuardianStatusView & { consentsWithdrawn: string[] }>(`/admin/privacy/members/${memberId}/minor`, { method: 'PUT', body: { minor, note: minorNote.trim() } }),
    onSuccess: (result) => {
      setMinorNote('');
      done(result, t('memberPrivacy.minor.saved'));
    },
    onError: fail,
  });
  const record = useMutation({
    mutationFn: (value: NonNullable<typeof guardian>) =>
      api<GuardianStatusView>(`/admin/privacy/members/${memberId}/guardian`, {
        method: 'POST',
        body: { guardianName: value.guardianName.trim(), relationship: value.relationship.trim(), contact: value.contact.trim(), method: value.method, note: value.note.trim() },
      }),
    onSuccess: (result) => {
      setGuardian(null);
      done(result, t('memberPrivacy.guardian.recordedDone'));
    },
    onError: fail,
  });
  const withdraw = useMutation({
    mutationFn: () =>
      api<GuardianStatusView & { consentsWithdrawn: string[] }>(`/admin/privacy/members/${memberId}/guardian/withdraw`, { method: 'POST', body: { note: withdrawNote.trim() } }),
    onSuccess: (result) => {
      setWithdrawNote('');
      done(result, t('memberPrivacy.guardian.withdrawnDone'));
    },
    onError: fail,
  });

  let body;
  if (isNotLicensed(status.error)) {
    body = (
      <div role="status" className="flex flex-col items-start gap-1.5 p-3.5">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'core') })}</p>
      </div>
    );
  } else if (status.isLoading) {
    body = (
      <div aria-busy="true" aria-label={t('memberPrivacy.loading')}>
        <Skeleton className="h-20" />
      </div>
    );
  } else if (status.error || !status.data) {
    body = <ErrorState title={t('memberPrivacy.error.title')} body={messageOf(status.error, t('memberPrivacy.error.body'))} onRetry={() => void status.refetch()} error={status.error} />;
  } else {
    const view = status.data;
    const guardianValid =
      guardian !== null && guardian.guardianName.trim().length >= 2 && guardian.relationship.trim().length >= 2 && guardian.contact.trim().length >= 5 && guardian.note.trim().length >= 4;
    body = (
      <div className="flex flex-col gap-3 px-3.5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {view.isChild ? <Chip tone="warn">{t('memberPrivacy.child')}</Chip> : <Chip tone="neutral">{t('memberPrivacy.adult')}</Chip>}
          <span className="text-[12px] text-foam-65">
            {view.basis === 'dob' ? t('memberPrivacy.basis.dob') : view.basis === 'flag' ? t('memberPrivacy.basis.flag') : t('memberPrivacy.basis.none')}
          </span>
        </div>
        {view.isChild ? <p className="text-[12px] leading-relaxed text-foam-65">{t('memberPrivacy.childRules')}</p> : null}

        {canEdit && view.basis !== 'dob' ? (
          <div className="flex flex-col gap-2">
            <Field label={t('memberPrivacy.minor.note')} value={minorNote} maxLength={500} onChange={(event) => setMinorNote(event.target.value)} />
            <div>
              <Button disabled={setMinor.isPending || minorNote.trim().length < 4} onClick={() => setMinor.mutate(!view.minorFlag)}>
                {view.minorFlag ? t('memberPrivacy.minor.clear') : t('memberPrivacy.minor.mark')}
              </Button>
            </div>
          </div>
        ) : null}

        {view.isChild ? (
          view.consent ? (
            <div className="flex flex-col gap-2 border-t border-line pt-2">
              <p className="text-[12px] leading-relaxed">
                {t('memberPrivacy.guardian.onRecord', {
                  name: view.consent.guardianName,
                  relationship: view.consent.relationship,
                  method: methodLabel(t, view.consent.method),
                  date: formatDate(view.consent.recordedAt, timeZone),
                })}
              </p>
              {canEdit ? (
                <>
                  <Field label={t('memberPrivacy.guardian.withdrawNote')} value={withdrawNote} maxLength={500} onChange={(event) => setWithdrawNote(event.target.value)} />
                  <div>
                    <Button variant="danger" disabled={withdraw.isPending || withdrawNote.trim().length < 4} onClick={() => withdraw.mutate()}>
                      {t('memberPrivacy.guardian.withdraw')}
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-2 border-t border-line pt-2">
              <p className="text-[12px] leading-relaxed text-signal-warn">{t('memberPrivacy.guardian.missing')}</p>
              {canEdit && !guardian ? (
                <div>
                  <Button onClick={() => setGuardian({ guardianName: '', relationship: '', contact: '', method: 'in_person_id', note: '' })}>
                    {t('memberPrivacy.guardian.record')}
                  </Button>
                </div>
              ) : null}
              {guardian ? (
                <form
                  className="flex flex-col gap-2"
                  aria-label={t('memberPrivacy.guardian.record')}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (guardianValid) record.mutate(guardian);
                  }}
                >
                  <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
                    <Field label={t('memberPrivacy.guardian.name')} value={guardian.guardianName} maxLength={120} onChange={(event) => setGuardian({ ...guardian, guardianName: event.target.value })} />
                    <Field label={t('memberPrivacy.guardian.relationship')} value={guardian.relationship} maxLength={60} onChange={(event) => setGuardian({ ...guardian, relationship: event.target.value })} />
                    <Field label={t('memberPrivacy.guardian.contact')} value={guardian.contact} maxLength={160} onChange={(event) => setGuardian({ ...guardian, contact: event.target.value })} />
                  </div>
                  <SelectField
                    label={t('memberPrivacy.guardian.method')}
                    value={guardian.method}
                    onChange={(event) => setGuardian({ ...guardian, method: event.target.value })}
                    options={GUARDIAN_METHODS.map((value) => ({ value, label: methodLabel(t, value) }))}
                  />
                  <Field label={t('memberPrivacy.guardian.note')} hint={t('memberPrivacy.guardian.noteHint')} value={guardian.note} maxLength={500} onChange={(event) => setGuardian({ ...guardian, note: event.target.value })} />
                  <Toolbar>
                    <Button type="submit" variant="cta" disabled={!guardianValid || record.isPending}>
                      {t('memberPrivacy.guardian.save')}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setGuardian(null)}>
                      {t('memberPrivacy.cancel')}
                    </Button>
                  </Toolbar>
                </form>
              ) : null}
            </div>
          )
        ) : null}
      </div>
    );
  }

  return (
    <Panel title={t('memberPrivacy.title')}>
      {banner ? (
        <div className="flex items-start gap-3 border-b border-line px-3.5 py-2.5" role={banner.tone === 'bad' ? 'alert' : 'status'}>
          <p className={`flex-1 text-[12px] leading-relaxed ${banner.tone === 'bad' ? 'text-signal-bad' : ''}`}>{banner.text}</p>
          <Button variant="ghost" onClick={() => setBanner(null)}>
            {t('memberPrivacy.dismiss')}
          </Button>
        </div>
      ) : null}
      {body}
      {canHealth ? <HealthNotes memberId={memberId} /> : null}
    </Panel>
  );
}

/** Loaded only when asked: each read by staff is logged on the server. */
function HealthNotes({ memberId }: { memberId: string }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const [shown, setShown] = useState(false);
  const [kind, setKind] = useState<string>('injury');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const key = ['privacy', 'health', memberId];
  const notes = useQuery({
    queryKey: key,
    queryFn: () => api<{ notes: HealthNoteView[] }>(`/admin/privacy/members/${memberId}/health-notes`),
    enabled: shown,
  });
  const add = useMutation({
    mutationFn: () => api<HealthNoteView>(`/admin/privacy/members/${memberId}/health-notes`, { method: 'POST', body: { kind, body: text.trim() } }),
    onSuccess: () => {
      setText('');
      setError(null);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => setError(messageOf(err, t('memberPrivacy.error.save'))),
  });

  return (
    <section aria-label={t('memberPrivacy.health.title')} className="flex flex-col gap-2 border-t border-line px-3.5 py-3">
      <Label>{t('memberPrivacy.health.title')}</Label>
      <p className="text-[11px] leading-relaxed text-foam-45">{t('memberPrivacy.health.logged')}</p>
      {!shown ? (
        <div>
          <Button onClick={() => setShown(true)}>{t('memberPrivacy.health.show')}</Button>
        </div>
      ) : notes.isLoading ? (
        <div aria-busy="true" aria-label={t('memberPrivacy.health.loading')}>
          <Skeleton className="h-16" />
        </div>
      ) : notFound(notes.error) ? (
        <p role="status" className="text-[12px] leading-relaxed text-foam-65">
          {t('memberPrivacy.health.notYours')}
        </p>
      ) : notes.error || !notes.data ? (
        <ErrorState title={t('memberPrivacy.health.error')} body={messageOf(notes.error, t('memberPrivacy.error.body'))} onRetry={() => void notes.refetch()} error={notes.error} />
      ) : (
        <>
          {notes.data.notes.length === 0 ? (
            <EmptyState title={t('memberPrivacy.health.empty.title')} body={t('memberPrivacy.health.empty.body')} />
          ) : (
            <ul className="flex flex-col gap-1.5">
              {notes.data.notes.map((note) => (
                <li key={note.id} className="border-b border-line pb-1.5 last:border-b-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip tone="neutral">{noteKindLabel(t, note.kind)}</Chip>
                    <span className="text-[11px] text-foam-45">
                      {note.author === 'member'
                        ? t('memberPrivacy.health.byMember', { date: formatDate(note.createdAt, timeZone) })
                        : t('memberPrivacy.health.byStaff', { date: formatDate(note.createdAt, timeZone) })}
                    </span>
                  </div>
                  <p className="mt-1 whitespace-pre-line break-words text-[12px] leading-relaxed">{note.body}</p>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex flex-col gap-2"
            aria-label={t('memberPrivacy.health.add')}
            onSubmit={(event) => {
              event.preventDefault();
              if (text.trim().length >= 2) add.mutate();
            }}
          >
            <SelectField
              label={t('memberPrivacy.health.kind')}
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              options={NOTE_KINDS.map((value) => ({ value, label: noteKindLabel(t, value) }))}
            />
            <TextAreaField label={t('memberPrivacy.health.body')} value={text} maxLength={2000} onChange={(event) => setText(event.target.value)} />
            {error ? (
              <p role="alert" className="text-[12px] text-signal-bad">
                {error}
              </p>
            ) : null}
            <div>
              <Button type="submit" disabled={add.isPending || text.trim().length < 2}>
                {t('memberPrivacy.health.add')}
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
