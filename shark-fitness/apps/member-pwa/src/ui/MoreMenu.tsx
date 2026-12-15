import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { promptInstall, useInstallOption } from '../lib/install';
import { Chip, SectionRule, cx } from './primitives';
import { IosInstallSheet } from './Install';
import { useT } from '../lib/i18n';
import { useRouteLicensed } from '../lib/modules';

const row =
  'flex min-h-[56px] w-full cursor-pointer items-center gap-3 border-b border-line px-4 text-left last:border-b-0 hover:bg-wash-sonar-soft';

function RowText({ title, hint }: { title: string; hint: string }) {
  return (
    <span className="min-w-0 flex-1 py-2.5">
      <span className="block text-[14px]">{title}</span>
      <span className="mt-0.5 block text-[12px] leading-snug text-foam-50">{hint}</span>
    </span>
  );
}

const Arrow = () => (
  <span aria-hidden="true" className="font-display text-[16px] leading-none text-foam-35">
    ›
  </span>
);

function LinkRow({ to, title, hint }: { to: '/billing' | '/library' | '/messages' | '/help' | '/pt'; title: string; hint: string }) {
  // An area the gym has not bought is not offered (S03).
  const licensed = useRouteLicensed();
  if (!licensed(to)) return null;
  return (
    <Link to={to} className={row}>
      <RowText title={title} hint={hint} />
      <Arrow />
    </Link>
  );
}

function ButtonRow({ title, hint, onClick, trailing }: { title: string; hint: string; onClick?: () => void; trailing?: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} className={cx(row, !onClick && 'cursor-default hover:bg-transparent')}>
      <RowText title={title} hint={hint} />
      {trailing ?? <Arrow />}
    </button>
  );
}

/**
 * Everything that is not a tab, two taps from Home at most (Home → Profile →
 * here): billing, the exercise library, messages, installing the app, help.
 */
export function MoreMenu() {
  const install = useInstallOption();
  const [iosSheet, setIosSheet] = useState(false);
  const [manualHint, setManualHint] = useState(false);
  const t = useT();

  return (
    <div>
      <SectionRule>{t('more.title')}</SectionRule>
      <nav aria-label={t('more.title')} className="border border-line">
        <LinkRow to="/billing" title={t('more.billing.title')} hint={t('more.billing.hint')} />
        <LinkRow to="/pt" title={t('more.pt.title')} hint={t('more.pt.hint')} />
        <LinkRow to="/library" title={t('more.library.title')} hint={t('more.library.hint')} />
        <LinkRow to="/messages" title={t('more.messages.title')} hint={t('more.messages.hint')} />
        {install === 'installed' ? (
          <ButtonRow
            title={t('more.install.title')}
            hint={t('more.install.hintInstalled')}
            trailing={<Chip tone="good">{t('more.install.installed')}</Chip>}
          />
        ) : (
          <ButtonRow
            title={t('more.install.title')}
            hint={manualHint ? t('more.install.hintManual') : t('more.install.hint')}
            onClick={() => {
              if (install === 'prompt') void promptInstall();
              else if (install === 'ios') setIosSheet(true);
              else setManualHint(true);
            }}
          />
        )}
        <LinkRow to="/help" title={t('more.help.title')} hint={t('more.help.hint')} />
      </nav>
      {iosSheet ? <IosInstallSheet onClose={() => setIosSheet(false)} /> : null}
    </div>
  );
}
