import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DATA_ENTITIES,
  DATA_FIELDS,
  DATA_IMPORT_LIMITS,
  IMPORTABLE_MEMBERSHIP_STATES,
  type DataEntity,
  type DataImportPreview,
  type DataImportResult,
  type DataImportRunView,
  type DataMappingView,
  type DataRowResult,
} from '@shark/contracts/data-exchange';
import { decodeCsvBytes, parseCsv } from '@shark/domain';
import { formatDateTime } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-errors';
import { useIdempotentAttempt } from '../../lib/idempotent-attempt';
import { useT, type T } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useBranchTimeZone } from '../../lib/store';
import { Button, Chip, EmptyState, Field, Panel, Segmented, SelectField, Skeleton, Table, TableScroll, TD, TH, THead, TR, type Tone } from '../../ui/console';
import { LoadError } from '../Trainer';
import { useDataBranch } from './shared';

/* ============================================================================
   CSV import (S09): pick what, the branch and the source, choose a file,
   map its columns, check the dry run, then confirm. The confirm sends the
   exact body the dry run checked, with its preview token and one
   Idempotency-Key, so a retry of a lost answer never imports twice. Any
   change after the check asks for a new check.
   ========================================================================= */

/** Rows the dry run table shows; the summary counts every row. */
const SHOWN_ROWS = 200;
/** Distinct plan names offered for mapping. */
const PLAN_LABELS_SHOWN = 30;

const ACTION_TONE: Record<DataRowResult['action'], Tone> = {
  create: 'good',
  update: 'accent',
  unchanged: 'neutral',
  rejected: 'bad',
  skipped: 'warn',
};

interface Product {
  id: string;
  name: string;
  kind: string;
  status: string;
}

export function DataImport() {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const { branchId, picker } = useDataBranch(false);
  const [entity, setEntity] = useState<DataEntity>('members');
  const [source, setSource] = useState('');
  const [file, setFile] = useState<{ name: string; csv: string } | null>(null);
  const [fileError, setFileError] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [planMap, setPlanMap] = useState<Record<string, string>>({});
  const [stateMap, setStateMap] = useState<Record<string, string>>({});
  const [mappingName, setMappingName] = useState('');
  const [savedMappingId, setSavedMappingId] = useState('');
  const [checked, setChecked] = useState<{ body: string; preview: DataImportPreview } | null>(null);
  const [result, setResult] = useState<DataImportResult | null>(null);
  const reads = useRef(0);
  const attempt = useIdempotentAttempt('data-import');

  const mappings = useQuery({ queryKey: ['data', 'mappings'], queryFn: () => api<{ items: DataMappingView[] }>('/admin/data/mappings') });
  const runs = useQuery({ queryKey: ['data', 'imports'], queryFn: () => api<{ items: DataImportRunView[] }>('/admin/data/imports') });
  const products = useQuery({
    enabled: entity === 'memberships',
    queryKey: ['data', 'products'],
    queryFn: () => api<{ items: Product[] }>('/admin/billing/products'),
  });

  // The file's own rows, read here only for its header and plan names; the
  // server reads the file again and is the one that judges it.
  const table = useMemo(() => {
    if (!file) return null;
    try {
      return parseCsv(file.csv, DATA_IMPORT_LIMITS);
    } catch {
      return null;
    }
  }, [file]);
  const headers = table?.[0] ?? [];
  const fields: readonly string[] = DATA_FIELDS[entity];
  const planHeader = mapping.plan;
  const planLabels = useMemo(() => {
    if (!table || entity !== 'memberships' || !planHeader) return [];
    const at = table[0]!.indexOf(planHeader);
    if (at < 0) return [];
    return [...new Set(table.slice(1).map((row) => (row[at] ?? '').trim()).filter(Boolean))].slice(0, PLAN_LABELS_SHOWN);
  }, [table, entity, planHeader]);
  // State words in the file that are not one of ours (`Active` is; `Live` is not): each needs a match.
  const stateHeader = mapping.state;
  const stateWords = useMemo(() => {
    if (!table || entity !== 'memberships' || !stateHeader) return [];
    const at = table[0]!.indexOf(stateHeader);
    if (at < 0) return [];
    const ours = new Set<string>(IMPORTABLE_MEMBERSHIP_STATES);
    return [...new Set(table.slice(1).map((row) => (row[at] ?? '').trim()).filter((word) => word && !ours.has(word.toLowerCase())))].slice(0, PLAN_LABELS_SHOWN);
  }, [table, entity, stateHeader]);

  const body = branchId && file && source.trim()
    ? { entity, branchId, externalSource: source.trim(), csv: file.csv, mapping, planMap, stateMap }
    : null;
  const bodyKey = body ? JSON.stringify(body) : '';
  const stale = Boolean(checked && checked.body !== bodyKey);

  const preview = useMutation({
    mutationFn: (sent: NonNullable<typeof body>) => api<DataImportPreview>('/admin/data/imports/preview', { method: 'POST', body: sent }),
    onSuccess: (answer, sent) => {
      setChecked({ body: JSON.stringify(sent), preview: answer });
      setResult(null);
    },
  });
  const commit = useMutation({
    mutationFn: () => {
      const sent = { ...JSON.parse(checked!.body), previewToken: checked!.preview.previewToken, confirmed: true };
      return api<DataImportResult>('/admin/data/imports/commit', { method: 'POST', body: sent, idempotencyKey: attempt.keyFor(sent) });
    },
    onSuccess: (answer) => {
      attempt.retire();
      setResult(answer);
      setChecked(null);
      void queryClient.invalidateQueries({ queryKey: ['data', 'imports'] });
    },
  });
  const saveMapping = useMutation({
    mutationFn: () =>
      api<DataMappingView>('/admin/data/mappings', {
        method: 'POST',
        body: { entity, name: mappingName.trim(), externalSource: source.trim(), mapping, planMap, stateMap },
      }),
    onSuccess: (saved) => {
      setSavedMappingId(saved.id);
      void queryClient.invalidateQueries({ queryKey: ['data', 'mappings'] });
    },
  });
  const deleteMapping = useMutation({
    mutationFn: (id: string) => api(`/admin/data/mappings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSavedMappingId('');
      void queryClient.invalidateQueries({ queryKey: ['data', 'mappings'] });
    },
  });

  if (mappings.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('data.import.runs.loading')}>
        <Skeleton className="h-11" />
        <Skeleton className="h-32" />
      </div>
    );
  }
  if (mappings.error || !mappings.data) {
    return <LoadError t={t} title={t('data.import.runs.error')} error={mappings.error} onRetry={() => void mappings.refetch()} />;
  }

  const savedForEntity = mappings.data.items.filter((item) => item.entity === entity);

  const chooseEntity = (next: DataEntity) => {
    setEntity(next);
    setMapping(autoMapping(headers, DATA_FIELDS[next]));
    setPlanMap({});
    setStateMap({});
    setSavedMappingId('');
    setChecked(null);
  };

  const applySaved = (id: string) => {
    setSavedMappingId(id);
    const saved = savedForEntity.find((item) => item.id === id);
    if (!saved) return;
    setSource(saved.externalSource);
    setMapping(saved.mapping);
    setPlanMap(saved.planMap);
    setStateMap(saved.stateMap);
    setMappingName(saved.name);
  };

  const readFile = (picked: File | undefined) => {
    const read = ++reads.current;
    setFile(null);
    setFileError('');
    setChecked(null);
    setResult(null);
    if (!picked) return;
    if (picked.size > DATA_IMPORT_LIMITS.maxBytes) {
      setFileError(t('data.import.fileTooBig'));
      return;
    }
    void picked
      .arrayBuffer()
      .then((buffer) => {
        if (read !== reads.current) return;
        const decoded = decodeCsvBytes(new Uint8Array(buffer));
        if (!decoded.ok) {
          setFileError(t('data.import.fileUnreadable'));
          return;
        }
        setFile({ name: picked.name, csv: decoded.text });
        if (!savedMappingId) setMapping(autoMapping(headerOf(decoded.text), DATA_FIELDS[entity]));
      })
      .catch(() => {
        if (read === reads.current) setFileError(t('data.import.fileUnreadable'));
      });
  };

  const shown = checked?.preview.rows.slice(0, SHOWN_ROWS) ?? [];
  const changing = checked ? checked.preview.summary.create + checked.preview.summary.update : 0;

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="text-[13px] leading-relaxed text-foam-65">{t('data.import.intro')}</p>
      <Segmented<DataEntity>
        label={t('data.entity')}
        size="md"
        value={entity}
        onChange={chooseEntity}
        options={DATA_ENTITIES.map((value) => ({ value, label: t(`data.entity.${value}`) }))}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {picker}
        {savedForEntity.length > 0 ? (
          <SelectField
            label={t('data.import.savedMapping')}
            value={savedMappingId}
            onChange={(event) => applySaved(event.target.value)}
            options={[{ value: '', label: t('data.import.savedMapping.none') }, ...savedForEntity.map((item) => ({ value: item.id, label: item.name }))]}
          />
        ) : null}
        <Field
          label={t('data.import.source')}
          hint={t('data.import.sourceHint')}
          value={source}
          maxLength={40}
          onChange={(event) => setSource(event.target.value)}
        />
        <Field
          label={t('data.import.file')}
          hint={file ? t('data.import.fileChosen', { name: file.name, rows: Math.max((table?.length ?? 1) - 1, 0) }) : t('data.import.fileHint')}
          error={fileError || undefined}
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => readFile(event.target.files?.[0])}
        />
      </div>

      {file ? (
        <Panel title={t('data.import.mapping.title')}>
          <div className="flex flex-col gap-3 p-3.5">
            <p className="text-[12px] text-foam-65">{t('data.import.mapping.hint')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((field) => (
                <SelectField
                  key={field}
                  label={fieldLabel(t, field)}
                  value={mapping[field] ?? ''}
                  onChange={(event) => setMapping(withEntry(mapping, field, event.target.value))}
                  options={[{ value: '', label: t('data.import.mapping.unmapped') }, ...headers.map((header) => ({ value: header, label: header }))]}
                />
              ))}
            </div>
            {entity === 'memberships' && planLabels.length > 0 ? (
              <div className="flex flex-col gap-2">
                <h3 className="font-utility text-[11px] font-semibold uppercase tracking-[0.12em]">{t('data.import.plans.title')}</h3>
                <p className="text-[12px] text-foam-65">{t('data.import.plans.hint')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {planLabels.map((label) => (
                    <SelectField
                      key={label}
                      label={t('data.import.plans.for', { label })}
                      value={planMap[label] ?? ''}
                      onChange={(event) => setPlanMap(withEntry(planMap, label, event.target.value))}
                      options={[
                        { value: '', label: t('data.import.plans.byName') },
                        ...(products.data?.items ?? []).filter((product) => product.kind === 'membership').map((product) => ({ value: product.id, label: product.name })),
                      ]}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            {entity === 'memberships' && stateWords.length > 0 ? (
              <div className="flex flex-col gap-2">
                <h3 className="font-utility text-[11px] font-semibold uppercase tracking-[0.12em]">{t('data.import.states.title')}</h3>
                <p className="text-[12px] text-foam-65">{t('data.import.states.hint')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {stateWords.map((word) => (
                    <SelectField
                      key={word}
                      label={t('data.import.states.for', { word })}
                      value={stateMap[word] ?? ''}
                      onChange={(event) => setStateMap(withEntry(stateMap, word, event.target.value))}
                      options={[
                        { value: '', label: t('data.import.states.none') },
                        ...IMPORTABLE_MEMBERSHIP_STATES.map((state) => ({ value: state, label: t(`data.import.state.${state}`) })),
                      ]}
                    />
                  ))}
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap items-end gap-2">
              <Field label={t('data.import.mapping.name')} value={mappingName} maxLength={60} onChange={(event) => setMappingName(event.target.value)} />
              <Button
                disabled={!online || !mappingName.trim() || !source.trim()}
                pending={saveMapping.isPending}
                onClick={() => saveMapping.mutate()}
              >
                {t('data.import.mapping.save')}
              </Button>
              {savedMappingId ? (
                <Button variant="ghost" disabled={!online} pending={deleteMapping.isPending} onClick={() => deleteMapping.mutate(savedMappingId)}>
                  {t('data.import.mapping.delete')}
                </Button>
              ) : null}
            </div>
            {saveMapping.isSuccess ? <p role="status" className="text-[12px] text-kelp">{t('data.import.mapping.saved')}</p> : null}
            {saveMapping.error || deleteMapping.error ? (
              <p role="alert" className="text-[12px] text-chum">{errorText(saveMapping.error ?? deleteMapping.error, t('data.failed'))}</p>
            ) : null}
          </div>
        </Panel>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="md" disabled={!online || !body} pending={preview.isPending} pendingLabel={t('data.import.previewing')} onClick={() => body && preview.mutate(body)}>
          {t('data.import.preview')}
        </Button>
        {checked && !stale && changing > 0 ? (
          <Button variant="cta" size="md" disabled={!online} pending={commit.isPending} pendingLabel={t('data.import.committing')} onClick={() => commit.mutate()}>
            {t('data.import.commit', { count: changing })}
          </Button>
        ) : null}
      </div>
      {preview.error ? <p role="alert" className="text-[12px] text-chum">{errorText(preview.error, t('data.failed'))}</p> : null}
      {commit.error ? <p role="alert" className="text-[12px] text-chum">{errorText(commit.error, t('data.failed'))}</p> : null}
      {stale ? <p role="status" className="text-[12px] text-flare">{t('data.import.stale')}</p> : null}
      {result ? <p role="status" className="text-[13px] text-kelp">{t('data.import.done', { create: result.summary.create, update: result.summary.update })}</p> : null}

      {checked ? (
        <section className="flex flex-col gap-2">
          <p role="status" className="text-[13px]">{t('data.import.summary', { ...checked.preview.summary })}</p>
          {changing === 0 ? <p className="text-[12px] text-foam-65">{t('data.import.nothing')}</p> : null}
          <TableScroll>
            <Table label={t('data.import.rows.label')}>
              <THead>
                <TH>{t('data.import.rows.line')}</TH>
                <TH>{t('data.import.rows.id')}</TH>
                <TH>{t('data.import.rows.action')}</TH>
                <TH>{t('data.import.rows.detail')}</TH>
              </THead>
              <tbody>
                {shown.map((row) => (
                  <TR key={row.row}>
                    <TD>{row.row}</TD>
                    <TD>{row.externalId ?? '—'}</TD>
                    <TD>
                      <Chip tone={ACTION_TONE[row.action]}>{t(`data.import.action.${row.action}`)}</Chip>
                    </TD>
                    <TD>{rowDetail(t, row)}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
          {checked.preview.rows.length > SHOWN_ROWS ? (
            <p className="text-[12px] text-foam-45">{t('data.import.rows.more', { shown: SHOWN_ROWS, total: checked.preview.rows.length })}</p>
          ) : null}
        </section>
      ) : null}

      <Panel title={t('data.import.runs.title')}>
        {runs.isLoading ? (
          <div className="p-3.5" aria-label={t('data.import.runs.loading')}>
            <Skeleton className="h-16" />
          </div>
        ) : runs.error || !runs.data ? (
          <LoadError t={t} title={t('data.import.runs.error')} error={runs.error} onRetry={() => void runs.refetch()} />
        ) : runs.data.items.length === 0 ? (
          <EmptyState title={t('data.import.runs.empty.title')} body={t('data.import.runs.empty.body')} />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {runs.data.items.map((run) => (
              <li key={run.id} className="flex flex-col gap-0.5 p-3.5 text-[12px]">
                <span className="font-semibold">{t('data.import.runs.row', { entity: t(`data.entity.${run.entity}`), source: run.externalSource })}</span>
                <span className="text-foam-65">{t('data.import.runs.counts', { create: run.summary.create, update: run.summary.update, rejected: run.summary.rejected })}</span>
                <span className="text-foam-45">
                  {formatDateTime(run.createdAt, timeZone)}
                  {run.actorName ? ` · ${run.actorName}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

/** Headers named exactly like a field (any case) map themselves. */
export function autoMapping(headers: readonly string[], fields: readonly string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const field of fields) {
    const header = headers.find((candidate) => candidate.trim().toLowerCase() === field.toLowerCase());
    if (header) mapping[field] = header;
  }
  return mapping;
}

/** The file's header row, or none when the server will refuse the file anyway. */
function headerOf(csv: string): string[] {
  try {
    return parseCsv(csv, DATA_IMPORT_LIMITS)[0] ?? [];
  } catch {
    return [];
  }
}

function withEntry(map: Record<string, string>, key: string, value: string): Record<string, string> {
  const next = { ...map };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

export function fieldLabel(t: T, field: string): string {
  return t(`data.field.${field}` as Parameters<T>[0]);
}

function rowDetail(t: T, row: DataRowResult): string {
  const changes = row.changes.map((change) =>
    t('data.import.change', { field: fieldLabel(t, change.field), from: change.from ?? t('data.import.blank'), to: change.to ?? t('data.import.blank') }),
  );
  return [...changes, ...row.messages].join(' ') || '—';
}
