import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { CreditAccount } from '@shark/contracts';
import { api, API_ORIGIN } from '../lib/api';
import { useT } from '../lib/i18n';
import { useCheckout } from '../lib/checkout';
import { ScreenBody, Stack } from '../ui/shell';
import { Button, Chip, Display, EmptyState, ErrorState, Label, Metric, Panel, Seam, SeamCell, SectionRule, Skeleton, type Tone } from '../ui/primitives';
import { CheckoutPanel } from './billing/CheckoutPanel';
import { PlanSheet } from './billing/PlanSheet';
import { CreditsPanel } from './billing/CreditsPanel';
import { useBillingT } from './billing/copy';

interface BillingPayload {
  /** Absent or unavailable: no payment provider, members pay at reception. */
  onlinePayment?: { available: boolean; provider: string | null; testMode: boolean };
  credits?: CreditAccount;
  receipts?: Array<{ id: string; amountLabel: string; method: string; settledAt: string }>;
  outstandingMinor: number;
  outstandingLabel: string;
  membership: {
    id: string;
    productName: string;
    state: string;
    endsOn: string | null;
    autoRenew: boolean;
    priceLabel: string;
  } | null;
  invoices: Array<{
    id: string;
    number: string;
    state: string;
    issuedOn: string;
    dueOn: string;
    totalLabel: string;
    dueMinor: number;
    dueLabel: string;
    payable: boolean;
    /** "Tax invoice" when raised under a valid GSTIN, else "Invoice". */
    document?: { kind: 'gst_tax_invoice' | 'invoice'; title: string };
  }>;
}

const STATE_TONE: Record<string, Tone> = {
  open: 'accent',
  partially_paid: 'warn',
  paid: 'good',
  overdue: 'bad',
  void: 'neutral',
  partially_refunded: 'warn',
  refunded: 'neutral',
};

const MEMBERSHIP_TONE: Record<string, Tone> = {
  active: 'good',
  grace: 'warn',
  pending_payment: 'warn',
  frozen: 'neutral',
  expired: 'bad',
  suspended: 'bad',
};

function requestedPlanFromUrl(): string | null {
  const plan = new URLSearchParams(window.location.search).get('plan');
  return plan && /^[A-Za-z0-9_-]{1,64}$/.test(plan) ? plan : null;
}

const CHANGEABLE = new Set(['active', 'grace', 'frozen']);

/** S04: pause days, moving branch and credit notes, each on its own screen. */
function MembershipChanges() {
  const t = useT();
  const rows = [
    { to: '/billing/pause', title: t('membership.links.pause'), hint: t('membership.links.pauseHint') },
    { to: '/billing/transfer', title: t('membership.links.transfer'), hint: t('membership.links.transferHint') },
    { to: '/billing/credit-notes', title: t('membership.links.creditNotes'), hint: t('membership.links.creditNotesHint') },
    { to: '/billing/family', title: t('membership.links.family'), hint: t('membership.links.familyHint') },
    { to: '/billing/autopay', title: t('membership.links.autopay'), hint: t('membership.links.autopayHint') },
  ] as const;
  return (
    <nav aria-label={t('membership.links.title')}>
      <SectionRule>{t('membership.links.title')}</SectionRule>
      <ul className="flex flex-col divide-y divide-line border border-line">
        {rows.map((row) => (
          <li key={row.to}>
            <Link to={row.to} className="flex min-h-11 items-center justify-between gap-3 px-4 py-3 hover:text-sonar">
              <span className="flex flex-col">
                <span className="text-[14px]">{row.title}</span>
                <span className="text-[12px] text-foam-45">{row.hint}</span>
              </span>
              <span aria-hidden="true" className="text-foam-45">
                →
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default function BillingScreen() {
  const checkout = useCheckout();
  const t = useBillingT();
  const common = useT();
  // Arriving from the website with `?plan=<productId>` opens the plan sheet
  // with that plan chosen; the sheet still shows price, GST and terms first.
  // (router.tsx validates it; read here so the screen also works on its own.)
  const [requestedPlan] = useState(requestedPlanFromUrl);
  const [choosingPlan, setChoosingPlan] = useState(requestedPlan !== null);
  const closePlans = () => {
    setChoosingPlan(false);
    // Once dealt with, a reload should not open the sheet again.
    if (requestedPlan && window.location.search) window.history.replaceState(window.history.state, '', window.location.pathname);
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['billing'],
    queryFn: () => api<BillingPayload>('/member/billing'),
  });

  if (isLoading) {
    return (
      <ScreenBody title={common('more.billing.title')}>
        <Stack>
          <Skeleton className="h-28" />
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </Stack>
      </ScreenBody>
    );
  }

  if (error || !data) {
    return (
      <ScreenBody title={common('more.billing.title')}>
        <Stack>
          <ErrorState error={error}
            title={t('billing.error.title')}
            body={t('billing.error.body')}
            retryLabel={common('common.retry')}
            onRetry={() => void refetch()}
          />
        </Stack>
      </ScreenBody>
    );
  }

  const outstanding = data.outstandingMinor;
  const online = data.onlinePayment?.available === true;
  const membershipState = data.membership?.state ?? null;
  const canChoosePlan = online && (membershipState === null || membershipState === 'expired' || membershipState === 'cancelled');

  return (
    <ScreenBody title={common('more.billing.title')}>
      <Stack>
        {checkout.state.phase !== 'idle' ? (
          <CheckoutPanel state={checkout.state} onRetry={(target) => void checkout.pay(target)} onClose={checkout.reset} />
        ) : null}

        <Panel tone={outstanding > 0 ? 'warn' : 'plain'}>
          <div className="p-4">
            <Label>{t('billing.outstanding')}</Label>
            <div className="mt-1.5">
              <Metric value={data.outstandingLabel} size="lg" tone={outstanding > 0 ? 'warn' : 'good'} />
            </div>
            {data.onlinePayment?.testMode ? (
              <p className="mt-2.5 flex items-center gap-2 text-[12px] text-foam-65">
                <Chip tone="warn">{t('billing.testMode')}</Chip>
                {t('billing.testModeBody')}
              </p>
            ) : null}
          </div>
        </Panel>

        <SectionRule>{t('billing.plan.title')}</SectionRule>
        {data.membership ? (
          <Panel>
            <div className="flex flex-col gap-2 p-4">
              <div className="flex items-center justify-between">
                <Display size="sm" as="h2">
                  {data.membership.productName}
                </Display>
                <Chip tone={MEMBERSHIP_TONE[data.membership.state] ?? 'neutral'}>{t('billing.plan.state', { state: data.membership.state })}</Chip>
              </div>
              <div className="flex items-center justify-between text-[13px] text-foam-65">
                <span>{data.membership.priceLabel}</span>
                <span>{data.membership.endsOn ? t('billing.plan.ends', { date: data.membership.endsOn }) : t('billing.plan.noEnd')}</span>
              </div>
              {data.membership.state === 'pending_payment' ? (
                <p className="text-[12px] leading-relaxed text-flare">
                  {online
                    ? t('billing.plan.pendingOnline')
                    : t('billing.plan.pendingDesk')}
                </p>
              ) : null}
              <p className="text-[12px] text-foam-45">
                {online
                  ? t('billing.plan.renewOnline')
                  : t('billing.plan.renewDesk')}
              </p>
              {canChoosePlan ? (
                <Button variant="cta" size="md" className="mt-1 self-start" disabled={checkout.busy} onClick={() => setChoosingPlan(true)}>
                  {t('billing.plan.renew')}
                </Button>
              ) : null}
            </div>
          </Panel>
        ) : (
          <EmptyState
            title={t('billing.plan.none.title')}
            body={online ? t('billing.plan.none.online') : t('billing.plan.none.desk')}
            action={canChoosePlan ? (
              <Button variant="cta" size="md" disabled={checkout.busy} onClick={() => setChoosingPlan(true)}>
                {t('billing.plan.choose')}
              </Button>
            ) : undefined}
          />
        )}

        {/* Only a running membership can be paused or moved: not before the first payment, not after it ends. */}
        {data.membership && CHANGEABLE.has(data.membership.state) ? <MembershipChanges /> : null}

        <SectionRule>{t('billing.invoices.title')}</SectionRule>
        {data.invoices.length === 0 ? (
          <EmptyState title={t('billing.invoices.empty.title')} body={t('billing.invoices.empty.body')} />
        ) : (
          <Seam direction="col">
            {data.invoices.map((inv) => (
              <SeamCell key={inv.id}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-utility text-[10px] uppercase tracking-[0.1em] text-foam-45">{inv.number}</div>
                    <div className="mt-0.5 text-[13px]">
                      {t('billing.invoice.dates', { issued: inv.issuedOn, due: inv.dueOn })}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <Chip tone={STATE_TONE[inv.state] ?? 'neutral'}>{t('billing.invoice.state', { state: inv.state })}</Chip>
                    <span className="font-display text-[14px]">{inv.totalLabel}</span>
                  </div>
                </div>
                {inv.payable && online ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-3">
                    <Button
                      variant="cta"
                      size="md"
                      disabled={checkout.busy}
                      aria-label={t('billing.invoice.payNowLabel', { amount: inv.dueLabel, number: inv.number })}
                      onClick={() => void checkout.pay({ kind: 'invoice', invoiceId: inv.id, label: t('billing.invoice.target', { number: inv.number }) })}
                    >
                      {t('billing.invoice.payNow', { amount: inv.dueLabel })}
                    </Button>
                    <span className="text-[12px] text-foam-65">{t('billing.invoice.orDesk')}</span>
                  </div>
                ) : inv.payable ? (
                  <p className="mt-2.5 text-[13px] text-foam-65">
                    {t('billing.invoice.payDesk', { amount: inv.dueLabel })}
                  </p>
                ) : null}
                <div className="mt-2.5 flex flex-wrap gap-4 text-[13px]">
                  <span className="text-foam-45">{inv.document?.title ?? t('billing.invoice.document')}</span>
                  <a className="inline-flex min-h-11 items-center underline" href={`${API_ORIGIN}/v1/member/billing/invoices/${inv.id}/tax-invoice`} download>{t('billing.download')}</a>
                  <a className="inline-flex min-h-11 items-center underline" href={`${API_ORIGIN}/v1/member/billing/invoices/${inv.id}/tax-invoice?format=html`} target="_blank" rel="noreferrer">{t('billing.print')}</a>
                </div>
              </SeamCell>
            ))}
          </Seam>
        )}
        {data.credits ? (
          <CreditsPanel credits={data.credits} online={online} busy={checkout.busy} pay={(target) => void checkout.pay(target)} />
        ) : null}
        {data.receipts?.length ? <>
          <SectionRule>{t('billing.receipts.title')}</SectionRule>
          <Panel><div className="divide-y divide-line">{data.receipts.map((receipt) => <div key={receipt.id} className="space-y-2 p-4 text-[13px]">
            <p>{receipt.amountLabel} · {receipt.method} · {receipt.settledAt.slice(0, 10)}</p>
            <p className="break-all text-foam-45">{receipt.id}</p>
            <div className="flex flex-wrap gap-4"><a className="inline-flex min-h-11 items-center underline" href={`${API_ORIGIN}/v1/member/billing/payments/${receipt.id}/receipt`} download>{t('billing.receipts.download')}</a>
              <a className="inline-flex min-h-11 items-center underline" href={`${API_ORIGIN}/v1/member/billing/payments/${receipt.id}/receipt?format=html`} target="_blank" rel="noreferrer">{t('billing.print')}</a></div>
          </div>)}</div></Panel>
        </> : null}
      </Stack>
      {choosingPlan ? (
        <PlanSheet
          preferredProductId={requestedPlan}
          onClose={closePlans}
          onConfirm={(plan) => {
            closePlans();
            void checkout.pay({ kind: 'plan', productId: plan.productId, label: plan.name });
          }}
        />
      ) : null}
    </ScreenBody>
  );
}
