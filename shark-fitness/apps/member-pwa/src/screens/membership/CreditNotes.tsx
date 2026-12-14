import { useQuery } from '@tanstack/react-query';
import type { CreditNoteRecord } from '@shark/contracts';
import { formatCalendarDate, formatMoney } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { MEMBERSHIP_API, MEMBERSHIP_QK } from '../../lib/membership-changes';
import { ChangeScreen, LoadFailure, LoadingRows } from '../../ui/MembershipStates';
import { EmptyState, Panel } from '../../ui/primitives';

/* ============================================================================
   Credit notes (S04): what a move to a cheaper plan credited, each against
   the invoice it corrects, with its GST. A credit note records money owed
   back; it is never cash paid out automatically, and the screen says so.
   ========================================================================= */

export default function CreditNotesScreen() {
  const t = useT();
  const query = useQuery({
    queryKey: MEMBERSHIP_QK.creditNotes,
    queryFn: () => api<{ items: CreditNoteRecord[] }>(`${MEMBERSHIP_API}/credit-notes`),
  });
  return (
    <ChangeScreen title={t('creditNotes.title')}>
      {query.isLoading ? (
        <LoadingRows />
      ) : query.error || !query.data ? (
        <LoadFailure error={query.error} title={t('creditNotes.error.title')} onRetry={() => void query.refetch()} />
      ) : query.data.items.length === 0 ? (
        <EmptyState title={t('creditNotes.empty.title')} body={t('creditNotes.empty.body')} />
      ) : (
        <>
          <p className="text-[13px] leading-relaxed text-foam-65">{t('creditNotes.intro')}</p>
          <ul className="flex flex-col gap-2">
            {query.data.items.map((note) => (
              <li key={note.id}>
                <Panel>
                  <div className="flex flex-col gap-1.5 p-4 text-[13px]">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-utility text-[11px] uppercase tracking-[0.1em] text-foam-45">{note.number}</span>
                      <span className="font-display text-[16px]">{formatMoney(note.totalMinor, note.currency)}</span>
                    </div>
                    <p>
                      {note.kind === 'gst_credit_note' ? t('creditNotes.kind.gst') : t('creditNotes.kind.plain')}
                      {' · '}
                      {t('creditNotes.against', { invoice: note.invoiceNumber, date: formatCalendarDate(note.issuedOn) })}
                    </p>
                    <p className="text-foam-65">
                      {t('creditNotes.tax', { taxable: formatMoney(note.taxableMinor, note.currency), tax: formatMoney(note.taxMinor, note.currency) })}
                    </p>
                    <p className="text-foam-45">{note.reason}</p>
                  </div>
                </Panel>
              </li>
            ))}
          </ul>
        </>
      )}
    </ChangeScreen>
  );
}
