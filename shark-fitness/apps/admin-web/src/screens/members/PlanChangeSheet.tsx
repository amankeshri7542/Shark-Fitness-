import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ChangeQuote } from '@shark/contracts';
import { formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, memberBillingPath } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import { Button, SelectField, Skeleton, TextAreaField } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { QuoteTable } from './QuoteTable';

/* ============================================================================
   Change plan mid-term (S04). Staff pick a published membership plan, read
   the server's prorated quote, give a reason and confirm. An upgrade raises
   an invoice for the difference; a downgrade raises a GST credit note, never
   cash, and only staff who can refund (`billing.refund`) may issue one. The
   plan the member is leaving decides whether either direction is allowed.
   ========================================================================= */

const REASON_MIN = 4;

interface CataloguePlan {
  id: string;
  kind: string;
  name: string;
  status: string;
  priceMinor: number;
  currency?: string;
}

export function PlanChangeSheet({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const [productId, setProductId] = useState('');
  const [quoting, setQuoting] = useState(false);
  const products = useQuery({
    queryKey: ['products', 'plan-change'],
    queryFn: () => api<{ items: CataloguePlan[] }>('/admin/billing/products'),
  });
  const plans = (products.data?.items ?? []).filter((plan) => plan.kind === 'membership' && plan.status === 'active');
  const chosen = plans.find((plan) => plan.id === productId) ?? null;

  return (
    <Modal open onClose={onClose} title={t('membershipActions.plan.title')} width="w-[min(520px,100%)]">
      <div className="flex flex-col gap-3.5 p-4">
        <p className="text-[12px] leading-relaxed text-foam-65">{t('membershipActions.plan.intro')}</p>
        {products.isLoading ? (
          <Skeleton className="h-20" />
        ) : products.error ? (
          <p role="alert" className="text-[12px] text-chum">
            {changeErrorText(t, products.error)}
          </p>
        ) : plans.length === 0 ? (
          <p role="status" className="text-[12px] text-foam-65">
            {t('membershipActions.plan.none')}
          </p>
        ) : quoting && chosen ? (
          <PlanQuote memberId={memberId} plan={chosen} onBack={() => setQuoting(false)} onDone={onDone} />
        ) : (
          <>
            <SelectField
              label={t('membershipActions.plan.target')}
              value={productId}
              onChange={(event) => setProductId(event.target.value)}
              options={[
                { value: '', label: t('membershipActions.choose') },
                ...plans.map((plan) => ({
                  value: plan.id,
                  label: `${plan.name} · ${formatMoney(plan.priceMinor, plan.currency ?? 'INR', { dropZeroDecimals: true })}`,
                })),
              ]}
            />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={onClose}>
                {t('membershipActions.close')}
              </Button>
              <Button variant="cta" size="md" disabled={!chosen} onClick={() => setQuoting(true)}>
                {t('membershipActions.quote')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function PlanQuote({ memberId, plan, onBack, onDone }: { memberId: string; plan: CataloguePlan; onBack: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const canRefund = usePermission('billing.refund');
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const attempt = useIdempotentAttempt('staff-plan-change', memberId);
  const quote = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.planQuote(memberId, plan.id),
    queryFn: () => api<ChangeQuote>(`${memberBillingPath(memberId)}/plan-change-quote?${new URLSearchParams({ productId: plan.id })}`),
    staleTime: 0,
  });
  const confirm = useMutation({
    mutationFn: (current: ChangeQuote) => {
      const body = { productId: plan.id, quoteToken: current.quoteToken, reason: reason.trim() };
      return api<{ message: string }>(`${memberBillingPath(memberId)}/plan-change`, { method: 'POST', body, idempotencyKey: attempt.keyFor(body) });
    },
    onSuccess: (result) => {
      attempt.retire();
      onDone(result.message || t('membershipActions.plan.done', { plan: plan.name }));
    },
    onError: (error) => {
      setShown(changeErrorText(t, error));
      if (error instanceof ApiError && error.status === 409) void quote.refetch();
    },
  });

  if (quote.isLoading) return <Skeleton className="h-32" />;
  if (quote.error || !quote.data) {
    return (
      <>
        <p role="alert" className="text-[12px] text-chum">
          {changeErrorText(t, quote.error)}
        </p>
        <div>
          <Button variant="outline" onClick={onBack}>
            {t('membershipActions.back')}
          </Button>
        </div>
      </>
    );
  }
  const q = quote.data;
  const downgrade = q.direction === 'downgrade' || q.creditMinor > 0;
  const held = downgrade && !canRefund;
  return (
    <>
      <QuoteTable
        quote={q}
        title={t(downgrade ? 'membershipActions.plan.quoteDown' : 'membershipActions.plan.quoteUp', { plan: plan.name })}
      />
      <p className="text-[12px] text-foam-65">{q.consequence}</p>
      {held ? (
        <p role="status" className="text-[12px] text-flare">
          {t('membershipActions.plan.downgradeNeedsRefund')}
        </p>
      ) : null}
      <TextAreaField label={t('membershipActions.reason')} value={reason} onChange={(event) => setReason(event.target.value)} />
      {shown ? (
        <p role="alert" className="text-[12px] text-chum">
          {shown}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onBack}>
          {t('membershipActions.back')}
        </Button>
        <Button
          variant="cta"
          size="md"
          disabled={held || reason.trim().length < REASON_MIN}
          pending={confirm.isPending}
          pendingLabel={t('membershipActions.working')}
          onClick={() => confirm.mutate(q)}
        >
          {t('membershipActions.plan.confirm', { plan: plan.name })}
        </Button>
      </div>
    </>
  );
}
