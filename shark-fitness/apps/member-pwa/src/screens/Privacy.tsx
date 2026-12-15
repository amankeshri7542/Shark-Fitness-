import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CorrectionField, PrivacyCentreView, PrivacyRequestView } from '@shark/contracts';
import { CORRECTION_FIELDS } from '@shark/contracts/community';
import { formatDate } from '../lib/format';
import { ApiError, api } from '../lib/api';
import { useCommunityT, type CommunityMessageKey, type CommunityT } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { requestDeletionAndSignOut } from '../lib/session';
import { useMemberTimeZone } from '../lib/store';
import { CommunityLoadFailure, CommunityLoading, Notice, camel } from '../ui/CommunityStates';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Button, Chip, Display, Panel, SectionRule, type Tone } from '../ui/primitives';
import { AskTheGym, DevicesSection, DownloadPackage, GuardianSection, HealthNotesSection, NoticeSection, type Result } from './PrivacyRights';

/* ============================================================================
   The member's privacy centre (S08): what they agree to and when that
   changed, a copy of their data (asked for here, prepared by the gym's
   privacy contact, downloaded here once ready), a correction of a detail,
   account deletion, and every request they have made with its state.

   The rights themselves live on the server: export and deletion are the
   existing `/me/data-export` and `/me/deletion-request`, corrections and the
   history are `/me/privacy`. Nothing here is decided on the phone.

   S11 (DPDP Act 2023) adds the gym's privacy notice and its acceptance, the
   status of a member under 18, requests for a summary, a complaint or a
   nominee with the date the gym set to answer by, a one-time download after
   the member proves it is them, and the devices signed in (PrivacyRights.tsx).
   ========================================================================= */

interface Consent {
  purpose: string;
  granted: boolean;
  required: boolean;
  description: string;
}

const STATE_TONE: Record<string, Tone> = { submitted: 'neutral', in_review: 'accent', on_hold: 'warn', completed: 'good', refused: 'bad' };

const KNOWN_PURPOSES = new Set([
  'terms',
  'privacy',
  'marketing_email',
  'marketing_sms',
  'marketing_whatsapp',
  'progress_photos',
  'health_data',
  'community_visibility',
  'push_notifications',
  'notifications_operational',
  'notifications_coaching',
]);

/** A purpose's name in the member's language; the server's English for one this app does not know yet. */
function nameOf(t: CommunityT, purpose: string, fallback = purpose): string {
  return KNOWN_PURPOSES.has(purpose) ? t(`privacyCentre.purpose.${camel(purpose)}` as CommunityMessageKey) : fallback;
}

export default function PrivacyScreen() {
  const t = useCommunityT();
  const online = useOnline();
  const zone = useMemberTimeZone();
  const queryClient = useQueryClient();
  const [result, setResult] = useState<Result | null>(null);

  const consents = useQuery({ queryKey: ['consents'], queryFn: () => api<{ items: Consent[] }>('/me/consents') });
  const centre = useQuery({ queryKey: ['privacy-centre'], queryFn: () => api<PrivacyCentreView>('/me/privacy') });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['consents'] });
    void queryClient.invalidateQueries({ queryKey: ['privacy-centre'] });
  };

  const setConsent = useMutation({
    mutationFn: (input: { purpose: string; granted: boolean }) => api('/me/consents', { method: 'PUT', body: input }),
    onMutate: () => setResult(null),
    onSuccess: () => {
      refresh();
      // Leaderboards and steps-and-sleep read these consents too.
      void queryClient.invalidateQueries({ queryKey: ['community'] });
      void queryClient.invalidateQueries({ queryKey: ['wearables'] });
    },
    onError: (error) => setResult({ tone: 'bad', title: t('privacyCentre.consents.failed'), body: error instanceof ApiError ? error.message : null }),
  });

  const askExport = useMutation({
    mutationFn: () => api<{ requestId: string }>('/me/data-export', { method: 'POST', body: {} }),
    onMutate: () => setResult(null),
    onSuccess: () => {
      setResult({ tone: 'good', title: t('privacyCentre.export.done') });
      refresh();
    },
    onError: (error) => setResult({ tone: 'bad', title: t('privacyCentre.export.failed'), body: error instanceof ApiError ? error.message : null }),
  });

  if (consents.isLoading || centre.isLoading) return <CommunityLoading label={t('privacyCentre.loading')} />;
  const loadError = consents.error ?? centre.error;
  if (loadError || !consents.data || !centre.data) {
    return (
      <CommunityLoadFailure
        error={loadError}
        heading={t('privacyCentre.title')}
        title={t('privacyCentre.error.title')}
        body={t('privacyCentre.error.body')}
        onRetry={refresh}
      />
    );
  }

  const view = centre.data;
  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('privacyCentre.title')}</Display>
          {view.privacyContact ? (
            <p className="break-words text-[13px] text-foam-65">{t('privacyCentre.contact', { contact: view.privacyContact })}</p>
          ) : null}
          {result ? <Notice tone={result.tone} title={result.title} body={result.body} /> : null}

          <NoticeSection
            t={t}
            notice={view.notice}
            online={online}
            timeZone={zone}
            onDone={(next) => {
              setResult(next);
              refresh();
            }}
          />

          <GuardianSection t={t} guardian={view.guardian} />

          <section aria-labelledby="privacy-consents" className="flex flex-col gap-2">
            <SectionRule>
              <span id="privacy-consents">{t('privacyCentre.consents.title')}</span>
            </SectionRule>
            <Panel className="flex flex-col gap-1 p-3.5">
              {consents.data.items.map((consent) => (
                <label key={consent.purpose} className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-5 w-5 flex-none accent-[var(--sf-sonar)]"
                    checked={consent.granted}
                    disabled={consent.required || !online || setConsent.isPending}
                    onChange={(event) => setConsent.mutate({ purpose: consent.purpose, granted: event.target.checked })}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[13px]">{nameOf(t, consent.purpose, consent.description)}</span>
                    {consent.required ? <span className="block text-[12px] text-foam-50">{t('privacyCentre.consents.required')}</span> : null}
                  </span>
                </label>
              ))}
            </Panel>
          </section>

          <section aria-labelledby="privacy-history" className="flex flex-col gap-2">
            <SectionRule>
              <span id="privacy-history">{t('privacyCentre.history.title')}</span>
            </SectionRule>
            {view.consentHistory.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('privacyCentre.history.empty')}</p>
            ) : (
              <ul className="flex flex-col border border-line">
                {view.consentHistory.map((entry, index) => (
                  <li key={`${entry.at}-${entry.purpose}-${index}`} className="flex flex-col gap-0.5 border-b border-line px-3 py-2 last:border-b-0">
                    <span className="break-words text-[13px]">
                      {entry.granted
                        ? t('privacyCentre.history.granted', { purpose: nameOf(t, entry.purpose) })
                        : t('privacyCentre.history.withdrawn', { purpose: nameOf(t, entry.purpose) })}
                    </span>
                    <span className="text-[12px] text-foam-50">
                      {formatDate(entry.at, zone, 'medium')}
                      {entry.noticeVersion ? ` · ${t('privacyCentre.history.version', { version: entry.noticeVersion })}` : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="privacy-requests" className="flex flex-col gap-2">
            <SectionRule>
              <span id="privacy-requests">{t('privacyCentre.requests.title')}</span>
            </SectionRule>
            {view.requests.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('privacyCentre.requests.empty')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {view.requests.map((request) => (
                  <RequestRow key={request.id} t={t} request={request} timeZone={zone} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="privacy-export" className="flex flex-col gap-2">
            <SectionRule>
              <span id="privacy-export">{t('privacyCentre.export.title')}</span>
            </SectionRule>
            <Panel className="flex flex-col items-start gap-2 p-3.5">
              <p className="text-[13px] leading-relaxed text-foam-80">{t('privacyCentre.export.body')}</p>
              <Button variant="outline" disabled={!online || askExport.isPending} onClick={() => askExport.mutate()}>
                {t('privacyCentre.export.action')}
              </Button>
            </Panel>
          </section>

          <AskTheGym
            t={t}
            online={online}
            onDone={(next) => {
              setResult(next);
              refresh();
            }}
          />

          <CorrectionForm
            t={t}
            online={online}
            onDone={(next) => {
              setResult(next);
              refresh();
            }}
          />

          <HealthNotesSection t={t} online={online} timeZone={zone} onDone={(next) => setResult(next)} />

          <DevicesSection t={t} online={online} onDone={(next) => setResult(next)} />

          <EraseAccount t={t} online={online} onFailed={(next) => setResult(next)} />
        </Stack>
      </Surface>
    </ScreenBody>
  );
}

function RequestRow({ t, request, timeZone }: { t: CommunityT; request: PrivacyRequestView; timeZone: string }) {
  return (
    <li>
      <Panel className="flex flex-col gap-1.5 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold">{t(`privacyCentre.kind.${request.kind}` as CommunityMessageKey)}</span>
          <Chip tone={STATE_TONE[request.state] ?? 'neutral'}>{t(`privacyCentre.state.${camel(request.state)}` as CommunityMessageKey)}</Chip>
          {request.overdue ? <Chip tone="warn">{t('privacyCentre.request.overdue')}</Chip> : null}
        </div>
        <p className="text-[12px] text-foam-50">
          {request.completedAt
            ? t('privacyCentre.request.completed', { date: formatDate(request.completedAt, timeZone, 'medium') })
            : t('privacyCentre.request.submitted', { date: formatDate(request.submittedAt, timeZone, 'medium') })}
        </p>
        {request.dueAt && !request.completedAt ? (
          <p className="text-[12px] text-foam-65">{t('privacyCentre.request.due', { date: formatDate(request.dueAt, timeZone, 'medium') })}</p>
        ) : null}
        {request.nomineeName ? <p className="break-words text-[12px] text-foam-65">{t('privacyCentre.request.nominee', { name: request.nomineeName })}</p> : null}
        {request.correctionField ? (
          <p className="text-[12px] text-foam-65">
            {t('privacyCentre.request.field', { field: t(`privacyCentre.field.${camel(request.correctionField)}` as CommunityMessageKey) })}
          </p>
        ) : null}
        {request.outcomeNote ? (
          <p className="break-words text-[12px] text-foam-65">{t('privacyCentre.request.note', { note: request.outcomeNote })}</p>
        ) : null}
        {request.downloadable ? <DownloadPackage t={t} request={request} timeZone={timeZone} /> : null}
      </Panel>
    </li>
  );
}

function CorrectionForm({ t, online, onDone }: { t: CommunityT; online: boolean; onDone: (result: Result) => void }) {
  const [field, setField] = useState<CorrectionField>('name');
  const [value, setValue] = useState('');
  const [tooShort, setTooShort] = useState(false);
  const submit = useMutation({
    mutationFn: () =>
      api<{ request: PrivacyRequestView; created?: boolean }>('/me/privacy/corrections', {
        method: 'POST',
        body: { field, correction: value.trim() },
      }),
    onSuccess: (response) => {
      setValue('');
      onDone({ tone: 'good', title: response.created === false ? t('privacyCentre.correction.repeat') : t('privacyCentre.correction.done') });
    },
    onError: (error) => onDone({ tone: 'bad', title: t('privacyCentre.correction.failed'), body: error instanceof ApiError ? error.message : null }),
  });

  return (
    <section aria-labelledby="privacy-correction" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-correction">{t('privacyCentre.correction.title')}</span>
      </SectionRule>
      <Panel className="flex flex-col gap-3 p-3.5">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('privacyCentre.correction.body')}</p>
        <label className="flex flex-col gap-1.5">
          <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('privacyCentre.correction.field')}</span>
          <select className="sf-field min-h-11" value={field} onChange={(event) => setField(event.target.value as CorrectionField)}>
            {CORRECTION_FIELDS.map((option) => (
              <option key={option} value={option}>
                {t(`privacyCentre.field.${camel(option)}` as CommunityMessageKey)}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="privacy-correction-value" className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">
            {t('privacyCentre.correction.value')}
          </label>
          <textarea
            id="privacy-correction-value"
            className="sf-field min-h-20 w-full"
            maxLength={500}
            value={value}
            aria-invalid={tooShort || undefined}
            aria-describedby={tooShort ? 'privacy-correction-error' : undefined}
            onChange={(event) => {
              setValue(event.target.value);
              setTooShort(false);
            }}
          />
          {tooShort ? (
            <span id="privacy-correction-error" className="text-[12px] text-chum">
              {t('privacyCentre.correction.tooShort')}
            </span>
          ) : null}
        </div>
        <div>
          <Button
            variant="outline"
            disabled={!online || submit.isPending}
            onClick={() => {
              if (value.trim().length < 2) setTooShort(true);
              else submit.mutate();
            }}
          >
            {t('privacyCentre.correction.submit')}
          </Button>
        </div>
      </Panel>
    </section>
  );
}

function EraseAccount({ t, online, onFailed }: { t: CommunityT; online: boolean; onFailed: (result: Result) => void }) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  // The server locks the account and ends every session; this phone is wiped with it (lib/session.ts).
  const erase = useMutation({
    mutationFn: requestDeletionAndSignOut,
    onSuccess: async () => {
      await navigate({ to: '/sign-in' });
    },
    onError: (error) => {
      setConfirming(false);
      onFailed({ tone: 'bad', title: t('privacyCentre.erase.failed'), body: error instanceof ApiError ? error.message : null });
    },
  });

  return (
    <section aria-labelledby="privacy-erase" className="flex flex-col gap-2">
      <SectionRule>
        <span id="privacy-erase">{t('privacyCentre.erase.title')}</span>
      </SectionRule>
      <Panel tone={confirming ? 'bad' : 'plain'} className="flex flex-col items-start gap-3 p-3.5">
        <p className="text-[13px] leading-relaxed text-foam-80">{t('privacyCentre.erase.body')}</p>
        {confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={!online || erase.isPending} onClick={() => erase.mutate()}>
              {t('privacyCentre.erase.confirm')}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              {t('privacyCentre.erase.keep')}
            </Button>
          </div>
        ) : (
          <Button variant="danger" disabled={!online} onClick={() => setConfirming(true)}>
            {t('privacyCentre.erase.action')}
          </Button>
        )}
      </Panel>
    </section>
  );
}
