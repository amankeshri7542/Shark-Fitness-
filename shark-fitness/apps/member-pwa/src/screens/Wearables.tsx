import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WearableImportResult, WearableImportSource, WearablesView } from '@shark/contracts';
import { formatCalendarDate, formatDate, formatNumber } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../lib/api';
import { useCommunityT, type CommunityMessageKey, type CommunityT } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { useMemberTimeZone } from '../lib/store';
import { CommunityLoadFailure, CommunityLoading, Notice, camel, refusalCode } from '../ui/CommunityStates';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Button, Chip, Display, EmptyState, Panel, SectionRule, Segmented } from '../ui/primitives';

/* ============================================================================
   Steps and sleep from the member's phone (S08). The member exports a file
   from Health Connect (Android) or Apple Health (iPhone) and uploads it; the
   server reads it safely, keeps one total a day, and says what it did. The
   file formats are assumptions until checked against real phones
   (docs/phases/S08/PHASE-NOTES-community.md). Nothing is read without the
   `health_data` consent, which this screen can switch on and the privacy
   centre can switch off.
   ========================================================================= */

const SOURCES: WearableImportSource[] = ['health_connect', 'apple_health'];

/** The refusal codes the server sends (services/wearables), named in the member's language. */
const REFUSALS = new Set([
  'WRONG_FILE',
  'TOO_LARGE',
  'UNSAFE_XML',
  'UNREADABLE',
  'NO_DATA',
  'TOO_MANY_RECORDS',
  'HEALTH_CONSENT_REQUIRED',
  'RATE_LIMITED',
]);

function refusalKey(code: string | null): CommunityMessageKey {
  const known = code === 'PAYLOAD_TOO_LARGE' ? 'TOO_LARGE' : code;
  return known && REFUSALS.has(known) ? (`wearables.refusal.${camel(known)}` as CommunityMessageKey) : 'wearables.refusal.generic';
}

export function importFailure(t: CommunityT, error: unknown): { title: string; body: string | null } {
  if (error instanceof OfflineError) return { title: t('wearables.refusal.offline'), body: null };
  return { title: t(refusalKey(refusalCode(error))), body: error instanceof ApiError ? error.message : null };
}

const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

export default function WearablesScreen() {
  const t = useCommunityT();
  const online = useOnline();
  const zone = useMemberTimeZone();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<WearableImportSource>('health_connect');
  const [file, setFile] = useState<File | null>(null);
  const [outcome, setOutcome] = useState<{ tone: 'good' | 'bad'; title: string; body?: string | null } | null>(null);

  const view = useQuery({ queryKey: ['wearables'], queryFn: () => api<WearablesView>('/member/progress/wearables') });

  const allow = useMutation({
    mutationFn: () => api('/me/consents', { method: 'PUT', body: { purpose: 'health_data', granted: true } }),
    onMutate: () => setOutcome(null),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['wearables'] });
      void queryClient.invalidateQueries({ queryKey: ['consents'] });
    },
    onError: (error) => setOutcome({ tone: 'bad', title: t('wearables.consent.failed'), body: error instanceof ApiError ? error.message : null }),
  });

  const upload = useMutation({
    mutationFn: (input: { file: File; source: WearableImportSource }) => {
      const form = new FormData();
      form.append('source', input.source);
      form.append('file', input.file);
      return api<WearableImportResult>('/member/progress/wearables/imports', { method: 'POST', form });
    },
    onMutate: () => setOutcome(null),
    onSuccess: (result) => {
      setFile(null);
      if (result.repeated) {
        setOutcome({ tone: 'good', title: t('wearables.result.repeated') });
      } else {
        const done = t('wearables.result.done', { days: result.import.daysFound, created: result.import.created, updated: result.import.updated });
        setOutcome({
          tone: 'good',
          title: done,
          body: result.collisions > 0 ? t('wearables.result.collisions', { count: result.collisions }) : null,
        });
      }
      void queryClient.invalidateQueries({ queryKey: ['wearables'] });
    },
    onError: (error) => {
      setOutcome({ tone: 'bad', ...importFailure(t, error) });
      // A refused file is recorded too; show it in the history.
      void queryClient.invalidateQueries({ queryKey: ['wearables'] });
    },
  });

  if (view.isLoading) return <CommunityLoading label={t('wearables.loading')} />;
  if (view.error || !view.data) {
    return (
      <CommunityLoadFailure
        error={view.error}
        heading={t('wearables.title')}
        title={t('wearables.error.title')}
        body={t('wearables.error.body')}
        onRetry={() => void view.refetch()}
      />
    );
  }

  const data = view.data;
  const maxMb = megabytes(data.maxUploadBytes);
  const tooLarge = file !== null && file.size > data.maxUploadBytes;
  const sourceKey = (value: WearableImportSource) => `wearables.source.${camel(value)}` as CommunityMessageKey;

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('wearables.title')}</Display>
          <p className="text-[13px] leading-relaxed text-foam-65">{t('wearables.intro')}</p>

          {outcome ? <Notice tone={outcome.tone} title={outcome.title} body={outcome.body} /> : null}

          {!data.consentGranted ? (
            <Panel tone="accent" className="flex flex-col items-start gap-2 p-3.5">
              <Display size="sm" as="h2">
                {t('wearables.consent.title')}
              </Display>
              <p className="text-[13px] leading-relaxed text-foam-80">{t('wearables.consent.body')}</p>
              <Button variant="cta" disabled={!online || allow.isPending} onClick={() => allow.mutate()}>
                {t('wearables.consent.action')}
              </Button>
            </Panel>
          ) : (
            <section aria-labelledby="wearables-upload" className="flex flex-col gap-3">
              <SectionRule>
                <span id="wearables-upload">{t('wearables.source.label')}</span>
              </SectionRule>
              <Segmented<WearableImportSource>
                value={source}
                onChange={(next) => {
                  setSource(next);
                  setOutcome(null);
                }}
                options={SOURCES.map((value) => ({ value, label: t(sourceKey(value)) }))}
              />
              <p className="text-[13px] leading-relaxed text-foam-80">{t(`wearables.howto.${camel(source)}` as CommunityMessageKey)}</p>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="wearables-file" className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">
                  {t('wearables.file.label')}
                </label>
                <input
                  id="wearables-file"
                  type="file"
                  accept=".zip,.xml,.db,application/zip,application/xml,text/xml"
                  className="sf-field min-h-11 w-full min-w-0"
                  aria-describedby="wearables-limit"
                  onChange={(event) => {
                    setFile(event.target.files?.[0] ?? null);
                    setOutcome(null);
                  }}
                />
                <span id="wearables-limit" className="text-[12px] text-foam-50">
                  {tooLarge ? t('wearables.file.tooLarge', { size: maxMb }) : t('wearables.file.limit', { size: maxMb, days: data.windowDays })}
                </span>
              </div>
              <div>
                <Button
                  variant="cta"
                  disabled={!file || tooLarge || !online || upload.isPending}
                  onClick={() => file && upload.mutate({ file, source })}
                >
                  {upload.isPending ? t('wearables.importing') : t('wearables.import')}
                </Button>
              </div>
            </section>
          )}

          <section aria-labelledby="wearables-days" className="flex flex-col gap-2">
            <SectionRule>
              <span id="wearables-days">{t('wearables.days.title')}</span>
            </SectionRule>
            {data.days.length === 0 ? (
              <EmptyState title={t('wearables.days.empty.title')} body={t('wearables.days.empty.body')} />
            ) : (
              <ul className="flex flex-col border border-line">
                {data.days.slice(0, 14).map((day) => (
                  <li key={day.date} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 last:border-b-0">
                    <span className="w-28 flex-none text-[13px]">{formatCalendarDate(day.date, 'weekday')}</span>
                    <span className="text-[13px] text-foam-80">
                      {day.steps !== null ? t('wearables.day.steps', { count: day.steps }) : t('wearables.day.noSteps')}
                    </span>
                    <span className="text-[13px] text-foam-80">
                      {day.sleepMin !== null
                        ? t('wearables.day.sleep', { hours: Math.floor(day.sleepMin / 60), minutes: day.sleepMin % 60 })
                        : t('wearables.day.noSleep')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="wearables-history" className="flex flex-col gap-2">
            <SectionRule>
              <span id="wearables-history">{t('wearables.history.title')}</span>
            </SectionRule>
            {data.imports.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('wearables.history.empty')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {data.imports.map((row) => (
                  <li key={row.id}>
                    <Panel className="flex flex-col gap-1 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Chip tone={row.state === 'completed' ? 'good' : 'bad'}>
                          {row.state === 'completed' ? t('wearables.state.completed') : t('wearables.state.failed')}
                        </Chip>
                        <span className="text-[13px]">
                          {t('wearables.history.row', { source: t(sourceKey(row.source)), date: formatDate(row.createdAt, zone, 'medium') })}
                        </span>
                      </div>
                      <p className="text-[12px] text-foam-50">
                        {row.state === 'completed'
                          ? t('wearables.history.counts', {
                              days: row.daysFound,
                              created: formatNumber(row.created),
                              updated: formatNumber(row.updated),
                              kept: formatNumber(row.kept),
                            })
                          : t(refusalKey(row.errorCode))}
                      </p>
                    </Panel>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </Stack>
      </Surface>
    </ScreenBody>
  );
}
