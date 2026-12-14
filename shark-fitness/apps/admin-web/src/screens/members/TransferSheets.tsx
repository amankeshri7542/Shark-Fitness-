import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { BranchTransferOptions, ChangeQuote } from '@shark/contracts';
import { formatMoney } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_CHANGE_KEYS, changeErrorText, memberBillingPath } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
import { Button, Field, SelectField, Skeleton, TextAreaField } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { QuoteTable } from './QuoteTable';

/* ============================================================================
   Moving a membership (S04).

   To another branch: choose a branch (and a plan sold there, when the
   member's own is not), read the server's quote, give a reason, confirm. The
   quote is bound to today's terms; if they move before the confirm the server
   answers 409 and the sheet fetches the new figures. A move that leaves the
   member a credit raises a credit note, which only staff who can refund may
   issue (`billing.refund`), so the confirm is held back for everyone else.

   To another person: find the member who takes the rest of the term, give a
   reason, confirm. The plan decides whether that is allowed at all.
   ========================================================================= */

const REASON_MIN = 4;

export function BranchTransferSheet({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: (message: string) => void }) {
  const t = useT();
  const [branchId, setBranchId] = useState('');
  const [productId, setProductId] = useState('');
  const [quoting, setQuoting] = useState(false);
  const options = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.transferOptions(memberId),
    queryFn: () => api<BranchTransferOptions>(`${memberBillingPath(memberId)}/transfer-options`),
  });

  const data = options.data;
  const branch = data?.branches.find((candidate) => candidate.id === branchId) ?? null;
  const needsPlan = branch !== null && !branch.samePlan;
  const ready = branch !== null && (!needsPlan || productId !== '');
  const left = data ? Math.max(0, data.rules.maxPerTerm - data.rules.used) : 0;

  return (
    <Modal open onClose={onClose} title={t('membershipActions.branch.title')} width="w-[min(520px,100%)]">
      <div className="flex flex-col gap-3.5 p-4">
        {options.isLoading ? (
          <Skeleton className="h-32" />
        ) : options.error || !data ? (
          <p role="alert" className="text-[12px] text-chum">
            {changeErrorText(t, options.error)}
          </p>
        ) : !data.rules.allowed ? (
          <p role="status" className="text-[12px] text-foam-65">
            {t('membershipActions.branch.notAllowed')}
          </p>
        ) : (
          <>
            <p className="text-[12px] leading-relaxed text-foam-65">
              {t('membershipActions.branch.rules', {
                left,
                max: data.rules.maxPerTerm,
                gap: data.rules.minGapDays,
                fee: formatMoney(data.rules.feeMinor, 'INR', { dropZeroDecimals: true }),
              })}
            </p>
            {data.branches.length === 0 ? (
              <p role="status" className="text-[12px] text-foam-65">
                {t('membershipActions.branch.noBranches')}
              </p>
            ) : quoting && branch ? (
              <BranchQuote
                memberId={memberId}
                branchId={branch.id}
                branchName={branch.name}
                productId={needsPlan ? productId : null}
                onBack={() => setQuoting(false)}
                onDone={onDone}
              />
            ) : (
              <>
                <SelectField
                  label={t('membershipActions.branch.target')}
                  value={branchId}
                  onChange={(event) => {
                    setBranchId(event.target.value);
                    setProductId('');
                  }}
                  options={[
                    { value: '', label: t('membershipActions.choose') },
                    ...data.branches.map((candidate) => ({
                      value: candidate.id,
                      label: candidate.samePlan ? candidate.name : t('membershipActions.branch.needsPlan', { branch: candidate.name }),
                      disabled: !candidate.samePlan && candidate.plans.length === 0,
                    })),
                  ]}
                />
                {needsPlan && branch ? (
                  <SelectField
                    label={t('membershipActions.branch.plan', { branch: branch.name })}
                    value={productId}
                    onChange={(event) => setProductId(event.target.value)}
                    options={[
                      { value: '', label: t('membershipActions.choose') },
                      ...branch.plans.map((plan) => ({
                        value: plan.id,
                        label: `${plan.name} · ${formatMoney(plan.priceMinor, plan.currency, { dropZeroDecimals: true })}`,
                      })),
                    ]}
                  />
                ) : null}
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={onClose}>
                    {t('membershipActions.close')}
                  </Button>
                  <Button variant="cta" size="md" disabled={!ready} onClick={() => setQuoting(true)}>
                    {t('membershipActions.quote')}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

function BranchQuote({ memberId, branchId, branchName, productId, onBack, onDone }: {
  memberId: string;
  branchId: string;
  branchName: string;
  productId: string | null;
  onBack: () => void;
  onDone: (message: string) => void;
}) {
  const t = useT();
  const canRefund = usePermission('billing.refund');
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const attempt = useIdempotentAttempt('staff-transfer', memberId);
  const quote = useQuery({
    queryKey: MEMBERSHIP_CHANGE_KEYS.transferQuote(memberId, branchId, productId),
    queryFn: () => {
      const params = new URLSearchParams({ targetBranchId: branchId, ...(productId ? { targetProductId: productId } : {}) });
      return api<ChangeQuote>(`${memberBillingPath(memberId)}/transfer-quote?${params}`);
    },
    staleTime: 0,
  });
  const confirm = useMutation({
    mutationFn: (current: ChangeQuote) => {
      const body = { targetBranchId: branchId, ...(productId ? { targetProductId: productId } : {}), quoteToken: current.quoteToken, reason: reason.trim() };
      return api<{ message: string }>(`${memberBillingPath(memberId)}/transfer`, { method: 'POST', body, idempotencyKey: attempt.keyFor(body) });
    },
    onSuccess: (result) => {
      attempt.retire();
      onDone(result.message || t('membershipActions.branch.done', { branch: branchName }));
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
  const heldForRefund = q.creditMinor > 0 && !canRefund;
  return (
    <>
      <QuoteTable quote={q} title={t('membershipActions.branch.quoteTitle', { branch: branchName })} />
      <p className="text-[12px] text-foam-65">{q.consequence}</p>
      {heldForRefund ? (
        <p role="status" className="text-[12px] text-flare">
          {t('membershipActions.needsRefund')}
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
          disabled={heldForRefund || reason.trim().length < REASON_MIN}
          pending={confirm.isPending}
          pendingLabel={t('membershipActions.working')}
          onClick={() => confirm.mutate(q)}
        >
          {t('membershipActions.branch.confirm', { branch: branchName })}
        </Button>
      </div>
    </>
  );
}

type Found = { id: string; name: string; memberNo: string };

export function PersonTransferSheet({ memberId, memberName, onClose, onDone }: {
  memberId: string;
  memberName: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Found | null>(null);
  const [reason, setReason] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const attempt = useIdempotentAttempt('staff-transfer-person', memberId);
  const term = search.trim();
  const found = useQuery({
    queryKey: ['membership-transfer-person', 'lookup', term],
    queryFn: () => api<{ items: Found[] }>(`/admin/members?q=${encodeURIComponent(term)}&limit=6`),
    enabled: term.length >= 2 && chosen === null,
    staleTime: 30_000,
  });
  const give = useMutation({
    mutationFn: (to: Found) => {
      const body = { toMemberId: to.id, reason: reason.trim() };
      return api<{ message: string }>(`${memberBillingPath(memberId)}/transfer-person`, { method: 'POST', body, idempotencyKey: attempt.keyFor(body) });
    },
    onSuccess: (result, to) => {
      attempt.retire();
      onDone(result.message || t('membershipActions.person.done', { name: to.name }));
    },
    onError: (error) => setShown(changeErrorText(t, error)),
  });
  const candidates = (found.data?.items ?? []).filter((item) => item.id !== memberId);

  return (
    <Modal open onClose={onClose} title={t('membershipActions.person.title')} width="w-[min(520px,100%)]">
      <div className="flex flex-col gap-3.5 p-4">
        <p className="text-[12px] leading-relaxed text-foam-65">{t('membershipActions.person.intro', { name: memberName })}</p>
        {chosen ? (
          <div className="flex flex-wrap items-center gap-2 border border-line px-3 py-2 text-[13px]">
            <span>{t('membershipActions.person.chosen', { name: chosen.name, number: chosen.memberNo })}</span>
            <Button variant="ghost" onClick={() => setChosen(null)}>
              {t('membershipActions.person.change')}
            </Button>
          </div>
        ) : (
          <>
            <Field
              label={t('membershipActions.person.search')}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              hint={t('membershipActions.person.searchHint')}
            />
            {found.isFetching ? <Skeleton className="h-9" /> : null}
            {found.error ? (
              <p role="alert" className="text-[12px] text-chum">
                {changeErrorText(t, found.error)}
              </p>
            ) : null}
            {found.data && candidates.length === 0 ? <p className="text-[12px] text-foam-65">{t('membershipActions.person.none')}</p> : null}
            {candidates.length > 0 ? (
              <ul className="flex flex-col divide-y divide-line border border-line" aria-label={t('membershipActions.person.results')}>
                {candidates.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] hover:text-sonar"
                      onClick={() => setChosen(item)}
                    >
                      <span>{item.name}</span>
                      <span className="font-utility text-[11px] text-foam-45">{item.memberNo}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
        <TextAreaField label={t('membershipActions.reason')} value={reason} onChange={(event) => setReason(event.target.value)} />
        {shown ? (
          <p role="alert" className="text-[12px] text-chum">
            {shown}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('membershipActions.close')}
          </Button>
          <Button
            variant="cta"
            size="md"
            disabled={!chosen || reason.trim().length < REASON_MIN}
            pending={give.isPending}
            pendingLabel={t('membershipActions.working')}
            onClick={() => chosen && give.mutate(chosen)}
          >
            {chosen ? t('membershipActions.person.confirm', { name: chosen.name }) : t('membershipActions.person.confirmEmpty')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
