import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { DATA_ENTITIES, type DataEntity } from '@shark/contracts/data-exchange';
import { api } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-errors';
import { isNotLicensed } from '../../lib/membership-changes';
import { useT } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { Button, Field, Segmented } from '../../ui/console';
import { LoadError } from '../Trainer';
import { downloadCsv, useDataBranch } from './shared';

/* ============================================================================
   CSV export (S09). Members, memberships or visits of one branch or of every
   branch the person may see, in the import's own columns, so the file maps
   itself when it comes back. The server writes it formula-safe; the console
   only saves what it was given. Exporting asks for a fresh sign-in.
   ========================================================================= */

export function DataExport() {
  const t = useT();
  const online = useOnline();
  const errorText = useApiErrorText();
  const { branchId, picker } = useDataBranch(true);
  const [entity, setEntity] = useState<DataEntity>('members');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const run = useMutation({
    mutationFn: () =>
      api<{ filename: string; csv: string; rows: number }>('/admin/data/exports', {
        method: 'POST',
        body: { entity, branchId, from: entity === 'attendance' && from ? from : null, to: entity === 'attendance' && to ? to : null },
      }),
    onSuccess: (answer) => downloadCsv(answer.csv, answer.filename),
  });

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="text-[13px] leading-relaxed text-foam-65">{t('data.export.intro')}</p>
      <Segmented<DataEntity>
        label={t('data.entity')}
        size="md"
        value={entity}
        onChange={(next) => {
          setEntity(next);
          run.reset();
        }}
        options={DATA_ENTITIES.map((value) => ({ value, label: t(`data.entity.${value}`) }))}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {picker}
        {entity === 'attendance' ? (
          <>
            <Field label={t('data.from')} hint={t('data.export.rangeHint')} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            <Field label={t('data.to')} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
          </>
        ) : null}
      </div>
      <p className="text-[12px] text-foam-45">{t('data.export.safety')}</p>
      <div>
        <Button variant="cta" size="md" disabled={!online} pending={run.isPending} pendingLabel={t('data.export.pending')} onClick={() => run.mutate()}>
          {t('data.export.submit')}
        </Button>
      </div>
      {run.data ? <p role="status" className="text-[13px]">{t('data.export.done', { count: run.data.rows })}</p> : null}
      {run.error ? (
        isNotLicensed(run.error) ? (
          <LoadError t={t} title={t('data.failed')} error={run.error} onRetry={() => run.reset()} />
        ) : (
          <p role="alert" className="text-[12px] text-chum">{errorText(run.error, t('data.failed'))}</p>
        )
      ) : null}
    </div>
  );
}
