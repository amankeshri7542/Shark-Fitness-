import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { Button, Label, TextAreaField, Toolbar } from '../../ui/console';

/**
 * A member's correction request in the privacy queue (S08). The member says
 * which detail is wrong and what it should be; staff make the change in the
 * member's record themselves and record here that it was made, or why not.
 * Nothing is rewritten from the member's text, which could say anything.
 * The decision needs `settings.manage` (the server checks) and is audited.
 */
export function CorrectionDecision({
  requestId,
  field,
  value,
  open,
  onDone,
  onError,
}: {
  requestId: string;
  field: string | null;
  value: string | null;
  open: boolean;
  onDone: (message: string) => void;
  onError: (err: unknown) => void;
}) {
  const t = useT();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (decision: 'corrected' | 'refused') =>
      api<{ state: string }>(`/admin/privacy/requests/${encodeURIComponent(requestId)}/correction`, {
        method: 'POST',
        body: { decision, note: note.trim() },
      }),
    onSuccess: () => {
      setNote('');
      onDone(t('privacyCorrection.done'));
    },
    onError,
  });
  const ready = note.trim().length >= 4 && !decide.isPending;

  return (
    <div className="flex flex-col gap-3 border-t border-line px-3.5 py-3">
      <div className="flex flex-wrap gap-6 text-[12px]">
        <div>
          <Label>{t('privacyCorrection.field')}</Label>
          <div className="mt-1">{field ? field.replace(/_/g, ' ') : null}</div>
        </div>
        <div className="min-w-0 flex-1">
          <Label>{t('privacyCorrection.value')}</Label>
          <div className="mt-1 whitespace-pre-wrap break-words">{value ?? t('privacyCorrection.erased')}</div>
        </div>
      </div>
      {open ? (
        <>
          <p className="text-[11px] leading-relaxed text-foam-45">{t('privacyCorrection.howTo')}</p>
          <TextAreaField
            label={t('privacyCorrection.note')}
            hint={t('privacyCorrection.noteHint')}
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <Toolbar>
            <Button variant="cta" disabled={!ready} onClick={() => decide.mutate('corrected')}>
              {t('privacyCorrection.corrected')}
            </Button>
            <Button variant="outline" disabled={!ready} onClick={() => decide.mutate('refused')}>
              {t('privacyCorrection.refused')}
            </Button>
          </Toolbar>
        </>
      ) : (
        <p className="text-[12px] text-foam-50">{t('privacyCorrection.closed')}</p>
      )}
    </div>
  );
}
