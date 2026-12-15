import { useEffect, useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDateTime } from '@shark/domain/format';
import { ApiError, api, API_ORIGIN } from '../lib/api';
import { useBranchTimeZone, usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { Button, Checkbox, Chip, EmptyState, ErrorState, Field, Label, Metric, Panel, PermissionState, RowOpen, Seam, SelectField, Skeleton, Table, TableScroll, type Tone } from '../ui/console';
import { ConfirmDialog, Drawer, Modal } from '../ui/overlay';
import { useIdempotentAttempt } from '../lib/idempotent-attempt';
import { PaymentLinkSection, type PaymentLinkView } from './billing/PaymentLinkSection';
import { RECONCILIATION_KEY, ReconciliationPanel } from './billing/ReconciliationPanel';
import { AGEING_KEY, AgeingPanel } from './billing/AgeingPanel';
import { SettlementPanel } from './billing/SettlementPanel';

interface Summary {
  /** Null for a role without report.financial: withheld, not zero. */
  revenueThisMonthLabel: string | null;
  outstandingLabel: string;
  outstandingInvoiceCount: number;
  overdueCount: number;
  failedPaymentCount: number;
}

interface InvoiceRow {
  id: string;
  number: string;
  state: string;
  issuedOn: string;
  dueOn: string;
  memberId: string;
  memberName: string;
  memberNo: string;
  totalLabel: string;
  dueLabel: string;
}

interface InvoicesPayload {
  total: number;
  items: InvoiceRow[];
  hasMore: boolean;
}

interface InvoiceDetail {
  invoice: {
    id: string;
    number: string;
    state: string;
    issuedOn: string;
    dueOn: string;
    subtotalLabel: string;
    taxLabel: string;
    totalLabel: string;
    paidLabel: string;
    refundedLabel: string;
    dueMinor: number;
    dueLabel: string;
    voided: boolean;
    voidReason: string | null;
    memberName: string;
    memberNo: string;
    /** "Tax invoice" when it was raised under a valid GSTIN, else "Invoice". */
    document: { kind: 'gst_tax_invoice' | 'invoice'; title: string };
  };
  lines: Array<{ id: string; description: string; quantity: number; unitLabel: string; taxLabel: string; totalLabel: string }>;
  payments: Array<{
    id: string; method: string; state: string; amountLabel: string; provider: string | null;
    /** Razorpay's pay_… id for online payments; the reference staff typed for manual ones. */
    providerRef?: string | null; refundableMinor?: number; refundableLabel?: string;
    failureReason: string | null; recordedByName: string | null; createdAt: string;
  }>;
  refunds: Array<{
    id: string; paymentId: string; amountLabel: string; reason: string; entitlementReversed: boolean; actorName: string; createdAt: string;
    /** succeeded | pending (waiting for Razorpay) | failed */
    state?: string; provider?: string | null; providerRefundId?: string | null; failureReason?: string | null;
  }>;
  dunning: Array<{ id: string; attempt: number; channel: string; state: string; scheduledFor: string }>;
  attempts?: Array<{
    id: string; channel: string; purpose: string; state: string; amountLabel: string; providerOrderId: string | null; providerPaymentId: string | null;
    providerLinkId: string | null; failureReason: string | null; createdByName: string; createdAt: string; updatedAt: string; settledAt: string | null;
  }>;
  events?: Array<{ id: string; type: string; intentId: string | null; receivedAt: string; processedAt: string | null; note: string | null }>;
  paymentLinks?: PaymentLinkView[];
  reconciliation?: Array<{ id: string; kind: string; state: string; detail: string }>;
  onlinePayment?: { available: boolean };
}

const REFUND_STATE: Record<string, { label: string; tone: Tone }> = {
  succeeded: { label: 'refunded', tone: 'good' },
  pending: { label: 'pending with Razorpay', tone: 'warn' },
  failed: { label: 'failed', tone: 'bad' },
};

const ATTEMPT_LABEL: Record<string, string> = {
  created: 'starting',
  processing: 'waiting for payment',
  succeeded: 'paid',
  failed: 'failed',
  expired: 'expired',
  superseded: 'replaced',
  needs_review: 'needs review',
};

const STATE_TONE: Record<string, Tone> = {
  open: 'accent',
  partially_paid: 'warn',
  paid: 'good',
  overdue: 'bad',
  void: 'neutral',
  partially_refunded: 'warn',
  refunded: 'neutral',
};

const INVOICE_STATES = ['', 'outstanding', 'open', 'partially_paid', 'overdue', 'paid', 'void', 'partially_refunded', 'refunded'] as const;

export default function BillingScreen() {
  const canView = usePermission('billing.view');
  const canRecordPayment = usePermission('billing.record_payment');
  const canRefund = usePermission('billing.refund');
  const canWriteOff = usePermission('billing.write_off');
  const queryClient = useQueryClient();
  const { state, invoice: linkedInvoice, pay } = useSearch({ from: '/console/billing' });
  const stateFilter = state ?? '';
  const navigate = useNavigate({ from: '/billing' });
  // A link (search result, command palette) can open an invoice directly.
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(linkedInvoice ?? null);
  useEffect(() => {
    if (linkedInvoice) setSelectedInvoiceId(linkedInvoice);
  }, [linkedInvoice]);

  const summary = useQuery({ queryKey: ['billing-summary'], queryFn: () => api<Summary>('/admin/billing/summary'), enabled: canView });
  const invoices = useQuery({
    queryKey: ['invoices', stateFilter],
    queryFn: () => api<InvoicesPayload>(`/admin/billing/invoices${stateFilter ? `?state=${stateFilter}` : ''}`),
    enabled: canView,
  });
  const dunning = useQuery({ queryKey: ['dunning'], queryFn: () => api<{ items: Array<{ invoiceId: string; number: string; memberName: string; dueLabel: string; attempts: Array<{ attempt: number; channel: string; state: string }> }> }>('/admin/billing/dunning'), enabled: canView });

  if (!canView) {
    return (
      <Page title="Billing">
        <PermissionState what="Billing and reconciliation" />
      </Page>
    );
  }

  if (invoices.isLoading || summary.isLoading) {
    return (
      <Page title="Billing" kicker="Loading">
        <Seam className="border-b border-line">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="min-w-[150px] flex-1 px-3.5 py-3">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-2 h-6 w-24" />
            </div>
          ))}
        </Seam>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="mx-3.5 my-2 h-9" />
        ))}
      </Page>
    );
  }

  if (invoices.error || !invoices.data || summary.error || !summary.data) {
    return (
      <Page title="Billing">
        <ErrorState title="Could not load billing" body="The API did not answer. Nothing has changed." onRetry={() => { void invoices.refetch(); void summary.refetch(); }} error={invoices.error ?? summary.error} />
      </Page>
    );
  }

  const invalidateAll = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['billing-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['dunning'] });
    void queryClient.invalidateQueries({ queryKey: RECONCILIATION_KEY });
    void queryClient.invalidateQueries({ queryKey: AGEING_KEY });
    if (selectedInvoiceId) void queryClient.invalidateQueries({ queryKey: ['invoice', selectedInvoiceId] });
  };

  return (
    <Page title="Billing" kicker={`${invoices.data.total} invoices`}>
      <Seam className="border-b border-line">
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Revenue this month</Label>
          <div className="mt-1.5">
            {summary.data.revenueThisMonthLabel === null ? (
              <p className="text-[12px] text-foam-45">Owner and accounts only</p>
            ) : (
              <Metric value={summary.data.revenueThisMonthLabel} size="md" tone="good" />
            )}
          </div>
        </div>
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Outstanding</Label>
          <div className="mt-1.5">
            <Metric value={summary.data.outstandingLabel} size="md" tone={summary.data.outstandingInvoiceCount > 0 ? 'warn' : 'default'} />
          </div>
        </div>
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Overdue</Label>
          <div className="mt-1.5">
            <Metric value={summary.data.overdueCount} size="md" tone={summary.data.overdueCount > 0 ? 'bad' : 'default'} />
          </div>
        </div>
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Failed payments (30d)</Label>
          <div className="mt-1.5">
            <Metric value={summary.data.failedPaymentCount} size="md" tone={summary.data.failedPaymentCount > 0 ? 'bad' : 'default'} />
          </div>
        </div>
      </Seam>

      {dunning.data && dunning.data.items.length > 0 ? (
        <Panel title={`Dunning queue · ${dunning.data.items.length}`} className="border-b border-line" tone="warn">
          <ul className="flex flex-col divide-y divide-line">
            {dunning.data.items.map((d) => (
              <li key={d.invoiceId} className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12px]">
                <button type="button" className="text-left hover:text-sonar" onClick={() => setSelectedInvoiceId(d.invoiceId)}>
                  {d.memberName} · {d.number}
                </button>
                <span className="text-foam-45">
                  {d.dueLabel} · attempt {d.attempts.at(-1)?.attempt ?? 0} ({d.attempts.at(-1)?.state})
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <AgeingPanel canView={canView} />

      <SettlementPanel />

      <ReconciliationPanel onOpenInvoice={setSelectedInvoiceId} />

      <div className="border-b border-line p-3.5">
        <div className="flex flex-col gap-1">
          <Label>State</Label>
          <div className="flex flex-wrap">
            {INVOICE_STATES.map((s, i) => (
              <button
                key={s || 'all'}
                type="button"
                onClick={() => void navigate({ search: () => ({ state: s }), replace: true })}
                aria-pressed={stateFilter === s}
                className={`min-h-9 border border-line px-2.5 font-utility text-[10px] font-semibold uppercase tracking-[0.1em] transition-colors ${i > 0 ? '-ml-px' : ''} ${stateFilter === s ? 'z-10 border-sonar text-sonar' : 'text-foam-45 hover:text-foam'}`}
              >
                {s || 'all'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {invoices.data.hasMore ? (
        <Panel tone="warn" className="border-b border-line">
          <p className="px-3.5 py-2.5 text-[12px] leading-relaxed">
            Showing {invoices.data.items.length} of {invoices.data.total} invoices. Filter by state to narrow the list.
          </p>
        </Panel>
      ) : null}

      {invoices.data.items.length === 0 ? (
        <EmptyState title="No invoices" body="Nothing matches that filter yet." />
      ) : (
        <TableScroll><Table>
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Member</th>
              <th>State</th>
              <th>Issued</th>
              <th className="text-right">Total</th>
              <th className="text-right">Due</th>
            </tr>
          </thead>
          <tbody>
            {invoices.data.items.map((inv) => (
              <tr key={inv.id} onClick={() => setSelectedInvoiceId(inv.id)} className="cursor-pointer">
                <td className="font-utility text-[11px] uppercase tracking-[0.08em]">
                  <RowOpen onClick={() => setSelectedInvoiceId(inv.id)}>{inv.number}</RowOpen>
                </td>
                <td>
                  {inv.memberName} <span className="text-foam-35">· {inv.memberNo}</span>
                </td>
                <td>
                  <Chip tone={STATE_TONE[inv.state] ?? 'neutral'}>{inv.state.replace(/_/g, ' ')}</Chip>
                </td>
                <td className="text-[12px] text-foam-65">{inv.issuedOn}</td>
                <td data-numeric className="font-display text-[13px]">
                  {inv.totalLabel}
                </td>
                <td data-numeric className="font-display text-[13px] text-chum">
                  {inv.dueLabel}
                </td>
              </tr>
            ))}
          </tbody>
        </Table></TableScroll>
      )}

      {selectedInvoiceId ? (
        <InvoiceDetailPanel
          key={selectedInvoiceId}
          invoiceId={selectedInvoiceId}
          canRecordPayment={canRecordPayment}
          canRefund={canRefund}
          canWriteOff={canWriteOff}
          initialSheet={pay === 1 && selectedInvoiceId === linkedInvoice && canRecordPayment ? 'payment' : null}
          onClose={() => {
            setSelectedInvoiceId(null);
            if (linkedInvoice) void navigate({ search: (prev) => ({ ...prev, invoice: undefined, pay: undefined }), replace: true });
          }}
          onChanged={invalidateAll}
        />
      ) : null}
    </Page>
  );
}

function InvoiceDetailPanel({
  invoiceId,
  canRecordPayment,
  canRefund,
  canWriteOff,
  initialSheet = null,
  onClose,
  onChanged,
}: {
  invoiceId: string;
  canRecordPayment: boolean;
  canRefund: boolean;
  canWriteOff: boolean;
  /** Open straight onto a sheet (the palette's Record payment). */
  initialSheet?: 'payment' | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [sheet, setSheet] = useState<'payment' | 'void' | { refundPaymentId: string; provider: string | null; refundableLabel: string | null } | null>(initialSheet);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['invoice', invoiceId], queryFn: () => api<InvoiceDetail>(`/admin/billing/invoices/${invoiceId}`) });

  return (
    <Drawer open onClose={onClose} kicker="Invoice" title={data?.invoice.number ?? 'Invoice'}>
      <>
        {isLoading ? (
          <Skeleton className="m-4 h-64" />
        ) : error || !data ? (
          <div className="p-4">
            <ErrorState title="Could not load this invoice" body="The API did not answer." onRetry={() => void refetch()} error={error} />
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-2.5 text-[12px]">
              <Chip tone={STATE_TONE[data.invoice.state] ?? 'neutral'}>{data.invoice.state.replace(/_/g, ' ')}</Chip>
              <span className="flex-1" />
              <span className="text-foam-45">{data.invoice.document.title}</span>
              <a className="text-sonar underline underline-offset-2" href={`${API_ORIGIN}/v1/admin/billing/invoices/${data.invoice.id}/tax-invoice`} download>
                Download
              </a>
              <a className="text-sonar underline underline-offset-2" href={`${API_ORIGIN}/v1/admin/billing/invoices/${data.invoice.id}/tax-invoice?format=html`} target="_blank" rel="noreferrer">
                Print / PDF
              </a>
            </header>

            <div className="flex flex-col gap-3.5 p-4">
              <Panel title="Summary">
                <div className="grid grid-cols-2 gap-3 p-3.5 text-[13px]">
                  <div>
                    <Label>Member</Label>
                    <div className="mt-1">
                      {data.invoice.memberName} · {data.invoice.memberNo}
                    </div>
                  </div>
                  <div>
                    <Label>Due</Label>
                    <div className="mt-1 text-chum">{data.invoice.dueLabel}</div>
                  </div>
                  <div>
                    <Label>Total / Paid</Label>
                    <div className="mt-1">
                      {data.invoice.totalLabel} / {data.invoice.paidLabel}
                    </div>
                  </div>
                  <div>
                    <Label>Refunded</Label>
                    <div className="mt-1">{data.invoice.refundedLabel}</div>
                  </div>
                </div>
                {data.invoice.voided ? <p className="border-t border-line px-3.5 py-2.5 text-[12px] text-foam-45">Voided: {data.invoice.voidReason}</p> : null}
              </Panel>

              <Panel title="Lines">
                <ul className="divide-y divide-line">
                  {data.lines.map((l) => (
                    <li key={l.id} className="flex items-center justify-between px-3.5 py-2 text-[12px]">
                      <span>{l.description}</span>
                      <span className="font-display">{l.totalLabel}</span>
                    </li>
                  ))}
                </ul>
              </Panel>

              {!data.invoice.voided && data.invoice.dueMinor > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {canRecordPayment ? (
                    <Button variant="cta" onClick={() => setSheet('payment')}>
                      Record payment
                    </Button>
                  ) : null}
                  {canWriteOff && data.payments.every((p) => p.state !== 'succeeded') ? (
                    <Button variant="danger" onClick={() => setSheet('void')}>
                      Void
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <Panel title="Payments">
                {data.payments.length === 0 ? (
                  <p className="p-3.5 text-[12px] text-foam-45">No payment attempts yet.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {data.payments.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12px]">
                        <div>
                          <div>
                            {p.method} · <Chip tone={p.state === 'succeeded' ? 'good' : p.state === 'failed' ? 'bad' : 'neutral'}>{p.state}</Chip>
                          </div>
                          <div className="mt-0.5 text-foam-45">{p.recordedByName ?? p.provider ?? '—'}</div>
                          {p.provider === 'razorpay' && p.providerRef ? (
                            <div className="mt-0.5 text-foam-65">
                              Razorpay payment <span className="select-all text-foam">{p.providerRef}</span>
                            </div>
                          ) : null}
                          {p.failureReason ? <div className="mt-0.5 text-chum">{p.failureReason}</div> : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-display">{p.amountLabel}</span>
                          {p.state === 'succeeded' ? (
                            <><a className="text-sonar underline" href={`${API_ORIGIN}/v1/admin/billing/payments/${p.id}/receipt`} download>
                              Download receipt
                            </a>
                      <a className="text-sonar underline underline-offset-2" href={`${API_ORIGIN}/v1/admin/billing/payments/${p.id}/receipt?format=html`} target="_blank" rel="noreferrer">Print / PDF</a></>
                          ) : null}
                          {canRefund && p.state === 'succeeded' && (p.refundableMinor === undefined || p.refundableMinor > 0) ? (
                            <Button variant="outline" onClick={() => setSheet({ refundPaymentId: p.id, provider: p.provider, refundableLabel: p.refundableLabel ?? null })}>
                              Refund
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              {data.refunds.length > 0 ? (
                <Panel title="Refunds">
                  <ul className="divide-y divide-line">
                    {data.refunds.map((r) => (
                      <li key={r.id} className="px-3.5 py-2 text-[12px]">
                        <div className="flex items-center justify-between gap-2">
                          <span>{r.reason}</span>
                          <span className="flex items-center gap-2">
                            {r.state ? <Chip tone={REFUND_STATE[r.state]?.tone ?? 'neutral'}>{REFUND_STATE[r.state]?.label ?? r.state}</Chip> : null}
                            <span className="font-display">{r.amountLabel}</span>
                          </span>
                        </div>
                        <div className="mt-0.5 text-foam-45">
                          {r.actorName} · {r.entitlementReversed ? 'entitlement reversed' : 'entitlement kept'}
                          {r.providerRefundId ? <> · Razorpay refund <span className="select-all text-foam-65">{r.providerRefundId}</span></> : null}
                        </div>
                        {r.state === 'pending' ? (
                          <div className="mt-0.5 text-foam-65">Razorpay is processing this refund. The invoice changes when Razorpay confirms it.</div>
                        ) : null}
                        {r.state === 'failed' && r.failureReason ? <div className="mt-0.5 text-chum">{r.failureReason} The amount can be refunded again.</div> : null}
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : null}

              {data.onlinePayment?.available || (data.paymentLinks?.length ?? 0) > 0 ? (
                <PaymentLinkSection
                  invoiceId={invoiceId}
                  links={data.paymentLinks ?? []}
                  canCreate={canRecordPayment}
                  payable={!data.invoice.voided && data.invoice.dueMinor > 0}
                  onCreated={() => { onChanged(); void refetch(); }}
                />
              ) : null}

              {(data.attempts?.length ?? 0) > 0 ? <OnlineAttempts attempts={data.attempts!} events={data.events ?? []} reconciliation={data.reconciliation ?? []} /> : null}

              {data.dunning.length > 0 ? <DunningPanel invoiceId={invoiceId} /> : null}
            </div>
          </>
        )}
      </>

      {sheet === 'payment' && data ? (
        <RecordPaymentSheet invoiceId={invoiceId} dueLabel={data.invoice.dueLabel} onClose={() => setSheet(null)} onDone={() => { setSheet(null); onChanged(); void refetch(); }} />
      ) : null}
      {sheet === 'void' ? <VoidSheet invoiceId={invoiceId} onClose={() => setSheet(null)} onDone={() => { setSheet(null); onChanged(); void refetch(); }} /> : null}
      {sheet && typeof sheet === 'object' ? (
        <RefundSheet paymentId={sheet.refundPaymentId} provider={sheet.provider} refundableLabel={sheet.refundableLabel} onClose={() => setSheet(null)} onDone={() => { setSheet(null); onChanged(); void refetch(); }} />
      ) : null}
    </Drawer>
  );
}

export function RecordPaymentSheet({
  invoiceId,
  dueLabel,
  dueMinor,
  onClose,
  onDone,
}: {
  invoiceId: string;
  dueLabel: string;
  /** Prefills the amount: settling the whole balance is the common case. */
  dueMinor?: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(dueMinor && dueMinor > 0 ? (dueMinor / 100).toFixed(2) : '');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [fundsVerified, setFundsVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Money in. This endpoint takes its key in the body, so the fingerprint is
     the payment's identity and the key it mints is placed inside the body that
     gets sent. A retry after a lost response must not take the money twice. */
  const attempt = useIdempotentAttempt('billing-payment', invoiceId);
  const record = useMutation({
    mutationFn: () => {
      const payload = { amountMinor: Math.round(Number(amount) * 100), method, reference: reference.trim() || undefined };
      return api(`/admin/billing/invoices/${invoiceId}/payments`, {
        method: 'POST',
        // The key is scoped to the invoice and fingerprinted on the payment,
        // so correcting the amount before retrying is a different payment.
        body: { ...payload, idempotencyKey: attempt.keyFor(payload) },
      });
    },
    onSuccess: () => { attempt.retire(); onDone(); },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'That did not work.'),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Record payment"
      width="w-[min(420px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="cta"
            size="md"
            disabled={!amount || Number(amount) <= 0 || !fundsVerified || (method === 'upi' && !reference.trim())}
            pending={record.isPending}
            pendingLabel="Recording…"
            onClick={() => record.mutate()}
          >
            Record payment
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
        <Field label="Amount (₹)" type="number" min={0} value={amount} onChange={(e) => { setAmount(e.target.value); setFundsVerified(false); }} hint={`Outstanding: ${dueLabel}`} />
        <SelectField
          label="Method (already received)"
          value={method}
          onChange={(e) => { setMethod(e.target.value); setFundsVerified(false); }}
          options={['cash', 'card', 'bank_transfer', 'upi', 'wallet', 'voucher'].map((m) => ({
            value: m,
            label: m.replace(/_/g, ' '),
          }))}
        />
        <Field label={method === 'upi' ? 'UPI transaction reference (required)' : 'Reference'} value={reference} onChange={(e) => { setReference(e.target.value); setFundsVerified(false); }} placeholder={method === 'upi' ? 'Verified UPI transaction ID' : 'Optional receipt or transaction ID'} />
        <p className="text-[12px] text-foam-45">Manual ledger entry. This does not collect money or verify settlement with a payment provider.</p>
        <label className="flex items-start gap-2 text-[12px]">
          <input type="checkbox" checked={fundsVerified} onChange={(e) => setFundsVerified(e.target.checked)} />
          I independently verified that these funds have been received.
        </label>
        {error ? (
          <Panel tone="bad">
            <p className="px-3 py-2.5 text-[12px] leading-relaxed">{error}</p>
          </Panel>
        ) : null}
      </div>
    </Modal>
  );
}

function VoidSheet({ invoiceId, onClose, onDone }: { invoiceId: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: () => api(`/admin/billing/invoices/${invoiceId}/void`, { method: 'POST', body: { reason } }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof ApiError ? e.message : 'That did not work.'),
  });

  return (
    <ConfirmDialog
      open
      onClose={onClose}
      onConfirm={() => run.mutate()}
      title="Void this invoice"
      consequence="This cannot be undone. Void an invoice only when it was raised in error."
      confirmLabel="Void invoice"
      reasonLabel="Reason"
      reason={reason}
      onReasonChange={setReason}
      pending={run.isPending}
      error={error}
    />
  );
}

function RefundSheet({ paymentId, provider, refundableLabel, onClose, onDone }: {
  paymentId: string;
  provider: string | null;
  refundableLabel: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [entitlementReversed, setEntitlementReversed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attempt = useIdempotentAttempt('billing-refund', paymentId);
  const run = useMutation({
    mutationFn: () => {
      const body = { amountMinor: Math.round(Number(amount) * 100), reason, entitlementReversed };
      return api(`/admin/billing/payments/${paymentId}/refund`, { method: 'POST', body,
        idempotencyKey: attempt.keyFor(body) });
    },
    onSuccess: () => { attempt.retire(); onDone(); },
    onError: (e) => setError(e instanceof ApiError ? e.message : 'That did not work.'),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Refund"
      width="w-[min(420px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="md"
            disabled={!amount || Number(amount) <= 0 || reason.trim().length < 4}
            pending={run.isPending}
            pendingLabel="Working…"
            onClick={() => run.mutate()}
          >
            Issue refund
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
        <Field label="Amount (₹)" type="number" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} {...(refundableLabel ? { hint: `Up to ${refundableLabel}` } : {})} />
        {provider === 'razorpay' ? (
          <p className="text-[12px] leading-relaxed text-foam-65">
            This was paid online, so the money goes back through Razorpay to the member's card, UPI or bank. It shows as pending until Razorpay confirms it, usually within a few working days.
          </p>
        ) : null}
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} hint="Required. Recorded in the audit log." />
        <Checkbox
          checked={entitlementReversed}
          onChange={(e) => setEntitlementReversed(e.target.checked)}
          label="Also reverse this member's access and credits"
          hint="Refunding money and reversing entitlements are separate decisions. Leave this off to return the money and let the member keep what they already have."
        />
        {error ? (
          <Panel tone="bad">
            <p className="px-3 py-2.5 text-[12px] leading-relaxed">{error}</p>
          </Panel>
        ) : null}
      </div>
    </Modal>
  );
}

/** Every online attempt to collect this invoice, with the signed Razorpay
 *  events routed to it, newest first. */
function OnlineAttempts({ attempts, events, reconciliation }: {
  attempts: NonNullable<InvoiceDetail['attempts']>;
  events: NonNullable<InvoiceDetail['events']>;
  reconciliation: NonNullable<InvoiceDetail['reconciliation']>;
}) {
  const timeZone = useBranchTimeZone();
  const when = (iso: string) => formatDateTime(iso, timeZone, 'short');
  return (
    <Panel title="Online payment attempts">
      <ol className="divide-y divide-line">
        {attempts.map((attempt) => (
          <li key={attempt.id} className="px-3.5 py-2 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span>
                {attempt.channel === 'payment_link' ? 'Payment link' : 'Member checkout'} · {attempt.amountLabel}
                <span className="text-foam-45"> · {when(attempt.createdAt)} · {attempt.createdByName}</span>
              </span>
              <Chip tone={attempt.state === 'succeeded' ? 'good' : attempt.state === 'failed' ? 'bad' : attempt.state === 'needs_review' ? 'warn' : 'neutral'}>
                {ATTEMPT_LABEL[attempt.state] ?? attempt.state}
              </Chip>
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-foam-45">
              {attempt.providerOrderId ? <span>Order <span className="select-all text-foam-65">{attempt.providerOrderId}</span></span> : null}
              {attempt.providerLinkId ? <span>Link <span className="select-all text-foam-65">{attempt.providerLinkId}</span></span> : null}
              {attempt.providerPaymentId ? <span>Payment <span className="select-all text-foam-65">{attempt.providerPaymentId}</span></span> : null}
            </div>
            {attempt.failureReason && attempt.state !== 'succeeded' ? <div className="mt-0.5 text-chum">{attempt.failureReason.replace(/_/g, ' ')}</div> : null}
            {events.filter((event) => event.intentId === attempt.id).length > 0 ? (
              <ul className="mt-1 border-l border-line pl-2.5 text-foam-65">
                {events.filter((event) => event.intentId === attempt.id).map((event) => (
                  <li key={event.id}>
                    {event.type} · {when(event.receivedAt)}{event.processedAt ? '' : ' · not processed yet'}{event.note ? ` · ${event.note}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {reconciliation.filter((item) => item.state === 'open').map((item) => (
        <p key={item.id} className="border-t border-line px-3.5 py-2 text-[12px] text-flare">{item.detail} See Reconciliation.</p>
      ))}
    </Panel>
  );
}

/* ============================================================================
   Dunning — PF-BILL-005.

   The history, plus the sentence that matters most: there is no payment
   provider, so nothing here retried a charge and nothing can. A console that
   showed "attempt 2 · sent" without saying what was actually attempted would
   read as three failed charges when in fact nobody was ever charged.
   ========================================================================= */

interface DunningView {
  outstandingMinor: number;
  currency: string;
  totalSteps: number;
  attempts: Array<{
    attempt: number;
    channel: string;
    state: string;
    scheduledFor: number;
    sentAt: number | null;
    stopReason: string | null;
    retrySubmitted: boolean;
    retryOutcome: string | null;
  }>;
  nextAttemptAt: number | null;
  escalated: boolean;
  automaticCollection: { available: boolean; reason: string; message: string };
}

function DunningPanel({ invoiceId }: { invoiceId: string }) {
  const timeZone = useBranchTimeZone();
  const view = useQuery({
    queryKey: ['invoice', invoiceId, 'dunning'],
    queryFn: () => api<DunningView>(`/admin/billing/invoices/${invoiceId}/dunning`),
  });

  if (view.isLoading) return <Skeleton className="h-32" />;
  if (!view.data) return null;
  const data = view.data;

  return (
    <Panel title="Dunning">
      {!data.automaticCollection.available ? (
        <p className="border-b border-line px-3.5 py-2.5 text-[11px] leading-relaxed text-foam-45">
          {data.automaticCollection.message}
        </p>
      ) : null}
      <ul className="divide-y divide-line">
        {data.attempts.map((row) => (
          <li key={row.attempt} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[12px]">
            <span className="min-w-0 flex-1">
              Attempt {row.attempt} of {data.totalSteps} · {row.channel}
              <span className="block font-utility text-[10px] uppercase tracking-[0.1em] text-foam-35">
                {row.sentAt
                  ? `Told the member ${formatDateTime(row.sentAt, timeZone)}`
                  : `Due ${formatDateTime(row.scheduledFor, timeZone)}`}
                {/* The honest bit: what, if anything, was actually submitted. */}
                {row.retrySubmitted ? ' · charge submitted' : row.retryOutcome ? ' · no charge submitted' : ''}
                {row.stopReason ? ` · ${row.stopReason.replace(/_/g, ' ')}` : ''}
              </span>
            </span>
            <Chip
              tone={
                row.state === 'sent'
                  ? 'good'
                  : row.state === 'escalated'
                    ? 'bad'
                    : row.state === 'deferred'
                      ? 'warn'
                      : 'neutral'
              }
            >
              {row.state}
            </Chip>
          </li>
        ))}
      </ul>
      {data.nextAttemptAt ? (
        <p className="border-t border-line px-3.5 py-2.5 text-[11px] text-foam-45">
          Next reminder {formatDateTime(data.nextAttemptAt, timeZone)}.
        </p>
      ) : data.escalated ? (
        <p className="border-t border-line px-3.5 py-2.5 text-[11px] text-signal-warn">
          Escalated. The reminders are finished; this one needs somebody to call.
        </p>
      ) : null}
    </Panel>
  );
}
