import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../lib/api';
import { disablePush, enablePush, fetchPushConfig, pushSupported, thisDeviceSubscription } from '../lib/push';
import { ownerOf } from '../lib/persisted-cache';
import { useViewer } from '../lib/store';
import { Button, Chip, Panel, SectionRule } from './primitives';
import { screenCatalogue } from '../lib/i18n-screen';
import { profileEn } from '../i18n/en-profile';
import { profileHi } from '../i18n/hi-profile';

const useProfileT = screenCatalogue(profileEn, { hi: profileHi });

/**
 * Phone notifications (PF-COMM-002). Plain register: this is a permission
 * and privacy surface.
 *
 * The browser's permission prompt is only shown after the member has read why
 * we ask and tapped "Allow notifications". Nothing here renders when the
 * gym's server has push switched off or the browser cannot do push.
 */
export function PushSettings() {
  const viewer = useViewer();
  const queryClient = useQueryClient();
  const [rationale, setRationale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const supported = pushSupported();
  const t = useProfileT();

  const config = useQuery({
    queryKey: ['push-config'],
    queryFn: fetchPushConfig,
    enabled: supported && Boolean(viewer),
    staleTime: 5 * 60_000,
  });

  if (!viewer || !supported || !config.data?.available || !config.data.publicKey) return null;
  const owner = ownerOf(viewer);
  const deviceId = thisDeviceSubscription(owner);
  const enabledHere = Boolean(deviceId && config.data.items.some((item) => item.id === deviceId));
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      await queryClient.invalidateQueries({ queryKey: ['push-config'] });
      await queryClient.invalidateQueries({ queryKey: ['consents'] });
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : t('profile.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="push-settings">
      <SectionRule>{t('push.title')}</SectionRule>
      <Panel className="flex flex-col gap-3 p-4">
        {enabledHere ? (
          <>
            <div className="flex items-center gap-2">
              <Chip tone="good">{t('push.on')}</Chip>
            </div>
            <p className="text-[13px] leading-relaxed text-foam-65">{t('push.onBody')}</p>
            <Button variant="outline" disabled={busy} onClick={() => void run(() => disablePush(owner))}>
              {t('push.turnOff')}
            </Button>
          </>
        ) : blocked ? (
          <p className="text-[13px] leading-relaxed text-foam-65">{t('push.blocked')}</p>
        ) : rationale ? (
          <>
            <p className="text-[14px] leading-relaxed">{t('push.why')}</p>
            <ul className="flex list-none flex-col gap-1.5 text-[13px] leading-relaxed text-foam-80">
              <li>{t('push.why.class')}</li>
              <li>{t('push.why.booking')}</li>
              <li>{t('push.why.message')}</li>
              <li>{t('push.why.payment')}</li>
            </ul>
            <p className="text-[12px] leading-relaxed text-foam-50">{t('push.privacy')}</p>
            <div className="flex flex-wrap gap-2.5">
              <Button
                variant="cta"
                className="flex-1"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const result = await enablePush(owner, config.data!.publicKey!);
                    if (result === 'denied') setProblem(t('push.denied'));
                    setRationale(false);
                  })
                }
              >
                {t('push.allow')}
              </Button>
              <Button variant="ghost" onClick={() => setRationale(false)}>
                {t('push.notNow')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="text-[13px] leading-relaxed text-foam-65">{t('push.offer')}</p>
            <Button variant="outline" onClick={() => setRationale(true)}>
              {t('push.turnOn')}
            </Button>
          </>
        )}
        {problem ? (
          <p role="alert" className="text-[12px] text-chum">
            {problem}
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
