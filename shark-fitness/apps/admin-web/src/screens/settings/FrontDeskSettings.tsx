import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FrontDeskSettings as FrontDeskSettingsBody, FrontDeskSettingsView } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { Button, Checkbox, Chip, ErrorState, Field, Label, Panel, Skeleton } from '../../ui/console';

/* ============================================================================
   Settings → Doors, guests, clock (S05): the guest and staff-clock policy.

   Every value is the owner's decision (PRD-v3 §13) and starts at "nothing
   required, nothing marked": no waiver, no ID check, lateness not marked,
   clock-in by location off. How many guests a member brings is set per plan
   (access.guestPassesPerMonth), not here. Location clock-in stays off because
   no branch has a stored location yet; the server refuses to turn it on.
   ========================================================================= */

export const FRONT_DESK_SETTINGS_KEY = ['access', 'settings'] as const;

export default function FrontDeskSettings({ canManage }: { canManage: boolean }) {
  const t = useT();
  const title = t('settings.frontDesk.title');
  const query = useQuery({
    queryKey: FRONT_DESK_SETTINGS_KEY,
    queryFn: () => api<FrontDeskSettingsView>('/admin/access/settings'),
    enabled: canManage,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 border-t border-line p-6">
        <Label>{t('settings.frontDesk.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('settings.frontDesk.noPermission.body')}</p>
      </div>
    );
  }
  if (isNotLicensed(query.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 border-t border-line p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'access') })}</p>
      </div>
    );
  }
  return (
    <section aria-label={title} className="border-t border-line">
      {query.isLoading ? (
        <div className="p-3.5" aria-busy="true" aria-label={t('settings.frontDesk.loading')}>
          <Skeleton className="h-24" />
        </div>
      ) : query.error || !query.data ? (
        <ErrorState
          title={t('settings.frontDesk.error')}
          body={query.error instanceof ApiError ? query.error.message : t('settings.frontDesk.failed')}
          {...(query.error instanceof ApiError ? { requestId: query.error.requestId } : {})}
          onRetry={() => void query.refetch()}
          error={query.error}
        />
      ) : (
        <Editor settings={query.data} />
      )}
    </section>
  );
}

function SourceChip({ source }: { source: 'default' | 'tenant' }) {
  const t = useT();
  return (
    <Chip tone={source === 'tenant' ? 'accent' : 'neutral'}>
      {source === 'tenant' ? t('settings.frontDesk.source.tenant') : t('settings.frontDesk.source.default')}
    </Chip>
  );
}

function Editor({ settings }: { settings: FrontDeskSettingsView }) {
  const t = useT();
  const client = useQueryClient();
  const [waiver, setWaiver] = useState(settings.guests.waiverRequired);
  const [idCheck, setIdCheck] = useState(settings.guests.idCheckRequired);
  const [late, setLate] = useState(settings.staffClock.lateAfterMinutes === null ? '' : String(settings.staffClock.lateAfterMinutes));
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const lateValue = late.trim() === '' ? null : Number(late.trim());
  const lateValid = lateValue === null || (Number.isInteger(lateValue) && lateValue >= 0 && lateValue <= 240);

  const save = useMutation({
    mutationFn: () => {
      const body: FrontDeskSettingsBody = {
        guests: { waiverRequired: waiver, idCheckRequired: idCheck },
        staffClock: { lateAfterMinutes: lateValue, geofence: settings.staffClock.geofence },
      };
      return api<FrontDeskSettingsView>('/admin/access/settings', { method: 'PUT', body });
    },
    onSuccess: (next) => {
      setFailure(null);
      setNotice(t('settings.frontDesk.saved'));
      client.setQueryData(FRONT_DESK_SETTINGS_KEY, next);
    },
    onError: (error) => {
      setNotice(null);
      setFailure(error instanceof ApiError ? error.message : t('settings.frontDesk.failed'));
    },
  });

  return (
    <Panel title={t('settings.frontDesk.title')}>
      <form
        className="flex flex-col gap-3 p-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (lateValid) save.mutate();
        }}
      >
        <p className="max-w-[70ch] text-[12px] text-foam-65">{t('settings.frontDesk.intro')}</p>
        <div className="flex items-center gap-2">
          <SourceChip source={settings.source.guests} />
        </div>
        <Checkbox label={t('settings.frontDesk.waiver')} checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
        <Checkbox
          label={t('settings.frontDesk.idCheck')}
          hint={t('settings.frontDesk.idCheckHint')}
          checked={idCheck}
          onChange={(e) => setIdCheck(e.target.checked)}
        />
        <div className="flex items-center gap-2">
          <SourceChip source={settings.source.staffClock} />
        </div>
        <Field
          label={t('settings.frontDesk.late')}
          hint={t('settings.frontDesk.lateHint')}
          inputMode="numeric"
          value={late}
          maxLength={3}
          className="max-w-[320px]"
          error={lateValid ? undefined : t('settings.frontDesk.lateProblem')}
          onChange={(e) => setLate(e.target.value)}
        />
        <p className="max-w-[70ch] text-[12px] text-foam-45">{t('settings.frontDesk.geofence')}</p>
        <div>
          <Button type="submit" variant="cta" disabled={!lateValid} pending={save.isPending}>
            {t('settings.frontDesk.save')}
          </Button>
        </div>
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
      </form>
    </Panel>
  );
}
