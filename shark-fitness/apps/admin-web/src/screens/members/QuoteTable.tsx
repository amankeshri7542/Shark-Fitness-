import type { ChangeQuote } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { useT } from '../../lib/i18n';

/** The figures of a transfer or plan-change quote, as the server worked them out. */
export function QuoteTable({ quote, title }: { quote: ChangeQuote; title: string }) {
  const t = useT();
  const money = (minor: number): string => formatMoney(minor, quote.currency);
  const rows: Array<[string, string]> = [
    [t('membershipActions.quote.daysLeft'), t('membershipActions.quote.days', { count: quote.daysRemaining })],
    [t('membershipActions.quote.endsOn'), quote.endsOn ? formatCalendarDate(quote.endsOn) : t('membershipActions.quote.noEnd')],
    [t('membershipActions.quote.charge'), quote.chargeMinor > 0 ? money(quote.chargeMinor) : t('membershipActions.quote.none')],
    [t('membershipActions.quote.credit'), quote.creditMinor > 0 ? money(quote.creditMinor) : t('membershipActions.quote.none')],
    [t('membershipActions.quote.fee'), quote.feeMinor > 0 ? money(quote.feeMinor) : t('membershipActions.quote.none')],
    [t('membershipActions.quote.invoice'), money(quote.invoiceTotalMinor)],
    [t('membershipActions.quote.creditNote'), money(quote.creditNoteTotalMinor)],
  ];
  return (
    <section aria-label={title} className="border border-line">
      <h3 className="border-b border-line px-3 py-2 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{title}</h3>
      <dl className="flex flex-col divide-y divide-line text-[12px]">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 px-3 py-1.5">
            <dt className="text-foam-65">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
