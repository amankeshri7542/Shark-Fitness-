/**
 * Billing, the plan sheet, payment progress and credits (S08). English, the
 * source; Hindi is hi-billing.ts. Loaded with Billing (lib/i18n-screen.ts).
 * Plan, invoice and pack names, amounts and the gym's own notes come from the
 * API as written (K-70).
 */
export const billingEn = {
  'billing.error.title': 'Could not load billing',
  'billing.error.body': 'The connection did not answer. Nothing has changed.',
  'billing.outstanding': 'Outstanding balance',
  'billing.testMode': 'Test mode',
  'billing.testModeBody': 'Online payments use Razorpay test mode. No real money moves.',
  'billing.plan.title': 'Your plan',
  'billing.plan.state':
    '{state, select, active {active} grace {grace} pending_payment {pending payment} frozen {frozen} expired {expired} suspended {suspended} cancelled {cancelled} other {{state}}}',
  'billing.plan.ends': 'Term ends {date}',
  'billing.plan.noEnd': 'No fixed end date',
  'billing.plan.pendingOnline': 'This plan is not active yet. It starts as soon as its invoice below is paid, here or at reception.',
  'billing.plan.pendingDesk': 'This plan is not active yet. Pay at reception; it activates after staff record the full payment.',
  'billing.plan.renewOnline':
    'Renew here once this term has ended, or at reception. Automatic renewal and collection are not available.',
  'billing.plan.renewDesk': 'Renew at reception. Automatic renewal and collection are not available.',
  'billing.plan.renew': 'Renew',
  'billing.plan.none.title': 'No plan yet',
  'billing.plan.none.online': 'Choose a plan and pay for it here, or speak with the front desk.',
  'billing.plan.none.desk': 'Speak with the front desk to get started with a membership.',
  'billing.plan.choose': 'Choose a plan',
  'billing.invoices.title': 'Invoices',
  'billing.invoices.empty.title': 'Nothing billed yet',
  'billing.invoices.empty.body': 'Invoices will appear here once you have a plan or make a purchase.',
  'billing.invoice.dates': '{issued} · due {due}',
  'billing.invoice.state':
    '{state, select, open {open} partially_paid {partially paid} paid {paid} overdue {overdue} void {void} partially_refunded {partially refunded} refunded {refunded} other {{state}}}',
  'billing.invoice.payNowLabel': 'Pay {amount} now for invoice {number}',
  'billing.invoice.payNow': 'Pay {amount} now',
  'billing.invoice.orDesk': 'or at reception',
  'billing.invoice.payDesk': 'Pay {amount} at reception. Online payment is unavailable.',
  'billing.invoice.target': 'invoice {number}',
  'billing.invoice.document': 'Invoice',
  'billing.download': 'Download',
  'billing.print': 'Print / PDF',
  'billing.receipts.title': 'Payment records',
  'billing.receipts.download': 'Download record',

  'billing.checkout.opening.title': 'Opening payment',
  'billing.checkout.opening.body': 'Opening the secure Razorpay window for {what}…',
  'billing.checkout.confirming.title': 'Confirming payment',
  'billing.checkout.confirming.body': 'Checking with Razorpay that the payment for {what} went through. You will not be charged twice.',
  'billing.checkout.confirming.slow':
    'The bank is taking longer than usual. You can leave this screen; Billing updates by itself when it is confirmed.',
  'billing.checkout.paid.title': 'Paid',
  'billing.checkout.paid.amount': '{amount} received for {what}.',
  'billing.checkout.paid.active': '{what} is active.',
  'billing.checkout.paid.view': 'View receipt',
  'billing.checkout.paid.download': 'Download receipt',
  'billing.checkout.done': 'Done',
  'billing.checkout.review.title': 'Payment received, being checked',
  'billing.checkout.review.body':
    'Razorpay reports a payment for {what} that did not match it exactly, so the gym will check it by hand. Do not pay again; reception will contact you if anything is needed.',
  'billing.checkout.dismissed.title': 'Payment not completed',
  'billing.checkout.dismissed.body': 'You closed the payment window. Nothing was charged for {what}.',
  'billing.checkout.failed.title': 'Payment did not go through',
  'billing.checkout.retry': 'Try again',
  'billing.checkout.notNow': 'Not now',
  'billing.checkout.atDesk': 'You can also pay at reception.',
  'billing.checkout.reason.failedFallback':
    'The payment did not go through. If money left your account, your bank returns it automatically.',
  'billing.checkout.reason.scriptFailed':
    'The secure payment window could not load. Check your connection and try again. Nothing was charged.',
  'billing.checkout.reason.offline': 'You are offline. Nothing was charged. Try again when you are connected.',
  'billing.checkout.reason.expired':
    'This payment request is out of date because the amount owed changed. Try again to pay the current amount.',

  'billing.plans.renew': 'Renew your plan',
  'billing.plans.choose': 'Choose a plan',
  'billing.plans.error.title': 'Could not load plans',
  'billing.plans.error.body': 'Nothing has changed. Try again, or ask at reception.',
  'billing.plans.none': 'No plans can be bought in the app right now. Reception can set one up for you.',
  'billing.plans.legend': 'Plans',
  'billing.plans.noEnd': 'No fixed end date',
  'billing.plans.months': '{count, plural, one {# month} other {# months}}',
  'billing.plans.days': '{count, plural, one {# day} other {# days}}',
  'billing.plans.youPay': 'What you pay',
  'billing.plans.gst': 'GST',
  'billing.plans.total': 'Total today',
  'billing.plans.terms':
    'The plan starts today and becomes active once the payment is confirmed. It does not renew or charge you automatically.',
  'billing.plans.cancellation': 'Cancellation: {terms}',
  'billing.plans.pay': 'Pay {amount}',
  'billing.plans.payNoAmount': 'Pay',
  'billing.plans.notNow': 'Not now',

  'billing.credits.title': 'Credits',
  'billing.credits.kind': '{kind, select, pt {Personal training sessions} other {Class credits}}',
  'billing.credits.expires': '{count, plural, one {# expires} other {# expire}} on {date}',
  'billing.credits.noExpiry': 'No expiry date',
  'billing.credits.none': 'None to use',
  'billing.credits.rules':
    'Credits are used earliest expiry first. Cancel a class before its deadline and the credit comes back with its original expiry date. A late cancellation or a missed class uses the credit.',
  'billing.credits.failed': 'That did not go through. Nothing was bought or charged. Try again.',
  'billing.credits.packState':
    '{state, select, pending_payment {Waiting for payment} active {Active} partially_refunded {Part refunded} refunded {Refunded} void {Cancelled} other {{state}}}',
  'billing.credits.pending': 'Invoice {number}. The {units} credits are added once it is paid.',
  'billing.credits.left': '{remaining} of {units} left',
  'billing.credits.leftExpires': '{remaining} of {units} left · expires {date}',
  'billing.credits.leftExpired': '{remaining} of {units} left · expired {date}',
  'billing.credits.payNow': 'Pay {amount} now',
  'billing.credits.buy': 'Buy a pack',
  'billing.credits.offer':
    '{units} {kind, select, pt {sessions} other {credits}} · {price} each · use within {days} days',
  'billing.credits.buyLabel': 'Buy {name} for {amount}',
  'billing.credits.noneOnSale': 'No packs are on sale right now.',
  'billing.credits.history': 'Credit history',
  'billing.credits.entryKind': '{kind, select, pt {PT} other {class}}',
  'billing.credits.entryExpires': 'expires {date}',
  'billing.credits.entryExpired': 'expired {date}',
  'billing.credits.noActivity': 'No credit activity yet.',
  'billing.credits.sheet': 'Buy {name}',
  'billing.credits.sheetTitle': 'Buy {name}?',
  'billing.credits.total': 'Total',
  'billing.credits.what':
    '{units} {kind, select, pt {personal training sessions} other {class credits}}, to use within {days} days of payment.',
  'billing.credits.payOnline': 'You pay online next; the credits are added when the payment is confirmed.',
  'billing.credits.payDesk': 'You pay at reception; the credits are added when they record it.',
  'billing.credits.refunds':
    'Refunds: if you have used none, the full amount. If you have used some, the unused credits at {price} each. Expired credits are not refundable.',
  'billing.credits.raising': 'Raising the invoice…',
  'billing.credits.continue': 'Continue to pay {amount}',
  'billing.credits.raise': 'Raise the invoice',
} as const;

export type BillingKey = keyof typeof billingEn;
