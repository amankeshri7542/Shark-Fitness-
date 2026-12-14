import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { Button, Chip, Field, Label, SelectField } from '../../ui/console';

/* ============================================================================
   Automations → Messages: India DLT registration of an SMS template (S06).

   Indian operators block commercial SMS that does not match a template the
   sender registered on a DLT portal. Shark records what the gym's portal
   shows: the principal entity ID, the template ID, the header (sender ID) and
   where the registration stands. It does not register anything itself.

   The server validates the shapes (services/messaging-policy.ts); this form
   only says what each field is. "Approved" needs all three identifiers.
   ========================================================================= */

export const DLT_STATES = ['draft', 'submitted', 'approved', 'rejected'] as const;
export type DltState = (typeof DLT_STATES)[number];

export interface DltValues {
  dltEntityId: string;
  dltTemplateId: string;
  senderId: string;
  dltApprovalState: DltState;
}

/** What the API takes: blank fields are sent as null (cleared). */
export function dltBody(values: DltValues) {
  const clean = (v: string) => (v.trim() ? v.trim() : null);
  return {
    dltEntityId: clean(values.dltEntityId),
    dltTemplateId: clean(values.dltTemplateId),
    senderId: clean(values.senderId)?.toUpperCase() ?? null,
    dltApprovalState: values.dltApprovalState,
  };
}

export default function DltFields({
  values,
  onChange,
  templateId,
  wordingChanged,
  ready,
}: {
  values: DltValues;
  onChange: (next: DltValues) => void;
  /** The saved version these details describe; null for a message not saved yet. */
  templateId: string | null;
  /** True when the words differ from the saved version: its registration does not cover them. */
  wordingChanged: boolean;
  ready: boolean;
}) {
  const t = useT();
  const client = useQueryClient();
  const set = (patch: Partial<DltValues>) => onChange({ ...values, ...patch });
  const incomplete = values.dltApprovalState === 'approved' && (!values.dltEntityId.trim() || !values.dltTemplateId.trim() || !values.senderId.trim());
  const save = useMutation({
    mutationFn: () => api(`/admin/automations/templates/${templateId}/dlt`, { method: 'PATCH', body: dltBody(values) }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['automations', 'templates'] }),
  });

  return (
    <fieldset className="flex flex-col gap-3 border border-line p-3">
      <legend className="flex items-center gap-2 px-1">
        <Label>{t('dlt.title')}</Label>
        <Chip tone={ready ? 'good' : 'neutral'}>{ready ? t('dlt.ready') : t('dlt.notReady')}</Chip>
      </legend>
      <p className="text-[12px] leading-relaxed text-foam-65">{t('dlt.intro')}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label={t('dlt.entityId')}
          hint={t('dlt.entityIdHint')}
          inputMode="numeric"
          maxLength={40}
          value={values.dltEntityId}
          onChange={(e) => set({ dltEntityId: e.target.value })}
        />
        <Field
          label={t('dlt.templateId')}
          hint={t('dlt.templateIdHint')}
          inputMode="numeric"
          maxLength={40}
          value={values.dltTemplateId}
          onChange={(e) => set({ dltTemplateId: e.target.value })}
        />
        <Field
          label={t('dlt.senderId')}
          hint={t('dlt.senderIdHint')}
          maxLength={12}
          value={values.senderId}
          onChange={(e) => set({ senderId: e.target.value.toUpperCase() })}
        />
        <SelectField
          label={t('dlt.state')}
          value={values.dltApprovalState}
          onChange={(e) => set({ dltApprovalState: e.target.value as DltState })}
          options={DLT_STATES.map((state) => ({ value: state, label: t(`dlt.state.${state}`) }))}
        />
      </div>
      {incomplete ? <p className="text-[12px] text-flare">{t('dlt.approvedNeeds')}</p> : null}
      {wordingChanged ? <p className="text-[11px] text-foam-45">{t('dlt.newVersion')}</p> : null}
      {templateId && !wordingChanged ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={incomplete} pending={save.isPending} pendingLabel={t('dlt.saving')} onClick={() => save.mutate()}>
            {t('dlt.save')}
          </Button>
          {save.isSuccess ? (
            <span role="status" className="text-[12px] text-foam-65">
              {t('dlt.saved')}
            </span>
          ) : null}
        </div>
      ) : null}
      {save.isError ? (
        <p role="alert" className="text-[12px] text-chum">
          {save.error instanceof ApiError ? save.error.message : t('dlt.failed')}
        </p>
      ) : null}
    </fieldset>
  );
}
