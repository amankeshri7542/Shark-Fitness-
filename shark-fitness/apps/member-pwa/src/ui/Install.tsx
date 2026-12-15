import { useState } from 'react';
import {
  dismissInstallBanner,
  installBannerDismissed,
  promptInstall,
  shouldOfferInstallBanner,
  useInstallOption,
  visitCount,
} from '../lib/install';
import { Button, Label } from './primitives';
import { Sheet } from './Sheet';
import { screenCatalogue, withBold } from '../lib/i18n-screen';
import { installEn } from '../i18n/en-install';
import { installHi } from '../i18n/hi-install';

const useInstallT = screenCatalogue(installEn, { hi: installHi });

/** A sentence with the button names in bold. */
function Steps({ text }: { text: string }) {
  return (
    <span>
      {withBold(text).map((part, i) => (typeof part === 'string' ? part : <strong key={i}>{part.bold}</strong>))}
    </span>
  );
}

/** How to add the app on iOS, where there is no install button to press. */
export function IosInstallSheet({ onClose }: { onClose: () => void }) {
  const t = useInstallT();
  return (
    <Sheet title={t('install.ios.title')} onClose={onClose}>
      <ol className="flex flex-col gap-3 text-[14px] leading-relaxed">
        <li className="flex gap-3">
          <span className="font-display text-[18px] leading-none text-sonar">1</span>
          <Steps text={t('install.ios.step1')} />
        </li>
        <li className="flex gap-3">
          <span className="font-display text-[18px] leading-none text-sonar">2</span>
          <Steps text={t('install.ios.step2')} />
        </li>
        <li className="flex gap-3">
          <span className="font-display text-[18px] leading-none text-sonar">3</span>
          <span>{t('install.ios.step3')}</span>
        </li>
      </ol>
      <p className="mt-4 text-[12px] leading-relaxed text-foam-50">
        {t('install.ios.note')}
      </p>
    </Sheet>
  );
}

/**
 * One-time offer to install, from the second visit on. Dismissed for good with
 * one tap; installing hides it too.
 */
export function InstallBanner() {
  const option = useInstallOption();
  const t = useInstallT();
  const [dismissed, setDismissed] = useState(installBannerDismissed);
  const [showIos, setShowIos] = useState(false);
  if (!shouldOfferInstallBanner(visitCount(), option, dismissed) && !showIos) return null;

  const close = (): void => {
    dismissInstallBanner();
    setDismissed(true);
  };

  return (
    <>
      {!dismissed ? (
        <div data-testid="install-banner" className="flex items-center gap-3 border border-line-accent bg-wash-sonar p-3.5">
          <div className="min-w-0 flex-1">
            <Label className="text-sonar">{t('install.banner.title')}</Label>
            <p className="mt-1 text-[13px] leading-snug text-foam-80">{t('install.banner.body')}</p>
          </div>
          <Button
            variant="cta"
            size="md"
            onClick={() => {
              if (option === 'ios') setShowIos(true);
              else void promptInstall().finally(close);
            }}
          >
            {t('install.banner.install')}
          </Button>
          <button
            type="button"
            onClick={close}
            aria-label={t('install.banner.notNow')}
            className="grid h-11 w-11 flex-none cursor-pointer place-items-center text-foam-50 hover:text-foam"
          >
            <span aria-hidden="true" className="font-display text-[16px] leading-none">
              ×
            </span>
          </button>
        </div>
      ) : null}
      {showIos ? (
        <IosInstallSheet
          onClose={() => {
            setShowIos(false);
            close();
          }}
        />
      ) : null}
    </>
  );
}
