import { Link } from '@tanstack/react-router';
import { usePtT } from '../../lib/i18n-pt';
import { useRouteLicensed } from '../../lib/modules';

/**
 * The way into personal training (S07, K-66) from Train and Book. Not shown
 * when the gym does not hold the PT licence, like a tab for an area the gym
 * has not bought.
 */
export function PtLink() {
  const t = usePtT();
  const licensed = useRouteLicensed()('/pt');
  if (!licensed) return null;
  return (
    <Link
      to="/pt"
      className="flex min-h-11 items-center gap-3 border border-line px-3.5 py-2.5 transition-colors hover:border-sonar"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-utility text-[13px] font-semibold uppercase tracking-[0.1em]">{t('pt.link.title')}</span>
        <span className="block text-[12px] text-foam-50">{t('pt.link.hint')}</span>
      </span>
      <span aria-hidden="true" className="font-display text-[15px] text-sonar">
        →
      </span>
    </Link>
  );
}
