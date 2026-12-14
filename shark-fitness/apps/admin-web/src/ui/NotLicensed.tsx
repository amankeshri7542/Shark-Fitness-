import { useLayoutEffect, type ReactNode } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { onModuleNotLicensed } from '../lib/api';
import { moduleLabel, useT } from '../lib/i18n';
import {
  clearLicenceRefusal,
  moduleForConsoleRoute,
  recordLicenceRefusal,
  refusalApplies,
  routeLicensed,
  useLicenceRefusal,
} from '../lib/modules';
import { useViewer } from '../lib/store';
import { Display } from './console';

// Any request the server refuses for a module the gym lacks (lib/api).
onModuleNotLicensed(recordLicenceRefusal);

/**
 * What staff see on an area the gym has not bought: not an error, a plain
 * fact and the way back. Plain copy only: this is a billing surface.
 */
export function NotLicensedState({ module }: { module: string }) {
  const t = useT();
  return (
    <div className="flex h-full min-h-0 flex-col items-start justify-center p-6">
      <section role="status" className="flex w-full max-w-[560px] flex-col items-start gap-3 border border-line bg-panel p-5">
        <Display size="md" as="h1">
          {t('licence.notIncluded.title')}
        </Display>
        <p className="text-[13px] leading-relaxed text-foam-65">
          {t('licence.notIncluded.body', { module: moduleLabel(t, module) })}
        </p>
        <Link to="/" className="sf-cta">
          {t('licence.notIncluded.home')}
        </Link>
      </section>
    </div>
  );
}

/**
 * Wraps the routed console screens. A route the gym is not licensed for (a
 * deep link, an old bookmark, a link in a notification) shows the state
 * instead of the screen, and so does a screen the server refused with
 * MODULE_NOT_LICENSED, for instance because the licence lapsed after sign-in.
 */
export function LicenceGate({ children }: { children: ReactNode }) {
  // The location of the screen being rendered: while a navigation loads, the
  // old screen stays up under the new `location`, and judging it by the new
  // path would let it through (and ask its API again) for a moment.
  const path = useRouterState({ select: (s) => (s.resolvedLocation ?? s.location).pathname });
  const modules = useViewer()?.modules;
  const refusal = useLicenceRefusal((s) => s.refusal);

  // The refusal handler has no router: tell it which screen is showing. A
  // refusal belongs to the screen it happened on, so leaving it forgets it.
  // A layout effect, so the path is current before the new screen's first
  // answer can arrive (a passive effect may run after a fast reply).
  useLayoutEffect(() => {
    useLicenceRefusal.setState({ path });
    if (refusal && refusal.path !== path) clearLicenceRefusal();
  }, [path, refusal]);

  if (!routeLicensed(modules, path)) return <NotLicensedState module={moduleForConsoleRoute(path)} />;
  if (refusal && refusalApplies(refusal, path)) return <NotLicensedState module={refusal.module} />;
  return <>{children}</>;
}
