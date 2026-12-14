import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { KioskUnlockResult } from '@shark/contracts';
import { ApiError, api, auth } from '../../lib/api';
import { clearDeskData } from '../../lib/desk-outbox';
import { useT } from '../../lib/i18n';
import { storeKiosk } from '../../lib/kiosk';
import { clearOfflineBoot } from '../../lib/offline-boot';
import { Button, Panel, SelectField } from '../../ui/console';

/**
 * Start a self-scan kiosk on this device (S05). Managers and owners hold
 * `attendance.kiosk`; the server also asks for a recent password check (the
 * console's step-up dialog) and ends this console session, so the device
 * keeps only the kiosk's own narrow credential. The saved member list is
 * forgotten first: a kiosk is a public screen.
 */

/** Where the kiosk opens. A full reload, so nothing of the console stays in memory. */
export const KIOSK_PATH = `${import.meta.env.BASE_URL ?? '/admin/'}kiosk`;

export function KioskLaunch({
  branches,
  defaultBranchId,
  online,
}: {
  branches: Array<{ branchId: string; branchName: string }>;
  defaultBranchId: string | null;
  online: boolean;
}) {
  const t = useT();
  const [branchId, setBranchId] = useState(defaultBranchId ?? branches[0]?.branchId ?? '');
  const chosen = defaultBranchId ?? branchId;

  const unlock = useMutation({
    mutationFn: () => api<KioskUnlockResult>('/admin/attendance/kiosk/unlock', { method: 'POST', body: { branchId: chosen }, branchId: chosen }),
    onSuccess: async (result) => {
      storeKiosk(result);
      auth.clear();
      clearOfflineBoot();
      await clearDeskData().catch(() => undefined);
      window.location.assign(KIOSK_PATH);
    },
  });

  return (
    <Panel title={t('desk.kiosk.title')} className="border-b border-line">
      <div className="flex flex-col gap-3 p-3.5">
        <p className="max-w-[70ch] text-[12px] leading-relaxed text-foam-65">{t('desk.kiosk.body')}</p>
        <div className="flex flex-wrap items-end gap-3">
          {defaultBranchId === null && branches.length > 1 ? (
            <SelectField
              label={t('desk.kiosk.branch')}
              value={chosen}
              onChange={(e) => setBranchId(e.target.value)}
              options={branches.map((b) => ({ value: b.branchId, label: b.branchName }))}
              className="w-[220px]"
            />
          ) : null}
          <Button
            variant="outline"
            disabled={!online || !chosen}
            pending={unlock.isPending}
            pendingLabel={t('desk.kiosk.starting')}
            onClick={() => unlock.mutate()}
          >
            {t('desk.kiosk.start')}
          </Button>
        </div>
        {!online ? <p className="text-[11px] text-foam-45">{t('desk.kiosk.offline')}</p> : null}
        {unlock.error ? (
          <p role="alert" className="text-[12px] text-chum">
            {unlock.error instanceof ApiError ? unlock.error.message : t('desk.kiosk.failed')}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
