import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DeviceDetail, DeviceKeyIssued, DeviceSyncSummary, DeviceVendor, DeviceView, EnrollmentState, PunchOutcome } from '@shark/contracts';
import { formatDateTime } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT, type MessageKey } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useAdmin, useBranchTimeZone } from '../../lib/store';
import { Modal } from '../../ui/overlay';
import {
  Button,
  Chip,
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
  type Tone,
} from '../../ui/console';

/* ============================================================================
   Settings → Doors, guests, clock → Devices (S05, ADR 0008).

   Mock devices only: each lives inside the server behind the same adapter a
   real eSSL or ZKTeco unit would use, and nothing here reaches hardware or a
   network. Which real vendor to support is the owner's open decision (PRD-v3
   §13, decision 6). The device key is shown once, at creation or rotation; the
   server keeps only its hash, and the list shows its last four characters.
   ========================================================================= */

export const DEVICES_KEY = ['access', 'devices'] as const;

const VENDORS: Array<{ value: DeviceVendor; key: MessageKey }> = [
  { value: 'mock_essl', key: 'settings.devices.vendor.mockEssl' },
  { value: 'mock_zkteco', key: 'settings.devices.vendor.mockZkteco' },
];

const ENROLMENT: Record<EnrollmentState, { key: MessageKey; tone: Tone }> = {
  pending_push: { key: 'settings.devices.enrolment.pendingPush', tone: 'warn' },
  enrolled: { key: 'settings.devices.enrolment.enrolled', tone: 'good' },
  pending_removal: { key: 'settings.devices.enrolment.pendingRemoval', tone: 'warn' },
  removed: { key: 'settings.devices.enrolment.removed', tone: 'neutral' },
};

const PUNCH: Record<PunchOutcome, { key: MessageKey; tone: Tone }> = {
  admitted: { key: 'settings.devices.punch.admitted', tone: 'good' },
  already_inside: { key: 'settings.devices.punch.alreadyInside', tone: 'neutral' },
  denied: { key: 'settings.devices.punch.denied', tone: 'bad' },
  unknown_user: { key: 'settings.devices.punch.unknownUser', tone: 'warn' },
};

function failureText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

export default function Devices({ canManage }: { canManage: boolean }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const [issued, setIssued] = useState<DeviceKeyIssued | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: DEVICES_KEY,
    queryFn: () => api<{ devices: DeviceView[] }>('/admin/access/devices'),
    enabled: canManage,
  });

  if (!canManage) return null;

  const title = t('settings.devices.title');
  if (isNotLicensed(list.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 border-t border-line p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'access') })}</p>
      </div>
    );
  }

  return (
    <section aria-label={title} className="border-t border-line">
      <Panel title={title}>
        <p className="max-w-[70ch] px-3.5 pt-3 text-[12px] text-foam-65">{t('settings.devices.mockNotice')}</p>
        {list.isLoading ? (
          <div className="p-3.5" aria-busy="true" aria-label={t('settings.devices.loading')}>
            <Skeleton className="h-16" />
          </div>
        ) : list.error || !list.data ? (
          <ErrorState
            title={t('settings.devices.error')}
            body={failureText(list.error, t('settings.devices.failed'))}
            {...(list.error instanceof ApiError ? { requestId: list.error.requestId } : {})}
            onRetry={() => void list.refetch()}
            error={list.error}
          />
        ) : list.data.devices.length === 0 ? (
          <EmptyState title={t('settings.devices.empty.title')} body={t('settings.devices.empty.body')} />
        ) : (
          <TableScroll>
            <Table label={title}>
              <THead>
                <TH>{t('settings.devices.column.name')}</TH>
                <TH>{t('settings.devices.column.branch')}</TH>
                <TH>{t('settings.devices.column.state')}</TH>
                <TH numeric>{t('settings.devices.column.enrolled')}</TH>
                <TH>{t('settings.devices.column.lastSync')}</TH>
                <TH>{t('settings.devices.open')}</TH>
              </THead>
              <tbody>
                {list.data.devices.map((device) => (
                  <TR key={device.id} selected={device.id === openId}>
                    <TD>
                      <span className="text-[13px]">{device.name}</span>
                      <span className="block text-[11px] text-foam-45">{t(VENDORS.find((v) => v.value === device.vendor)!.key)}</span>
                    </TD>
                    <TD>{device.branchName}</TD>
                    <TD>
                      <Chip tone={device.state === 'active' ? 'good' : 'neutral'}>
                        {device.state === 'active' ? t('settings.devices.state.active') : t('settings.devices.state.disabled')}
                      </Chip>
                    </TD>
                    <TD numeric>{device.enrolled}</TD>
                    <TD>
                      <SyncCell summary={device.lastSync} timeZone={timeZone} />
                    </TD>
                    <TD>
                      <Button
                        variant="ghost"
                        aria-label={`${device.id === openId ? t('settings.devices.close') : t('settings.devices.open')} ${device.name}`}
                        onClick={() => setOpenId(device.id === openId ? null : device.id)}
                      >
                        {device.id === openId ? t('settings.devices.close') : t('settings.devices.open')}
                      </Button>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        )}
        <AddDevice onIssued={setIssued} />
      </Panel>

      {openId ? <DevicePanel deviceId={openId} onIssued={setIssued} /> : null}

      {issued ? (
        <Modal
          open
          dismissible={false}
          onClose={() => setIssued(null)}
          title={t('settings.devices.keyTitle')}
          kicker={issued.device.name}
          footer={
            <Button variant="cta" onClick={() => setIssued(null)}>
              {t('settings.devices.keyDone')}
            </Button>
          }
        >
          <div className="flex flex-col gap-3">
            <p className="text-[13px] text-foam-65">{t('settings.devices.keyBody')}</p>
            <code data-testid="device-key" className="select-all break-all border border-line bg-hull p-3 font-mono text-[13px]">
              {issued.key}
            </code>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function SyncCell({ summary, timeZone }: { summary: DeviceSyncSummary | null; timeZone: string }) {
  const t = useT();
  if (!summary) return <span className="text-foam-45">{t('settings.devices.never')}</span>;
  return (
    <span>
      {formatDateTime(summary.at, timeZone)}
      {summary.error ? (
        <Chip tone="bad" className="ml-1">
          {t('settings.devices.syncError')}
        </Chip>
      ) : null}
    </span>
  );
}

function AddDevice({ onIssued }: { onIssued: (issued: DeviceKeyIssued) => void }) {
  const t = useT();
  const client = useQueryClient();
  const branches = useAdmin((s) => s.branches);
  const activeBranchId = useAdmin((s) => s.activeBranchId);
  const [name, setName] = useState('');
  const [vendor, setVendor] = useState<DeviceVendor>('mock_essl');
  const [branchId, setBranchId] = useState(activeBranchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const [failure, setFailure] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api<DeviceKeyIssued>('/admin/access/devices', { method: 'POST', body: { name: name.trim(), vendor, branchId } }),
    onSuccess: (issued) => {
      setFailure(null);
      setName('');
      void client.invalidateQueries({ queryKey: DEVICES_KEY });
      onIssued(issued);
    },
    onError: (error) => setFailure(failureText(error, t('settings.devices.failed'))),
  });
  const ready = name.trim().length >= 2 && Boolean(branchId);

  return (
    <form
      className="flex flex-col gap-2.5 border-t border-line p-3.5"
      aria-label={t('settings.devices.add')}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) create.mutate();
      }}
    >
      <Label>{t('settings.devices.add')}</Label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('settings.devices.name')} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <SelectField label={t('settings.devices.vendor')} value={vendor} onChange={(e) => setVendor(e.target.value as DeviceVendor)}>
          {VENDORS.map((v) => (
            <option key={v.value} value={v.value}>
              {t(v.key)}
            </option>
          ))}
        </SelectField>
        <SelectField label={t('settings.devices.branch')} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
          <option value="" />
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </SelectField>
      </div>
      <div>
        <Button type="submit" variant="outline" disabled={!ready} pending={create.isPending}>
          {t('settings.devices.create')}
        </Button>
      </div>
      {failure ? (
        <p role="alert" className="text-[12px] text-chum">
          {failure}
        </p>
      ) : null}
    </form>
  );
}

interface MemberMatch {
  memberId: string;
  memberNo: string;
  name: string;
}

function DevicePanel({ deviceId, onIssued }: { deviceId: string; onIssued: (issued: DeviceKeyIssued) => void }) {
  const t = useT();
  const client = useQueryClient();
  const timeZone = useBranchTimeZone();
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const detailKey = [...DEVICES_KEY, deviceId] as const;
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => api<DeviceDetail>(`/admin/access/devices/${deviceId}`),
  });
  const branchId = detail.data?.device.branchId ?? null;
  const search = useQuery({
    queryKey: ['access', 'device-member-search', branchId, query.trim()],
    queryFn: () => api<{ items: MemberMatch[] }>(`/admin/attendance/search?q=${encodeURIComponent(query.trim())}`, { branchId }),
    enabled: Boolean(branchId) && query.trim().length >= 2,
  });

  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: DEVICES_KEY });
  };
  const done = (message: string) => {
    setFailure(null);
    setNotice(message);
    refresh();
  };
  const failed = (error: unknown) => {
    setNotice(null);
    setFailure(failureText(error, t('settings.devices.failed')));
  };

  const sync = useMutation({
    mutationFn: () => api<DeviceDetail>(`/admin/access/devices/${deviceId}/sync`, { method: 'POST' }),
    onSuccess: (next) => {
      const summary = next.device.lastSync;
      if (summary?.error) {
        setNotice(null);
        setFailure(t('settings.devices.syncFailed'));
      }
      else if (summary) done(t('settings.devices.synced', { pushed: summary.pushed, removed: summary.removed, unchanged: summary.unchanged, failed: summary.failed }));
      client.setQueryData(detailKey, next);
      refresh();
    },
    onError: failed,
  });
  const rotate = useMutation({
    mutationFn: () => api<DeviceKeyIssued>(`/admin/access/devices/${deviceId}/rotate-key`, { method: 'POST' }),
    onSuccess: (issued) => {
      refresh();
      setNotice(null);
      onIssued(issued);
    },
    onError: failed,
  });
  const toggle = useMutation({
    mutationFn: (state: 'active' | 'disabled') => api<{ device: DeviceView }>(`/admin/access/devices/${deviceId}`, { method: 'PATCH', body: { state } }),
    onSuccess: () => done(t('settings.frontDesk.saved')),
    onError: failed,
  });
  const enrol = useMutation({
    mutationFn: (memberId: string) =>
      api<{ enrollment: { deviceUserId: string } }>(`/admin/access/devices/${deviceId}/enrollments`, { method: 'POST', body: { memberId } }),
    onSuccess: (result) => {
      setQuery('');
      done(t('settings.devices.enrolled', { number: result.enrollment.deviceUserId }));
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (memberId: string) => api(`/admin/access/devices/${deviceId}/enrollments/${memberId}`, { method: 'DELETE' }),
    onSuccess: () => done(t('settings.devices.enrolment.pendingRemoval')),
    onError: failed,
  });

  if (detail.isLoading) {
    return (
      <div className="border-t border-line p-3.5" aria-busy="true" aria-label={t('settings.devices.loading')}>
        <Skeleton className="h-24" />
      </div>
    );
  }
  if (detail.error || !detail.data) {
    return (
      <ErrorState
        title={t('settings.devices.error')}
        body={failureText(detail.error, t('settings.devices.failed'))}
        onRetry={() => void detail.refetch()}
        error={detail.error}
      />
    );
  }

  const { device, enrollments, punches } = detail.data;
  const visible = enrollments.filter((e) => e.state !== 'removed');

  return (
    <Panel title={device.name} className="border-t border-line">
      <div className="flex flex-col gap-3 p-3.5">
        <p className="text-[12px] text-foam-65">
          {t('settings.devices.keyHint', { hint: device.keyHint, date: formatDateTime(device.keyRotatedAt, timeZone) })}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="cta" disabled={device.state !== 'active'} pending={sync.isPending} onClick={() => sync.mutate()}>
            {t('settings.devices.sync')}
          </Button>
          <Button variant="outline" pending={rotate.isPending} onClick={() => rotate.mutate()}>
            {t('settings.devices.rotate')}
          </Button>
          <Button
            variant={device.state === 'active' ? 'danger' : 'outline'}
            pending={toggle.isPending}
            onClick={() => toggle.mutate(device.state === 'active' ? 'disabled' : 'active')}
          >
            {device.state === 'active' ? t('settings.devices.disable') : t('settings.devices.enable')}
          </Button>
        </div>
        {notice ? (
          <p role="status" className="text-[12px] text-kelp">
            {notice}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-[12px] text-chum">
            {failure}
          </p>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label>{t('settings.devices.enrolments')}</Label>
          {visible.length === 0 ? (
            <p className="text-[12px] text-foam-65">{t('settings.devices.noEnrolments')}</p>
          ) : (
            <ul className="flex flex-col">
              {visible.map((enrolment) => (
                <li key={enrolment.id} className="flex flex-wrap items-center gap-2 border-b border-line-10 py-1.5 text-[13px]">
                  <span className="flex-1">
                    {enrolment.memberName} · {enrolment.memberNo} · #{enrolment.deviceUserId}
                  </span>
                  <Chip tone={ENROLMENT[enrolment.state].tone}>{t(ENROLMENT[enrolment.state].key)}</Chip>
                  {enrolment.state !== 'pending_removal' ? (
                    <Button
                      variant="ghost"
                      aria-label={`${t('settings.devices.remove')} ${enrolment.memberName}`}
                      pending={remove.isPending && remove.variables === enrolment.memberId}
                      onClick={() => remove.mutate(enrolment.memberId)}
                    >
                      {t('settings.devices.remove')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <Field
            label={t('settings.devices.enrolSearch')}
            hint={t('settings.devices.enrolHint')}
            value={query}
            maxLength={80}
            onChange={(e) => setQuery(e.target.value)}
          />
          {search.data && search.data.items.length > 0 ? (
            <ul className="flex flex-col">
              {search.data.items.slice(0, 6).map((item) => (
                <li key={item.memberId} className="flex items-center gap-2 border-b border-line-10 py-1.5 text-[13px]">
                  <span className="flex-1">
                    {item.name} · {item.memberNo}
                  </span>
                  <Button
                    variant="ghost"
                    aria-label={`${t('settings.devices.enrol')} ${item.name}`}
                    pending={enrol.isPending && enrol.variables === item.memberId}
                    onClick={() => enrol.mutate(item.memberId)}
                  >
                    {t('settings.devices.enrol')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label>{t('settings.devices.punches')}</Label>
          {punches.length === 0 ? (
            <p className="text-[12px] text-foam-65">{t('settings.devices.noPunches')}</p>
          ) : (
            <ul className="flex flex-col">
              {punches.map((punch) => (
                <li key={punch.id} className="flex flex-wrap items-center gap-2 border-b border-line-10 py-1.5 text-[12px]">
                  <span className="flex-1">
                    {punch.memberName ? `${punch.memberName} · ` : ''}
                    {t('settings.devices.punchRow', { number: punch.deviceUserId, time: formatDateTime(punch.punchedAt, timeZone) })}
                  </span>
                  <Chip tone={PUNCH[punch.outcome].tone}>{t(PUNCH[punch.outcome].key)}</Chip>
                  {punch.decision && punch.outcome === 'denied' ? <span className="text-foam-45">{punch.decision}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Panel>
  );
}
