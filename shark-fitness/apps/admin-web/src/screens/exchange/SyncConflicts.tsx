import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SYNC_ADAPTERS, type SyncAdapterKind, type SyncConflictView, type SyncConnectionView } from '@shark/contracts/data-exchange';
import { formatDateTime } from '@shark/domain/format';
import { api } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-errors';
import { useT } from '../../lib/i18n';
import { useOnline } from '../../lib/realtime';
import { useBranchTimeZone } from '../../lib/store';
import { Button, Checkbox, EmptyState, Field, Panel, SelectField, Skeleton, Table, TableScroll, TD, TH, THead, TR } from '../../ui/console';
import { LoadError } from '../Trainer';
import { fieldLabel } from './DataImport';
import { useDataBranch } from './shared';

/* ============================================================================
   Sync and conflicts (S09). Connections to other gym software: sync on
   demand, pause, and an hourly schedule that stays off until the owner turns
   it on. The conflict queue lists records changed on both sides; each waits,
   unsynced, until someone keeps ours, takes theirs, chooses field by field,
   or dismisses it.
   ========================================================================= */

const ADAPTER_LABEL = { mock_gym_software: 'data.sync.adapter.mockGymSoftware' } as const satisfies Record<SyncAdapterKind, string>;

export function SyncConflicts() {
  const t = useT();
  const connections = useQuery({ queryKey: ['data', 'sync', 'connections'], queryFn: () => api<{ items: SyncConnectionView[] }>('/admin/data/sync/connections') });
  const conflicts = useQuery({ queryKey: ['data', 'sync', 'conflicts'], queryFn: () => api<{ items: SyncConflictView[] }>('/admin/data/sync/conflicts?state=open') });

  if (connections.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('data.sync.connections.loading')}>
        <Skeleton className="h-16" />
        <Skeleton className="h-32" />
      </div>
    );
  }
  if (connections.error || !connections.data) {
    return <LoadError t={t} title={t('data.sync.connections.error')} error={connections.error} onRetry={() => void connections.refetch()} />;
  }

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <p className="text-[13px] leading-relaxed text-foam-65">{t('data.sync.intro')}</p>
      <Panel title={t('data.sync.connections.title')}>
        {connections.data.items.length === 0 ? (
          <EmptyState title={t('data.sync.connections.empty.title')} body={t('data.sync.connections.empty.body')} />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {connections.data.items.map((connection) => (
              <ConnectionRow key={connection.id} connection={connection} />
            ))}
          </ul>
        )}
      </Panel>
      <AddConnection />
      <Panel title={t('data.sync.conflicts.title')}>
        {conflicts.isLoading ? (
          <div className="p-3.5" aria-label={t('data.sync.conflicts.loading')}>
            <Skeleton className="h-24" />
          </div>
        ) : conflicts.error || !conflicts.data ? (
          <LoadError t={t} title={t('data.sync.conflicts.error')} error={conflicts.error} onRetry={() => void conflicts.refetch()} />
        ) : conflicts.data.items.length === 0 ? (
          <EmptyState title={t('data.sync.conflicts.empty.title')} body={t('data.sync.conflicts.empty.body')} />
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {conflicts.data.items.map((conflict) => (
              <ConflictCard key={conflict.id} conflict={conflict} />
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function useRefreshSync() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['data', 'sync'] });
  };
}

function ConnectionRow({ connection }: { connection: SyncConnectionView }) {
  const t = useT();
  const online = useOnline();
  const timeZone = useBranchTimeZone();
  const refresh = useRefreshSync();
  const errorText = useApiErrorText();
  const path = `/admin/data/sync/connections/${encodeURIComponent(connection.id)}`;
  const run = useMutation({ mutationFn: () => api(`${path}/run`, { method: 'POST' }), onSettled: refresh });
  const patch = useMutation({ mutationFn: (body: Record<string, unknown>) => api(path, { method: 'PATCH', body }), onSettled: refresh });
  const last = connection.lastRun;
  const error = run.error ?? patch.error;

  return (
    <li className="flex flex-col gap-2 p-3.5">
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] font-semibold">{connection.label}</span>
        <span className="text-[12px] text-foam-65">{t('data.sync.connection.meta', { source: connection.externalSource, state: connection.state })}</span>
        <span className="text-[12px] text-foam-65">
          {connection.lastSyncedAt ? t('data.sync.connection.lastSynced', { when: formatDateTime(connection.lastSyncedAt, timeZone) }) : t('data.sync.connection.never')}
        </span>
        {last ? (
          <span className="text-[12px] text-foam-65">
            {t('data.sync.connection.lastRun', {
              state: last.state,
              created: last.counts.created ?? 0,
              updated: last.counts.updated ?? 0,
              pushed: last.counts.pushed ?? 0,
              conflicts: last.counts.conflicts ?? 0,
              error: last.error ?? '',
            })}
          </span>
        ) : null}
        {connection.openConflicts > 0 ? <span className="text-[12px] text-flare">{t('data.sync.connection.openConflicts', { count: connection.openConflicts })}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!online || connection.state !== 'active'} pending={run.isPending} pendingLabel={t('data.sync.running')} onClick={() => run.mutate()}>
          {t('data.sync.run')}
        </Button>
        <Button variant="ghost" disabled={!online} pending={patch.isPending} onClick={() => patch.mutate({ state: connection.state === 'active' ? 'paused' : 'active' })}>
          {connection.state === 'active' ? t('data.sync.pause') : t('data.sync.resume')}
        </Button>
      </div>
      <Checkbox
        label={t('data.sync.schedule')}
        hint={t('data.sync.scheduleHint')}
        checked={connection.scheduleEnabled}
        disabled={!online || patch.isPending}
        onChange={(event) => patch.mutate({ scheduleEnabled: event.target.checked })}
      />
      {error ? <p role="alert" className="text-[12px] text-chum">{errorText(error, t('data.failed'))}</p> : null}
    </li>
  );
}

function AddConnection() {
  const t = useT();
  const online = useOnline();
  const refresh = useRefreshSync();
  const errorText = useApiErrorText();
  const { branchId, picker } = useDataBranch(false);
  const [adapter, setAdapter] = useState<SyncAdapterKind>(SYNC_ADAPTERS[0]);
  const [label, setLabel] = useState('');
  const [source, setSource] = useState('');
  const add = useMutation({
    mutationFn: () => api('/admin/data/sync/connections', { method: 'POST', body: { adapter, label: label.trim(), externalSource: source.trim(), branchId } }),
    onSuccess: () => {
      setLabel('');
      setSource('');
      refresh();
    },
  });

  return (
    <Panel title={t('data.sync.add.title')}>
      <div className="flex flex-col gap-3 p-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label={t('data.sync.add.adapter')}
            value={adapter}
            onChange={(event) => setAdapter(event.target.value as SyncAdapterKind)}
            options={SYNC_ADAPTERS.map((value) => ({ value, label: t(ADAPTER_LABEL[value]) }))}
          />
          {picker}
          <Field label={t('data.sync.add.label')} value={label} maxLength={60} onChange={(event) => setLabel(event.target.value)} />
          <Field label={t('data.sync.add.source')} hint={t('data.sync.add.sourceHint')} value={source} maxLength={40} onChange={(event) => setSource(event.target.value)} />
        </div>
        <div>
          <Button
            variant="outline"
            disabled={!online || !branchId || !label.trim() || !source.trim()}
            pending={add.isPending}
            pendingLabel={t('data.sync.add.pending')}
            onClick={() => add.mutate()}
          >
            {t('data.sync.add.submit')}
          </Button>
        </div>
        {add.error ? <p role="alert" className="text-[12px] text-chum">{errorText(add.error, t('data.failed'))}</p> : null}
      </div>
    </Panel>
  );
}

function ConflictCard({ conflict }: { conflict: SyncConflictView }) {
  const t = useT();
  const online = useOnline();
  const refresh = useRefreshSync();
  const errorText = useApiErrorText();
  const [choices, setChoices] = useState<Record<string, 'ours' | 'theirs'>>({});
  const path = `/admin/data/sync/conflicts/${encodeURIComponent(conflict.id)}`;
  const resolve = useMutation({ mutationFn: (body: Record<string, unknown>) => api(`${path}/resolve`, { method: 'POST', body }), onSuccess: refresh });
  const dismiss = useMutation({ mutationFn: () => api(`${path}/dismiss`, { method: 'POST', body: {} }), onSuccess: refresh });
  const busy = resolve.isPending || dismiss.isPending;
  const allChosen = conflict.fields.every((field) => choices[field.field]);
  const error = resolve.error ?? dismiss.error;

  return (
    <li className="flex flex-col gap-2 p-3.5">
      <h3 className="text-[13px] font-semibold">{t('data.sync.conflict.heading', { label: conflict.label, connection: conflict.connectionLabel })}</h3>
      <p className="text-[12px] text-foam-65">{t('data.sync.conflict.reason', { reason: conflict.reason })}</p>
      <TableScroll>
        <Table label={t('data.sync.conflict.heading', { label: conflict.label, connection: conflict.connectionLabel })}>
          <THead>
            <TH>{t('data.sync.conflict.field')}</TH>
            <TH>{t('data.sync.conflict.ours')}</TH>
            <TH>{t('data.sync.conflict.theirs')}</TH>
          </THead>
          <tbody>
            {conflict.fields.map((field) => (
              <TR key={field.field}>
                <TD>{fieldLabel(t, field.field)}</TD>
                {(['ours', 'theirs'] as const).map((side) => (
                  <TD key={side}>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`${conflict.id}-${field.field}`}
                        aria-label={`${t('data.sync.conflict.choose', { field: fieldLabel(t, field.field) })}: ${t(side === 'ours' ? 'data.sync.conflict.ours' : 'data.sync.conflict.theirs')}`}
                        checked={choices[field.field] === side}
                        onChange={() => setChoices({ ...choices, [field.field]: side })}
                      />
                      <span>{(side === 'ours' ? field.ours : field.theirs) ?? t('data.import.blank')}</span>
                    </label>
                  </TD>
                ))}
              </TR>
            ))}
          </tbody>
        </Table>
      </TableScroll>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!online || busy} onClick={() => resolve.mutate({ resolution: 'keep_ours' })}>
          {t('data.sync.conflict.keepOurs')}
        </Button>
        <Button disabled={!online || busy} onClick={() => resolve.mutate({ resolution: 'take_theirs' })}>
          {t('data.sync.conflict.takeTheirs')}
        </Button>
        <Button disabled={!online || busy || !allChosen} onClick={() => resolve.mutate({ resolution: 'merge', choices })}>
          {t('data.sync.conflict.merge')}
        </Button>
        <Button variant="ghost" disabled={!online || busy} onClick={() => dismiss.mutate()}>
          {t('data.sync.conflict.dismiss')}
        </Button>
      </div>
      <p className="text-[11px] text-foam-45">{t('data.sync.conflict.dismissHint')}</p>
      {error ? <p role="alert" className="text-[12px] text-chum">{errorText(error, t('data.failed'))}</p> : null}
    </li>
  );
}
