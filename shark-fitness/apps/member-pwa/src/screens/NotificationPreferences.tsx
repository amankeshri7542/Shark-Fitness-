import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NotificationPreferencesView } from '@shark/contracts';
import { ApiError, api } from '../lib/api';
import { useCommunityT, type CommunityMessageKey } from '../lib/i18n-community';
import { useOnline } from '../lib/realtime';
import { CommunityLoadFailure, CommunityLoading, Notice } from '../ui/CommunityStates';
import { ScreenBody, Stack, Surface } from '../ui/shell';
import { Button, Display, Panel, SectionRule } from '../ui/primitives';

/* ============================================================================
   Notification settings (S08): per category and channel, and the member's
   own quiet hours. The send path enforces them (services/notifications): a
   switched-off pair is not sent, and quiet hours hold a phone notification
   until they end. The member's quiet hours only add to the branch's; they
   can never shorten them. What cannot be switched off — receipts, payment
   problems, safety messages, the in-app inbox — is said plainly, not hidden.
   ========================================================================= */

type Category = keyof NotificationPreferencesView['matrix'];
type Channel = NotificationPreferencesView['availableChannels'][number];

const CATEGORIES: Category[] = ['operational', 'coaching', 'community', 'marketing'];

interface Draft {
  matrix: NotificationPreferencesView['matrix'];
  quiet: { from: string; to: string } | null;
}

export default function NotificationPreferencesScreen() {
  const t = useCommunityT();
  const online = useOnline();
  const queryClient = useQueryClient();
  const view = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: () => api<NotificationPreferencesView>('/me/notification-preferences'),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [result, setResult] = useState<{ tone: 'good' | 'bad'; title: string; body?: string | null } | null>(null);

  const save = useMutation({
    mutationFn: (input: Draft) =>
      api<NotificationPreferencesView>('/me/notification-preferences', {
        method: 'PUT',
        body: { matrix: input.matrix, quietHours: input.quiet },
      }),
    onMutate: () => setResult(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(['notification-preferences'], updated);
      setDraft(null);
      setResult({ tone: 'good', title: t('notifyPrefs.saved') });
    },
    onError: (error) => setResult({ tone: 'bad', title: t('notifyPrefs.saveFailed'), body: error instanceof ApiError ? error.message : null }),
  });

  if (view.isLoading) return <CommunityLoading label={t('notifyPrefs.loading')} />;
  if (view.error || !view.data) {
    return (
      <CommunityLoadFailure
        error={view.error}
        heading={t('notifyPrefs.title')}
        title={t('notifyPrefs.error.title')}
        body={t('notifyPrefs.error.body')}
        onRetry={() => void view.refetch()}
      />
    );
  }

  const data = view.data;
  const current: Draft = draft ?? { matrix: data.matrix, quiet: data.quietHours };
  const channels: Channel[] = data.availableChannels;
  const sameTimes = current.quiet !== null && current.quiet.from === current.quiet.to;
  const edit = (next: Draft): void => {
    setDraft(next);
    setResult(null);
  };
  const toggle = (category: Category, channel: Channel, on: boolean): void =>
    edit({ ...current, matrix: { ...current.matrix, [category]: { ...current.matrix[category], [channel]: on } } });
  const channelName = (channel: Channel): string => t(`notifyPrefs.channel.${channel}` as CommunityMessageKey);
  const missingConsent = (['email', 'sms', 'whatsapp'] as const).filter(
    (channel) => channels.includes(channel) && current.matrix.marketing[channel] && !data.marketingConsent[channel],
  );

  return (
    <ScreenBody>
      <Surface>
        <Stack>
          <Display size="lg">{t('notifyPrefs.title')}</Display>
          {result ? <Notice tone={result.tone} title={result.title} body={result.body} /> : null}

          <section aria-labelledby="prefs-matrix" className="flex flex-col gap-2">
            <SectionRule>
              <span id="prefs-matrix">{t('notifyPrefs.matrix.title')}</span>
            </SectionRule>
            {channels.length === 0 ? (
              <p className="text-[13px] text-foam-65">{t('notifyPrefs.noChannels')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {CATEGORIES.map((category) => {
                  const categoryName = t(`notifyPrefs.category.${category}` as CommunityMessageKey);
                  return (
                    <li key={category}>
                      <Panel className="flex flex-col gap-1 p-3">
                        <fieldset>
                          <legend className="text-[14px] font-semibold">{categoryName}</legend>
                          <div className="mt-1 flex flex-wrap gap-x-4">
                            {channels.map((channel) => (
                              <label key={channel} className="flex min-h-11 cursor-pointer items-center gap-2">
                                <input
                                  type="checkbox"
                                  className="h-5 w-5 flex-none accent-[var(--sf-sonar)]"
                                  checked={current.matrix[category][channel]}
                                  aria-label={t('notifyPrefs.toggle', { category: categoryName, channel: channelName(channel) })}
                                  onChange={(event) => toggle(category, channel, event.target.checked)}
                                />
                                <span aria-hidden="true" className="text-[13px]">
                                  {channelName(channel)}
                                </span>
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      </Panel>
                    </li>
                  );
                })}
              </ul>
            )}
            {missingConsent.map((channel) => (
              <p key={channel} className="text-[12px] leading-relaxed text-foam-50">
                {t('notifyPrefs.marketing.consent', { channel: channelName(channel) })}
              </p>
            ))}
          </section>

          <Panel className="flex flex-col gap-1 p-3.5">
            <p className="text-[14px] font-semibold">{t('notifyPrefs.always.title')}</p>
            <p className="text-[13px] leading-relaxed text-foam-65">{t('notifyPrefs.always.body')}</p>
          </Panel>

          <section aria-labelledby="prefs-quiet" className="flex flex-col gap-2">
            <SectionRule>
              <span id="prefs-quiet">{t('notifyPrefs.quiet.title')}</span>
            </SectionRule>
            <p className="text-[13px] leading-relaxed text-foam-80">{t('notifyPrefs.quiet.body')}</p>
            <p className="text-[13px] text-foam-65">
              {data.branchQuietHours
                ? t('notifyPrefs.quiet.branch', { from: data.branchQuietHours.from, to: data.branchQuietHours.to })
                : t('notifyPrefs.quiet.branchNone')}
            </p>
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-5 w-5 flex-none accent-[var(--sf-sonar)]"
                checked={current.quiet !== null}
                onChange={(event) => edit({ ...current, quiet: event.target.checked ? { from: '22:00', to: '07:00' } : null })}
              />
              <span className="text-[13px]">{t('notifyPrefs.quiet.own')}</span>
            </label>
            {current.quiet ? (
              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1.5">
                  <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('notifyPrefs.quiet.from')}</span>
                  <input
                    type="time"
                    className="sf-field min-h-11"
                    value={current.quiet.from}
                    onChange={(event) => current.quiet && edit({ ...current, quiet: { ...current.quiet, from: event.target.value } })}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('notifyPrefs.quiet.to')}</span>
                  <input
                    type="time"
                    className="sf-field min-h-11"
                    value={current.quiet.to}
                    onChange={(event) => current.quiet && edit({ ...current, quiet: { ...current.quiet, to: event.target.value } })}
                  />
                </label>
              </div>
            ) : null}
            {sameTimes ? (
              <p role="alert" className="text-[12px] text-chum">
                {t('notifyPrefs.quiet.same')}
              </p>
            ) : null}
          </section>

          <div>
            <Button variant="cta" disabled={!draft || sameTimes || !online || save.isPending} onClick={() => draft && save.mutate(draft)}>
              {save.isPending ? t('community.saving') : t('notifyPrefs.save')}
            </Button>
          </div>
        </Stack>
      </Surface>
    </ScreenBody>
  );
}
