import { API_ORIGIN } from '../../lib/api';
import { COPY, type CheckoutState, type CheckoutTarget } from '../../lib/checkout';
import { useBillingT } from './copy';
import { Button, Label, LiveDot, Panel } from '../../ui/primitives';

/**
 * Where a payment stands, in plain words (payment is a plain-register surface:
 * docs/DESIGN.md "Voice"). Announced politely as it changes; a failure is
 * announced assertively.
 */
export function CheckoutPanel({ state, onRetry, onClose }: {
  state: Exclude<CheckoutState, { phase: 'idle' }>;
  onRetry: (target: CheckoutTarget) => void;
  onClose: () => void;
}) {
  const t = useBillingT();
  const what = state.target.label;

  if (state.phase === 'opening') {
    return (
      <Panel tone="accent" className="flex items-start gap-3 p-4" role="status" aria-live="polite">
        <LiveDot />
        <div>
          <Label>{t('billing.checkout.opening.title')}</Label>
          <p className="mt-1 text-[13px] leading-relaxed text-foam-80">{t('billing.checkout.opening.body', { what })}</p>
        </div>
      </Panel>
    );
  }

  if (state.phase === 'confirming') {
    return (
      <Panel tone="accent" className="flex items-start gap-3 p-4" role="status" aria-live="polite">
        <LiveDot />
        <div>
          <Label>{t('billing.checkout.confirming.title')}</Label>
          <p className="mt-1 text-[13px] leading-relaxed text-foam-80">
            {t('billing.checkout.confirming.body', { what })}
          </p>
          {state.slow ? (
            <p className="mt-1.5 text-[12px] leading-relaxed text-foam-65">
              {t('billing.checkout.confirming.slow')}
            </p>
          ) : null}
        </div>
      </Panel>
    );
  }

  if (state.phase === 'paid') {
    return (
      <Panel tone="good" className="p-4" role="status" aria-live="polite">
        <div className="flex items-center gap-2 text-kelp">
          <span aria-hidden="true" className="font-display text-[15px]">✓</span>
          <Label className="text-kelp">{t('billing.checkout.paid.title')}</Label>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-foam-80">
          {state.amountLabel
            ? t('billing.checkout.paid.amount', { amount: state.amountLabel, what })
            : t('billing.checkout.paid.active', { what })}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-4 text-[13px]">
          {state.paymentId ? (
            <>
              <a className="underline" href={`${API_ORIGIN}/v1/member/billing/payments/${state.paymentId}/receipt?format=html`} target="_blank" rel="noreferrer">
                {t('billing.checkout.paid.view')}
              </a>
              <a className="underline" href={`${API_ORIGIN}/v1/member/billing/payments/${state.paymentId}/receipt`} download>
                {t('billing.checkout.paid.download')}
              </a>
            </>
          ) : null}
          <Button variant="ghost" size="sm" onClick={onClose}>{t('billing.checkout.done')}</Button>
        </div>
      </Panel>
    );
  }

  if (state.phase === 'review') {
    return (
      <Panel tone="warn" className="p-4" role="status" aria-live="polite">
        <Label className="text-flare">{t('billing.checkout.review.title')}</Label>
        <p className="mt-1.5 text-[13px] leading-relaxed text-foam-80">
          {t('billing.checkout.review.body', { what })}
        </p>
        <Button className="mt-2" variant="ghost" size="sm" onClick={onClose}>{t('billing.checkout.done')}</Button>
      </Panel>
    );
  }

  const dismissed = state.phase === 'dismissed';
  // The app's own reasons are translated; a reason from Razorpay or the server is shown as written (K-70).
  const reasonText = (reason: string): string => {
    const own = (Object.keys(COPY) as Array<keyof typeof COPY>).find((key) => COPY[key] === reason);
    return own ? t(`billing.checkout.reason.${own}`) : reason;
  };
  return (
    <Panel tone={dismissed ? 'plain' : 'bad'} className="p-4" role={dismissed ? 'status' : 'alert'}>
      <div className={dismissed ? 'text-foam' : 'flex items-center gap-2 text-chum'}>
        {dismissed ? null : <span aria-hidden="true" className="font-display text-[15px]">×</span>}
        <Label className={dismissed ? undefined : 'text-chum'}>{dismissed ? t('billing.checkout.dismissed.title') : t('billing.checkout.failed.title')}</Label>
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed text-foam-80">
        {dismissed ? t('billing.checkout.dismissed.body', { what }) : reasonText(state.reason)}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2.5">
        <Button variant="outline" size="sm" onClick={() => onRetry(state.target)}>{t('billing.checkout.retry')}</Button>
        <Button variant="ghost" size="sm" onClick={onClose}>{t('billing.checkout.notNow')}</Button>
      </div>
      {dismissed ? null : <p className="mt-2 text-[12px] text-foam-65">{t('billing.checkout.atDesk')}</p>}
    </Panel>
  );
}
