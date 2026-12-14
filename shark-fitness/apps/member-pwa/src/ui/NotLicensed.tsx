import { useEffect, type ReactNode } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { onModuleNotLicensed } from '../lib/api';
import { appPath } from '../lib/paths';
import { useT } from '../lib/i18n';
import { clearLicenceRefusal, recordLicenceRefusal, refusalApplies, routeLicensed, useLicenceRefusal } from '../lib/modules';
import { useViewer } from '../lib/store';
import { Display } from './primitives';

// Any request the server refuses for a module the gym lacks (lib/api).
onModuleNotLicensed(recordLicenceRefusal);

/**
 * What a member sees on an area their gym has not bought: not an error, just
 * a plain fact and the way back. Same card as the recovery screen
 * (ui/ErrorBoundary), without the alarm.
 */
export function NotLicensedState({ fullPage = false }: { fullPage?: boolean }) {
  const t = useT();
  const card = (
    <section role="status" className="flex w-full flex-col items-start gap-4 border border-line bg-panel p-5">
      <Display size="md" as="h1">
        {t('licence.notIncluded.title')}
      </Display>
      <p className="text-[15px] leading-relaxed text-foam-65">{t('licence.notIncluded.body')}</p>
      <Link to="/" className="sf-cta w-full">
        {t('licence.notIncluded.home')}
      </Link>
    </section>
  );

  // fullPage: the pass and the workout logger have no app chrome around them.
  return (
    <div className={fullPage ? 'grid min-h-dvh place-items-center px-5' : 'flex flex-1 flex-col justify-center px-5 py-10'}>
      {card}
    </div>
  );
}

/**
 * Wraps the routed screens. A route the gym is not licensed for (a deep link,
 * an old bookmark, a notification) shows the state instead of the screen, and
 * so does a screen the server refused with MODULE_NOT_LICENSED.
 */
export function LicenceGate({ children, fullPage = false }: { children: ReactNode; fullPage?: boolean }) {
  const path = appPath(useRouterState({ select: (s) => s.location.pathname }));
  const modules = useViewer()?.modules;
  const refusal = useLicenceRefusal((s) => s.refusal);

  // A refusal belongs to the screen it happened on: leaving it forgets it.
  useEffect(() => {
    if (refusal && refusal.path !== path) clearLicenceRefusal();
  }, [path, refusal]);

  if (!routeLicensed(modules, path) || refusalApplies(refusal, path)) return <NotLicensedState fullPage={fullPage} />;
  return <>{children}</>;
}
