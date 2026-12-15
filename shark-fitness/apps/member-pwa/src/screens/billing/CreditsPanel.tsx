import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CreditAccount, CreditPackOffer } from '@shark/contracts';
import { formatCalendarDate } from '../../lib/format';
import { api, ApiError, idempotencyKey } from '../../lib/api';
import type { CheckoutTarget } from '../../lib/checkout';
import { Sheet } from '../../ui/Sheet';
import { Button, Chip, Display, Label, Metric, Panel, Seam, SeamCell, SectionRule, type Tone } from '../../ui/primitives';
import { useBillingT } from './copy';

/**
 * Credits on the member's Billing screen (decision 11, PF-CAT-004/005).
 *
 * Money copy is plain: what you have, when it runs out, what a pack costs,
 * what happens to it if you ask for a refund. Buying raises an invoice; the
 * credits appear when it is paid (online now, or at reception).
 */

const PACK_TONE: Record<string, Tone> = {
  pending_payment: 'warn',
  active: 'good',
  partially_refunded: 'neutral',
  refunded: 'neutral',
  void: 'neutral',
};

function dateLabel(iso: string): string {
  return formatCalendarDate(iso);
}

interface PurchaseResult {
  invoiceId: string;
  payOnline: boolean;
  creditsAllocated: boolean;
  message: string;
}

export function CreditsPanel({ credits, online, busy, pay }: {
  credits: CreditAccount;
  online: boolean;
  busy: boolean;
  pay: (target: CheckoutTarget) => void;
}) {
  const queryClient = useQueryClient();
  const t = useBillingT();
  const [buying, setBuying] = useState<CreditPackOffer | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // One key per pack the member is deciding on, so a double tap or a retry
  // after a dropped connection is the same purchase, not a second one.
  const keys = useRef(new Map<string, string>());

  const purchase = useMutation({
    mutationFn: (offer: CreditPackOffer) => {
      const key = keys.current.get(offer.productId) ?? idempotencyKey('pack', offer.productId);
      keys.current.set(offer.productId, key);
      return api<PurchaseResult>('/member/billing/credit-packs', { method: 'POST', body: { productId: offer.productId }, idempotencyKey: key });
    },
    onMutate: () => {
      setNotice(null);
      setFailure(null);
    },
    onSuccess: (result, offer) => {
      keys.current.delete(offer.productId);
      setBuying(null);
      setNotice(result.message);
      void queryClient.invalidateQueries({ queryKey: ['billing'] });
      if (result.payOnline) pay({ kind: 'invoice', invoiceId: result.invoiceId, label: offer.name });
    },
    onError: (error) => setFailure(error instanceof ApiError ? error.message : t('billing.credits.failed')),
  });

  const offers = credits.offers ?? [];
  const packs = credits.packs ?? [];

  return (
    <>
      <SectionRule>{t('billing.credits.title')}</SectionRule>
      <Seam>
        {credits.balances.map((balance) => (
          <SeamCell key={balance.kind} className="flex-1">
            <Label>{t('billing.credits.kind', { kind: balance.kind })}</Label>
            <div className="mt-1">
              <Metric value={String(balance.usableUnits ?? 0)} size="lg" />
            </div>
            <p className="mt-1 text-[12px] leading-snug text-foam-65">
              {balance.nextExpiry
                ? t('billing.credits.expires', { count: balance.nextExpiry.units, date: dateLabel(balance.nextExpiry.on) })
                : (balance.usableUnits ?? 0) > 0
                  ? t('billing.credits.noExpiry')
                  : t('billing.credits.none')}
            </p>
            {balance.warning ? (
              <p role="alert" className="mt-1 text-[12px] leading-snug text-flare">
                {balance.warning}
              </p>
            ) : null}
          </SeamCell>
        ))}
      </Seam>
      <p className="text-[12px] leading-relaxed text-foam-65">
        {t('billing.credits.rules')}
      </p>

      {notice ? (
        <Panel tone="good" className="p-3" role="status">
          <p className="text-[13px] leading-relaxed">{notice}</p>
        </Panel>
      ) : null}
      {failure ? (
        <Panel tone="bad" className="p-3" role="alert">
          <p className="text-[13px] leading-relaxed">{failure}</p>
        </Panel>
      ) : null}

      {packs.length > 0 ? (
        <Seam direction="col">
          {packs.map((pack) => {
            const state = { label: t('billing.credits.packState', { state: pack.state }), tone: PACK_TONE[pack.state] ?? ('neutral' as Tone) };
            return (
              <SeamCell key={pack.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px]">{pack.productName}</div>
                    <div className="mt-0.5 text-[12px] text-foam-65">
                      {pack.state === 'pending_payment'
                        ? t('billing.credits.pending', { number: pack.invoiceNumber, units: pack.units })
                        : pack.expiresOn
                          ? t(pack.expired ? 'billing.credits.leftExpired' : 'billing.credits.leftExpires', {
                              remaining: pack.remaining,
                              units: pack.units,
                              date: dateLabel(pack.expiresOn),
                            })
                          : t('billing.credits.left', { remaining: pack.remaining, units: pack.units })}
                    </div>
                  </div>
                  <Chip tone={state.tone}>{state.label}</Chip>
                </div>
                {pack.state === 'pending_payment' && pack.dueMinor > 0 && online ? (
                  <Button
                    variant="cta"
                    size="md"
                    className="mt-2.5"
                    disabled={busy}
                    onClick={() => pay({ kind: 'invoice', invoiceId: pack.invoiceId, label: pack.productName })}
                  >
                    {t('billing.credits.payNow', { amount: pack.priceLabel })}
                  </Button>
                ) : null}
              </SeamCell>
            );
          })}
        </Seam>
      ) : null}

      {offers.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Label>{t('billing.credits.buy')}</Label>
          <Seam direction="col">
            {offers.map((offer) => (
              <SeamCell key={offer.productId}>
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[14px]">{offer.name}</div>
                    <div className="mt-0.5 text-[12px] text-foam-65">
                      {t('billing.credits.offer', { units: offer.units, kind: offer.kind, price: offer.perCreditLabel, days: offer.validDays })}
                    </div>
                  </div>
                  <Button variant="outline" size="md" disabled={busy || purchase.isPending} onClick={() => setBuying(offer)} aria-label={t('billing.credits.buyLabel', { name: offer.name, amount: offer.totalLabel })}>
                    {offer.totalLabel}
                  </Button>
                </div>
              </SeamCell>
            ))}
          </Seam>
        </div>
      ) : (
        <p className="text-[12px] text-foam-65">{credits.saleUnavailableReason || t('billing.credits.noneOnSale')}</p>
      )}

      <details className="text-[13px]">
        <summary className="flex min-h-11 cursor-pointer items-center underline">{t('billing.credits.history')}</summary>
        <p className="my-2 text-[12px] text-foam-65">{credits.historyNotice}</p>
        {credits.entries.length ? (
          <ul className="flex flex-col gap-2.5">
            {credits.entries.map((entry) => (
              <li key={entry.id} className="border-b border-line-10 pb-2 last:border-b-0">
                <p>
                  <span className="font-display tabular-nums">{entry.delta > 0 ? `+${entry.delta}` : entry.delta}</span>{' '}
                  {t('billing.credits.entryKind', { kind: entry.kind })} · {entry.reason}
                </p>
                <p className="text-[12px] text-foam-65">
                  {dateLabel(entry.createdAt.slice(0, 10))}
                  {entry.expiresOn
                    ? ` · ${t(entry.expired ? 'billing.credits.entryExpired' : 'billing.credits.entryExpires', { date: dateLabel(entry.expiresOn) })}`
                    : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t('billing.credits.noActivity')}</p>
        )}
      </details>

      {buying ? (
        <Sheet label={t('billing.credits.sheet', { name: buying.name })} onClose={() => (purchase.isPending ? undefined : setBuying(null))}>
          <Display size="sm" as="h2">
            {t('billing.credits.sheetTitle', { name: buying.name })}
          </Display>
          <Panel className="mt-3 p-3">
            <Label>{t('billing.credits.total')}</Label>
            <div className="mt-1">
              <Metric value={buying.totalLabel} size="md" />
            </div>
            <p className="mt-2 text-[12px] leading-relaxed text-foam-65">
              {t('billing.credits.what', { units: buying.units, kind: buying.kind, days: buying.validDays })}{' '}
              {online ? t('billing.credits.payOnline') : t('billing.credits.payDesk')}
            </p>
            <p className="mt-2 text-[12px] leading-relaxed text-foam-65">
              {t('billing.credits.refunds', { price: buying.perCreditLabel })}
            </p>
          </Panel>
          <div className="mt-3.5 flex gap-2.5">
            <Button variant="cta" size="lg" className="flex-1" disabled={purchase.isPending} onClick={() => purchase.mutate(buying)}>
              {purchase.isPending
                ? t('billing.credits.raising')
                : online
                  ? t('billing.credits.continue', { amount: buying.totalLabel })
                  : t('billing.credits.raise')}
            </Button>
            <Button variant="outline" size="lg" disabled={purchase.isPending} onClick={() => setBuying(null)}>
              {t('billing.plans.notNow')}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
