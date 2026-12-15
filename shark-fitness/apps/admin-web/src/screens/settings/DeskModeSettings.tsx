import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeskModeSettings as DeskModeSettingsBody, DeskModeSettingsView } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { Button, Checkbox, Chip, ErrorState, Label, Panel, SelectField, Skeleton } from '../../ui/console';

/* ============================================================================
   Settings → Front desk (S05): the offline desk and the self-scan kiosk.

   Each is the owner's decision (PRD-v3 §13), so only `settings.manage`
   changes them, and each starts at the safest choice: nobody is let in on a
   saved pass while offline, offline attempts are checked only for the
   branch's current day, the kiosk scans passes only, and a refused member is
   asked to see the front desk without a reason. Saved in tenants.policy; the
   server checks the same bounds again.
   ========================================================================= */

export const DESK_SETTINGS_KEY = ['settings', 'desk'] as const;

/** The longest offline window the server accepts (DESK_OFFLINE_MAX_AGE_HOURS). */
const WINDOW_HOURS = [1, 2, 4, 8, 12, 24, 48, 72] as const;

export default function DeskModeSettings({ canManage }: { canManage: boolean }) {
  const t = useT();
  const title = t('settings.desk.title');
  const query = useQuery({
    queryKey: DESK_SETTINGS_KEY,
    queryFn: () => api<DeskModeSettingsView>('/admin/attendance/desk-settings'),
    enabled: canManage,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 border-t border-line p-6">
        <Label>{t('settings.desk.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('settings.desk.noPermission.body')}</p>
      </div>
    );
  }
  if (isNotLicensed(query.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 border-t border-line p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="max-w-[60ch] text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'access') })}</p>
      </div>
    );
  }
  return (
    <section aria-label={title} className="border-t border-line">
      {query.isLoading ? (
        <div className="p-3.5" aria-busy="true" aria-label={t('settings.desk.loading')}>
          <Skeleton className="h-24" />
        </div>
      ) : query.error || !query.data ? (
        <ErrorState
          title={t('settings.desk.error.title')}
          body={t('settings.desk.error.body')}
          {...(query.error instanceof ApiError ? { requestId: query.error.requestId } : {})}
          onRetry={() => void query.refetch()}
          error={query.error}
        />
      ) : (
        <DeskEditor settings={query.data} />
      )}
    </section>
  );
}

function SourceChip({ source }: { source: 'default' | 'tenant' }) {
  const t = useT();
  return <Chip tone={source === 'tenant' ? 'accent' : 'neutral'}>{source === 'tenant' ? t('settings.desk.source.tenant') : t('settings.desk.source.default')}</Chip>;
}

function DeskEditor({ settings }: { settings: DeskModeSettingsView }) {
  const t = useT();
  const client = useQueryClient();
  const [admit, setAdmit] = useState(settings.offline.admitOnCachedPass);
  const [ageWindow, setAgeWindow] = useState(settings.offline.maxCaptureAgeHours === null ? 'today' : String(settings.offline.maxCaptureAgeHours));
  const [selfSearch, setSelfSearch] = useState(settings.kiosk.selfSearch);
  const [showReason, setShowReason] = useState(settings.kiosk.showRefusalReason);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const body: DeskModeSettingsBody = {
    offline: { admitOnCachedPass: admit, maxCaptureAgeHours: ageWindow === 'today' ? null : Number(ageWindow) },
    kiosk: { selfSearch, showRefusalReason: showReason },
  };
  const unchanged =
    body.offline.admitOnCachedPass === settings.offline.admitOnCachedPass &&
    body.offline.maxCaptureAgeHours === settings.offline.maxCaptureAgeHours &&
    body.kiosk.selfSearch === settings.kiosk.selfSearch &&
    body.kiosk.showRefusalReason === settings.kiosk.showRefusalReason;

  const save = useMutation({
    mutationFn: () => api<DeskModeSettingsView>('/admin/attendance/desk-settings', { method: 'PUT', body }),
    onSuccess: (saved) => {
      setFailure(null);
      setNotice(t('settings.desk.saved'));
      client.setQueryData(DESK_SETTINGS_KEY, saved);
    },
    onError: () => {
      setNotice(null);
      setFailure(t('settings.desk.saveFailed'));
    },
  });

  const windowOptions = [
    { value: 'today', label: t('settings.desk.window.today') },
    ...WINDOW_HOURS.map((hours) => ({ value: String(hours), label: t('settings.desk.window.hours', { hours }) })),
  ];

  return (
    <Panel title={t('settings.desk.title')} action={<SourceChip source={settings.source.offline === 'tenant' || settings.source.kiosk === 'tenant' ? 'tenant' : 'default'} />}>
      <form
        className="flex flex-col gap-4 p-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!unchanged) save.mutate();
        }}
      >
        <p className="max-w-[70ch] text-[12px] leading-relaxed text-foam-65">{t('settings.desk.intro')}</p>
        <Checkbox
          label={t('settings.desk.admitOnCachedPass')}
          hint={t('settings.desk.admitOnCachedPassHint')}
          checked={admit}
          onChange={(e) => setAdmit(e.target.checked)}
        />
        <SelectField
          label={t('settings.desk.window')}
          hint={t('settings.desk.windowHint')}
          value={ageWindow}
          onChange={(e) => setAgeWindow(e.target.value)}
          options={windowOptions}
          className="w-[320px]"
        />
        <Checkbox
          label={t('settings.desk.selfSearch')}
          hint={t('settings.desk.selfSearchHint')}
          checked={selfSearch}
          onChange={(e) => setSelfSearch(e.target.checked)}
        />
        <Checkbox
          label={t('settings.desk.showRefusalReason')}
          hint={t('settings.desk.showRefusalReasonHint')}
          checked={showReason}
          onChange={(e) => setShowReason(e.target.checked)}
        />
        {notice ? (
          <p role="status" className="text-[12px] text-kelp">
            {notice}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-[12px] text-chum">
            {failure}
          </p>
        ) : null}
        <div>
          <Button type="submit" variant="cta" disabled={unchanged} pending={save.isPending}>
            {t('settings.desk.save')}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
