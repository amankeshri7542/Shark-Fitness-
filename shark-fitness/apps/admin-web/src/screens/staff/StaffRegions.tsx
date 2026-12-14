import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Region } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { usePermission } from '../../lib/store';
import { Button, Panel, Skeleton } from '../../ui/console';

/**
 * A staff member's regions (S03), on their profile's employment side.
 *
 * Owner only (`settings.manage`): someone placed in a region reaches every
 * open branch in it, so this is a reach change, and a regional manager must
 * never be able to widen their own. For anyone else the panel is not there at
 * all; the server refuses the call regardless.
 */
export function StaffRegions({
  staffId,
  regionIds,
  online,
  onSaved,
}: {
  staffId: string;
  /** The regions their branches follow now; absent on an older server. */
  regionIds: string[] | undefined;
  online: boolean;
  onSaved: () => void;
}) {
  const canManage = usePermission('settings.manage');
  if (!canManage) return null;
  return <RegionsPanel staffId={staffId} current={regionIds ?? []} online={online} onSaved={onSaved} />;
}

function RegionsPanel({ staffId, current, online, onSaved }: { staffId: string; current: string[]; online: boolean; onSaved: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const selected = chosen ?? current;

  const regions = useQuery({
    queryKey: ['settings', 'regions'],
    queryFn: () => api<{ items: Region[] }>('/admin/settings/regions'),
  });

  const save = useMutation({
    mutationFn: (ids: string[]) => api(`/admin/settings/staff/${staffId}/regions`, { method: 'PUT', body: { regionIds: ids } }),
    onSuccess: () => {
      setChosen(null);
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['settings', 'regions'] });
      onSaved();
    },
  });

  const toggle = (id: string): void => {
    setSaved(false);
    save.reset();
    setChosen(selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
  };
  const dirty = chosen !== null && (chosen.length !== current.length || chosen.some((id) => !current.includes(id)));

  let body: React.ReactNode;
  if (regions.isLoading) {
    body = (
      <div className="p-3.5">
        <Skeleton className="h-16" />
        <span className="sr-only">{t('staff.regions.loading')}</span>
      </div>
    );
  } else if (regions.error || !regions.data) {
    body = (
      <div role="alert" className="flex flex-wrap items-center gap-3 bg-wash-chum px-3.5 py-3 text-[12px]">
        <span className="flex-1">{regions.error instanceof ApiError ? regions.error.message : t('staff.regions.error')}</span>
        <Button variant="outline" onClick={() => void regions.refetch()}>
          {t('staff.regions.retry')}
        </Button>
      </div>
    );
  } else if (regions.data.items.length === 0) {
    body = (
      <div className="flex flex-wrap items-center gap-3 px-3.5 py-3 text-[12px] text-foam-65">
        <span className="flex-1">{t('staff.regions.empty')}</span>
        <Link to="/settings" search={{ tab: 'regions' }} className="text-sonar underline">
          {t('staff.regions.setUp')}
        </Link>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-col gap-3 p-3.5">
        <p className="text-[12px] leading-relaxed text-foam-65">{t('staff.regions.intro')}</p>
        <p className="font-utility text-[10px] uppercase tracking-[0.1em] text-foam-45">
          {t('staff.regions.current', { count: current.length })}
        </p>
        <div className="flex flex-wrap gap-2">
          {regions.data.items.map((region) => (
            <Button
              key={region.id}
              variant={selected.includes(region.id) ? 'cta' : 'outline'}
              aria-pressed={selected.includes(region.id)}
              disabled={!online || save.isPending}
              onClick={() => toggle(region.id)}
            >
              {region.name}
            </Button>
          ))}
        </div>
        {save.isError ? (
          <p role="alert" className="text-[12px] text-chum">
            {save.error instanceof ApiError ? save.error.message : t('staff.regions.failed')}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-[12px] text-foam-80">
            {t('staff.regions.saved')}
          </p>
        ) : null}
        <div>
          <Button
            variant="cta"
            disabled={!dirty || !online}
            pending={save.isPending}
            pendingLabel={t('staff.regions.saving')}
            onClick={() => save.mutate(selected)}
          >
            {t('staff.regions.save')}
          </Button>
        </div>
      </div>
    );
  }

  return <Panel title={t('staff.regions.title')}>{body}</Panel>;
}
