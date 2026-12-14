import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BranchTransferOptions, ChangeQuote } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_API, MEMBERSHIP_QK, useAttemptKey } from '../../lib/membership-changes';
import { useOnline } from '../../lib/realtime';
import { ChangeScreen, LoadFailure, LoadingRows, NotInPlan, Notice, OfflineNotice, Refusal } from '../../ui/MembershipStates';
import { Button, Label, Panel, SectionRule, Skeleton } from '../../ui/primitives';

/* ============================================================================
   Move branch (S04, PRD-v3 §5 "Transfer"): the member makes another branch
   their home, within what the plan they bought allows (how many moves a term,
   how long between them, and any fee). Three steps: choose where, read the
   price, confirm. The price is the server's quote, bound to today's terms; a
   move that would leave the member a credit is done at the front desk.
   ========================================================================= */

type Options = BranchTransferOptions;
type Choice = { branchId: string; productId: string | null };

const money = (minor: number, currency: string): string => formatMoney(minor, currency, { dropZeroDecimals: true });

export default function TransferScreen() {
  const t = useT();
  const query = useQuery({
    queryKey: MEMBERSHIP_QK.transferOptions,
    queryFn: () => api<Options>(`${MEMBERSHIP_API}/transfer-options`),
  });
  return (
    <ChangeScreen title={t('transfer.title')}>
      {query.isLoading ? (
        <LoadingRows />
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('transfer.error.title')} onRetry={() => void query.refetch()} />
      ) : (
        <TransferFlow options={query.data} />
      )}
    </ChangeScreen>
  );
}

function TransferFlow({ options }: { options: Options }) {
  const t = useT();
  const online = useOnline();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const { rules } = options;
  const left = Math.max(0, rules.maxPerTerm - rules.used);

  const rulesLine = (
    <Panel>
      <div className="flex flex-col gap-1.5 p-4 text-[13px] text-foam-65">
        <Label>{t('transfer.rules.label')}</Label>
        <p>{t('transfer.rules.left', { count: left, max: rules.maxPerTerm })}</p>
        {rules.minGapDays > 0 ? <p>{t('transfer.rules.gap', { count: rules.minGapDays })}</p> : null}
        <p>{rules.feeMinor > 0 ? t('transfer.rules.fee', { fee: money(rules.feeMinor, 'INR') }) : t('transfer.rules.noFee')}</p>
      </div>
    </Panel>
  );

  if (done) return <Notice>{done}</Notice>;
  if (!rules.allowed) return <NotInPlan title={t('transfer.notAllowed.title')} body={t('transfer.notAllowed.body')} />;
  if (left === 0) {
    return (
      <>
        {rulesLine}
        <NotInPlan title={t('transfer.used.title')} body={t('transfer.used.body')} />
      </>
    );
  }
  if (options.branches.length === 0) {
    return (
      <>
        {rulesLine}
        <NotInPlan title={t('transfer.noBranches.title')} body={t('transfer.noBranches.body')} />
      </>
    );
  }

  return (
    <>
      {rulesLine}
      {!online ? <OfflineNotice /> : null}
      {quoting && choice ? (
        <QuoteStep
          options={options}
          choice={choice}
          online={online}
          onBack={() => setQuoting(false)}
          onDone={setDone}
        />
      ) : (
        <ChooseStep options={options} choice={choice} onChoose={setChoice} onNext={() => setQuoting(true)} />
      )}
    </>
  );
}

function ChooseStep({ options, choice, onChoose, onNext }: { options: Options; choice: Choice | null; onChoose: (choice: Choice) => void; onNext: () => void }) {
  const t = useT();
  const selected = options.branches.find((branch) => branch.id === choice?.branchId) ?? null;
  const needsPlan = selected !== null && !selected.samePlan;
  const ready = selected !== null && (!needsPlan || Boolean(choice?.productId));
  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">{t('transfer.choose.branch')}</legend>
        {options.branches.map((branch) => {
          const possible = branch.samePlan || branch.plans.length > 0;
          return (
            <label
              key={branch.id}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border border-line px-3 py-2.5 has-[:checked]:border-sonar has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
            >
              <span className="flex items-center gap-2.5">
                <input
                  type="radio"
                  name="transfer-branch"
                  className="h-5 w-5 accent-[var(--sf-sonar)]"
                  checked={choice?.branchId === branch.id}
                  disabled={!possible}
                  aria-labelledby={`branch-${branch.id}`}
                  aria-describedby={`branch-${branch.id}-hint`}
                  onChange={() => onChoose({ branchId: branch.id, productId: null })}
                />
                <span id={`branch-${branch.id}`} className="text-[14px]">
                  {branch.name}
                </span>
              </span>
              <span id={`branch-${branch.id}-hint`} className="text-right text-[12px] text-foam-45">
                {branch.samePlan ? t('transfer.choose.samePlan') : possible ? t('transfer.choose.newPlan') : t('transfer.choose.noPlan')}
              </span>
            </label>
          );
        })}
      </fieldset>

      {needsPlan && selected ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-50">
            {t('transfer.choose.plan', { branch: selected.name })}
          </legend>
          {selected.plans.map((plan) => (
            <label
              key={plan.id}
              className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border border-line px-3 py-2.5 has-[:checked]:border-sonar"
            >
              <span className="flex items-center gap-2.5">
                <input
                  type="radio"
                  name="transfer-plan"
                  className="h-5 w-5 accent-[var(--sf-sonar)]"
                  checked={choice?.productId === plan.id}
                  aria-labelledby={`plan-${plan.id}`}
                  aria-describedby={`plan-${plan.id}-price`}
                  onChange={() => onChoose({ branchId: selected.id, productId: plan.id })}
                />
                <span id={`plan-${plan.id}`} className="text-[14px]">
                  {plan.name}
                </span>
              </span>
              <span id={`plan-${plan.id}-price`} className="font-display text-[14px]">{money(plan.priceMinor, plan.currency)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}

      <Button variant="cta" size="lg" full disabled={!ready} onClick={onNext}>
        {t('transfer.choose.next')}
      </Button>
    </>
  );
}

function QuoteStep({ options, choice, online, onBack, onDone }: {
  options: Options;
  choice: Choice;
  online: boolean;
  onBack: () => void;
  onDone: (message: string) => void;
}) {
  const t = useT();
  const client = useQueryClient();
  const branch = options.branches.find((candidate) => candidate.id === choice.branchId);
  const [failure, setFailure] = useState<unknown>(null);
  const attempt = useAttemptKey('member-transfer');

  const quote = useQuery({
    queryKey: MEMBERSHIP_QK.transferQuote(choice.branchId, choice.productId),
    queryFn: () => {
      const params = new URLSearchParams({ targetBranchId: choice.branchId, ...(choice.productId ? { targetProductId: choice.productId } : {}) });
      return api<ChangeQuote>(`${MEMBERSHIP_API}/transfer-quote?${params}`);
    },
    // A quote is today's terms: never show an old one.
    staleTime: 0,
  });

  const confirm = useMutation({
    mutationFn: (current: ChangeQuote) => {
      const body = {
        targetBranchId: choice.branchId,
        ...(choice.productId ? { targetProductId: choice.productId } : {}),
        quoteToken: current.quoteToken,
      };
      return api<{ invoiceId: string | null; homeBranchId: string }>(`${MEMBERSHIP_API}/transfer`, {
        method: 'POST',
        body,
        idempotencyKey: attempt.keyFor(body),
      });
    },
    onSuccess: (result) => {
      attempt.retire();
      for (const key of [['billing'], ['home'], ['pass'], ['profile']]) void client.invalidateQueries({ queryKey: key });
      const name = branch?.name ?? '';
      onDone(result.invoiceId ? t('transfer.doneInvoice', { branch: name }) : t('transfer.done', { branch: name }));
    },
    onError: (error) => {
      setFailure(error);
      // The terms moved since the quote: fetch today's figures.
      if (error instanceof ApiError && error.status === 409) void quote.refetch();
    },
  });

  if (quote.isLoading) return <Skeleton className="h-40" />;
  if (quote.error || !quote.data) {
    return (
      <>
        <Refusal error={quote.error} />
        <Button variant="outline" onClick={onBack}>
          {t('transfer.quote.back')}
        </Button>
      </>
    );
  }

  const q = quote.data;
  const credit = q.creditMinor > 0;
  return (
    <>
      <SectionRule>{t('transfer.quote.title', { branch: branch?.name ?? '' })}</SectionRule>
      <Panel>
        <dl className="flex flex-col divide-y divide-line text-[13px]">
          <Row label={t('transfer.quote.daysLeft')} value={t('transfer.quote.days', { count: q.daysRemaining })} />
          {q.endsOn ? <Row label={t('transfer.quote.endsOn')} value={formatCalendarDate(q.endsOn)} /> : null}
          <Row
            label={t('transfer.quote.difference')}
            value={q.chargeMinor > 0 ? money(q.chargeMinor, q.currency) : credit ? money(-q.creditMinor, q.currency) : t('transfer.quote.none')}
          />
          <Row label={t('transfer.quote.fee')} value={q.feeMinor > 0 ? money(q.feeMinor, q.currency) : t('transfer.quote.none')} />
          <Row label={t('transfer.quote.total')} value={money(q.invoiceTotalMinor, q.currency)} strong />
        </dl>
      </Panel>
      <p className="text-[13px] leading-relaxed text-foam-65">
        {credit ? t('transfer.quote.credit') : q.invoiceTotalMinor > 0 ? t('transfer.quote.invoice', { total: money(q.invoiceTotalMinor, q.currency) }) : t('transfer.quote.free')}
      </p>
      {failure ? <Refusal error={failure} /> : null}
      <div className="flex flex-col gap-2">
        <Button variant="cta" size="lg" full disabled={!online || credit || confirm.isPending} onClick={() => confirm.mutate(q)}>
          {confirm.isPending ? t('transfer.confirm.busy') : t('transfer.confirm.action', { branch: branch?.name ?? '' })}
        </Button>
        <Button variant="ghost" onClick={onBack}>
          {t('transfer.quote.back')}
        </Button>
      </div>
    </>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <dt className="text-foam-65">{label}</dt>
      <dd className={strong ? 'font-display text-[16px]' : ''}>{value}</dd>
    </div>
  );
}
