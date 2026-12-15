import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BranchDetail, Region } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  Label,
  Panel,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TH,
  THead,
  TR,
  Toolbar,
} from '../../ui/console';
import { ConfirmDialog } from '../../ui/overlay';

/* ============================================================================
   Regions (S03): tenant → region → branch.

   A region is a name and the branches in it. Its point is reach: a regional
   manager placed in a region reaches every open branch in it, and a branch
   moved in is reached at once. Two lists, then: the regions themselves, and
   every open branch with the region it sits in, because "which region is
   Whitefield in" is asked of a branch, not of a region.

   Every rule (duplicate names, stranding someone with no branch) is the
   server's; this screen shows its answer rather than guessing it first.
   Owner only (`settings.manage`): a regional manager must never be able to
   widen their own reach.
   ========================================================================= */

const REGIONS_KEY = ['settings', 'regions'] as const;
const BRANCHES_KEY = ['settings', 'branches'] as const;

function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export default function Regions({ canManage }: { canManage: boolean }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Region | null>(null);

  const regions = useQuery({
    queryKey: REGIONS_KEY,
    queryFn: () => api<{ items: Region[] }>('/admin/settings/regions'),
    enabled: canManage,
  });
  const branches = useQuery({
    queryKey: BRANCHES_KEY,
    queryFn: () => api<{ items: BranchDetail[] }>('/admin/settings/branches'),
    enabled: canManage,
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: REGIONS_KEY });
    void queryClient.invalidateQueries({ queryKey: BRANCHES_KEY });
    // A region change rewrites staff reach on the server.
    void queryClient.invalidateQueries({ queryKey: ['staff'] });
  };
  const done = (message: string): void => {
    setFailure(null);
    setNotice(message);
    refresh();
  };
  const failed = (error: unknown): void => {
    setNotice(null);
    setFailure(messageOf(error, t('settings.regions.failed')));
  };

  const remove = useMutation({
    mutationFn: (region: Region) => api(`/admin/settings/regions/${region.id}`, { method: 'DELETE' }),
    onSuccess: (_, region) => {
      setDeleting(null);
      done(t('settings.regions.notice.deleted', { name: region.name }));
    },
  });

  const move = useMutation({
    mutationFn: ({ branch, regionId }: { branch: BranchDetail; regionId: string | null }) =>
      api(`/admin/settings/branches/${branch.id}/region`, { method: 'PUT', body: { regionId } }),
    onSuccess: (_, { branch, regionId }) => {
      const region = regions.data?.items.find((r) => r.id === regionId);
      done(
        region
          ? t('settings.regions.notice.branchMoved', { branch: branch.name, region: region.name })
          : t('settings.regions.notice.branchCleared', { branch: branch.name }),
      );
    },
    onError: failed,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 p-6">
        <Label>{t('settings.regions.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('settings.regions.noPermission.body')}</p>
      </div>
    );
  }
  if (regions.isLoading || branches.isLoading) return <Skeleton className="h-96" />;
  if (regions.error || branches.error || !regions.data || !branches.data) {
    const error = regions.error ?? branches.error;
    return (
      <ErrorState
        title={t('settings.regions.error.title')}
        body={messageOf(error, t('settings.regions.error.body'))}
        {...(error instanceof ApiError ? { requestId: error.requestId } : {})}
        onRetry={() => {
          void regions.refetch();
          void branches.refetch();
        }}
        error={regions.error}
      />
    );
  }

  const items = regions.data.items;
  const openBranches = branches.data.items.filter((b) => b.state !== 'archived');
  const branchName = new Map(branches.data.items.map((b) => [b.id, b.name]));

  return (
    <>
      <p className="max-w-[80ch] border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">
        {t('settings.regions.intro')}
      </p>

      <CreateRegion onCreated={(region) => done(t('settings.regions.notice.created', { name: region.name }))} />

      {notice ? (
        <Panel tone="good" className="border-b border-line">
          <p role="status" className="px-3.5 py-2.5 text-[12px]">
            {notice}
          </p>
        </Panel>
      ) : null}
      {failure ? (
        <Panel tone="bad" className="border-b border-line">
          <p role="alert" className="px-3.5 py-2.5 text-[12px]">
            {failure}
          </p>
        </Panel>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title={t('settings.regions.empty.title')} body={t('settings.regions.empty.body')} />
      ) : (
        <TableScroll className="border-b border-line">
          <Table label={t('settings.regions.table.label')}>
            <THead>
              <TH>{t('settings.regions.table.name')}</TH>
              <TH>{t('settings.regions.table.branches')}</TH>
              <TH>{t('settings.regions.table.staff')}</TH>
              <TH align="right">{t('settings.regions.table.actions')}</TH>
            </THead>
            <tbody>
              {items.map((region) =>
                renamingId === region.id ? (
                  <RenameRow
                    key={region.id}
                    region={region}
                    onCancel={() => setRenamingId(null)}
                    onRenamed={(renamed) => {
                      setRenamingId(null);
                      done(t('settings.regions.notice.renamed', { name: renamed.name }));
                    }}
                  />
                ) : (
                  <TR key={region.id}>
                    <TD>{region.name}</TD>
                    <TD>
                      <span className="block">{t('settings.regions.branchCount', { count: region.branchIds.length })}</span>
                      {region.branchIds.length > 0 ? (
                        <span className="block text-[11px] text-foam-45">
                          {region.branchIds.map((id) => branchName.get(id) ?? id).join(', ')}
                        </span>
                      ) : null}
                    </TD>
                    <TD>{t('settings.regions.staffCount', { count: region.staffCount })}</TD>
                    <TD align="right">
                      <span className="inline-flex gap-2">
                        <Button
                          variant="ghost"
                          aria-label={t('settings.regions.rename.openNamed', { name: region.name })}
                          onClick={() => setRenamingId(region.id)}
                        >
                          {t('settings.regions.rename.open')}
                        </Button>
                        <Button
                          variant="danger"
                          aria-label={t('settings.regions.delete.openNamed', { name: region.name })}
                          onClick={() => {
                            remove.reset();
                            setDeleting(region);
                          }}
                        >
                          {t('settings.regions.delete.open')}
                        </Button>
                      </span>
                    </TD>
                  </TR>
                ),
              )}
            </tbody>
          </Table>
        </TableScroll>
      )}

      <section aria-label={t('settings.regions.branches.title')}>
        <Toolbar>
          <Label>{t('settings.regions.branches.title')}</Label>
          <span className="text-[11px] text-foam-45">{t('settings.regions.branches.intro')}</span>
        </Toolbar>
        {openBranches.length === 0 ? (
          <p className="px-3.5 py-3 text-[12px] text-foam-65">{t('settings.regions.branches.empty')}</p>
        ) : (
          <ul>
            {openBranches.map((branch) => (
              <li key={branch.id} className="flex flex-wrap items-end gap-3 border-b border-line-10 px-3.5 py-2.5">
                <span className="min-w-[180px] flex-1 pb-2 text-[13px]">{branch.name}</span>
                <SelectField
                  label={t('settings.regions.branches.regionFor', { branch: branch.name })}
                  className="!w-auto min-w-[200px]"
                  value={branch.regionId ?? ''}
                  disabled={move.isPending}
                  onChange={(e) => move.mutate({ branch, regionId: e.target.value || null })}
                  options={[
                    { value: '', label: t('settings.regions.branches.none') },
                    ...items.map((region) => ({ value: region.id, label: region.name })),
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) remove.mutate(deleting);
        }}
        title={t('settings.regions.delete.title', { name: deleting?.name ?? '' })}
        consequence={t('settings.regions.delete.body')}
        confirmLabel={t('settings.regions.delete.confirm')}
        pending={remove.isPending}
        error={remove.isError ? messageOf(remove.error, t('settings.regions.failed')) : null}
      />
    </>
  );
}

function CreateRegion({ onCreated }: { onCreated: (region: Region) => void }) {
  const t = useT();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => api<Region>('/admin/settings/regions', { method: 'POST', body: { name: name.trim() } }),
    onSuccess: (region) => {
      setName('');
      onCreated(region);
    },
  });

  return (
    <form
      className="flex flex-wrap items-end gap-2 border-b border-line px-3.5 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) create.mutate();
      }}
    >
      <Field
        label={t('settings.regions.create.label')}
        className="min-w-[220px] flex-1"
        placeholder={t('settings.regions.create.placeholder')}
        value={name}
        maxLength={80}
        error={create.isError ? messageOf(create.error, t('settings.regions.failed')) : undefined}
        onChange={(e) => {
          setName(e.target.value);
          if (create.isError) create.reset();
        }}
      />
      <Button
        type="submit"
        variant="cta"
        disabled={!name.trim()}
        pending={create.isPending}
        pendingLabel={t('settings.regions.create.pending')}
      >
        {t('settings.regions.create.submit')}
      </Button>
    </form>
  );
}

function RenameRow({ region, onCancel, onRenamed }: { region: Region; onCancel: () => void; onRenamed: (region: Region) => void }) {
  const t = useT();
  const [name, setName] = useState(region.name);
  const rename = useMutation({
    mutationFn: () => api<Region>(`/admin/settings/regions/${region.id}`, { method: 'PATCH', body: { name: name.trim() } }),
    onSuccess: onRenamed,
  });

  return (
    <TR>
      <TD className="align-top">
        <Field
          label={t('settings.regions.rename.label', { name: region.name })}
          value={name}
          maxLength={80}
          autoFocus
          error={rename.isError ? messageOf(rename.error, t('settings.regions.failed')) : undefined}
          onChange={(e) => {
            setName(e.target.value);
            if (rename.isError) rename.reset();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onCancel();
            if (e.key === 'Enter' && name.trim()) rename.mutate();
          }}
        />
      </TD>
      <TD>{t('settings.regions.branchCount', { count: region.branchIds.length })}</TD>
      <TD>{t('settings.regions.staffCount', { count: region.staffCount })}</TD>
      <TD align="right">
        <span className="inline-flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            {t('settings.regions.rename.cancel')}
          </Button>
          <Button
            variant="cta"
            disabled={!name.trim() || name.trim() === region.name}
            pending={rename.isPending}
            pendingLabel={t('settings.regions.rename.pending')}
            onClick={() => rename.mutate()}
          >
            {t('settings.regions.rename.save')}
          </Button>
        </span>
      </TD>
    </TR>
  );
}
