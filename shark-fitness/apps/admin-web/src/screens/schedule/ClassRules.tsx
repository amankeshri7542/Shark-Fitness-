import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BookingBlockRow, ClassFeeRow, ClassRulesBody, ClassRulesView, SpotLayout, SpotLayoutInput } from '@shark/contracts';
import { buildSpotLayout, formatMoney } from '@shark/domain';
import { formatDate, formatDateTime } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { isNotLicensed } from '../../lib/membership-changes';
import { moduleLabel, useT, type T } from '../../lib/i18n';
import { useBranchScope, useBranchTimeZone, usePermission } from '../../lib/store';
import {
  Button,
  Checkbox,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  Label,
  Panel,
  PermissionState,
  SelectField,
  Skeleton,
  Table,
  TableScroll,
  TD,
  TextAreaField,
  TH,
  THead,
  TR,
} from '../../ui/console';
import { Modal } from '../../ui/overlay';

/* ============================================================================
   Schedule → Rules and spots (S07). The gym's class booking rules (all off
   until the owner turns them on), the late cancellation fees they raise, the
   booking pauses after missed classes, and each room's spot map.
   ========================================================================= */

function NotIncluded({ t }: { t: T }) {
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 p-6">
      <Label>{t('licence.notIncluded.title')}</Label>
      <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'classes') })}</p>
    </div>
  );
}

/** Loading, refusal and failure for one panel, in that order. Null when the data is there. */
function panelState(t: T, query: { isLoading: boolean; error: unknown; data?: unknown; refetch: () => unknown }, words: { error: string; noPermission?: string }) {
  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3.5" aria-label={t('classes.loading')}>
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
    );
  }
  if (isNotLicensed(query.error)) return <NotIncluded t={t} />;
  if (query.error instanceof ApiError && query.error.status === 403 && words.noPermission) {
    return <p className="p-3.5 text-[12px] text-foam-65" role="status">{words.noPermission}</p>;
  }
  if (query.error || !query.data) {
    return (
      <ErrorState
        title={words.error}
        body={query.error instanceof Error ? query.error.message : ''}
        requestId={query.error instanceof ApiError ? query.error.requestId : undefined}
        onRetry={() => void query.refetch()}
        error={query.error}
      />
    );
  }
  return null;
}

export default function ClassRulesSurface() {
  const t = useT();
  const canView = usePermission('schedule.view');
  if (!canView) return <PermissionState what={t('classes.noPermission')} />;
  return (
    <div className="flex flex-col gap-4">
      <RulesPanel />
      <FeesPanel />
      <BlocksPanel />
      <SpotMapsPanel />
    </div>
  );
}

/* ——— Rules ——————————————————————————————————————————————————————————— */

function RulesPanel() {
  const t = useT();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['class-rules'], queryFn: () => api<ClassRulesView>('/admin/schedule/rules') });
  const [form, setForm] = useState<ClassRulesBody | null>(null);
  /** The pause rule's numbers as typed: turning the rule on leaves them for the owner to fill. */
  const [noShow, setNoShow] = useState<{ strikes: string; withinDays: string; blockDays: string } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);

  useEffect(() => {
    if (query.data) {
      const { planBookingWindow, waitlistByPlanTier, invoiceLateCancelFees, noShow } = query.data;
      setForm({ planBookingWindow, waitlistByPlanTier, invoiceLateCancelFees, noShow });
      setNoShow(noShow ? { strikes: String(noShow.strikes), withinDays: String(noShow.withinDays), blockDays: String(noShow.blockDays) } : null);
    }
  }, [query.data]);

  const save = useMutation({
    mutationFn: (body: ClassRulesBody) => api<ClassRulesView>('/admin/schedule/rules', { method: 'PUT', body }),
    onMutate: () => setNotice(null),
    onSuccess: (view) => {
      client.setQueryData(['class-rules'], view);
      setNotice({ tone: 'good', text: t('classes.rules.saved') });
    },
    onError: (error) => setNotice({ tone: 'bad', text: error instanceof Error ? error.message : t('classes.rules.error') }),
  });

  const state = panelState(t, query, { error: t('classes.rules.error') });
  const editable = Boolean(query.data?.canEdit);
  const set = (patch: Partial<ClassRulesBody>) => setForm((current) => (current ? { ...current, ...patch } : current));
  const whole = (value: string, max: number): number | null => {
    const n = Number(value);
    return value.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  };
  const parsedNoShow = noShow
    ? { strikes: whole(noShow.strikes, 20), withinDays: whole(noShow.withinDays, 365), blockDays: whole(noShow.blockDays, 90) }
    : null;
  const noShowInvalid = parsedNoShow !== null && Object.values(parsedNoShow).some((n) => n === null);
  const body = (): ClassRulesBody | null =>
    form && !noShowInvalid
      ? { ...form, noShow: parsedNoShow ? (parsedNoShow as ClassRulesBody['noShow']) : null }
      : null;

  return (
    <Panel title={t('classes.rules.title')}>
      {state ?? (form ? (
        <form
          className="flex flex-col gap-3 p-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            const next = body();
            if (next) save.mutate(next);
          }}
        >
          <p className="text-[12px] leading-relaxed text-foam-65">{t('classes.rules.intro')}</p>
          {query.data?.source === 'default' ? <Chip tone="neutral" glyph={false}>{t('classes.rules.default')}</Chip> : null}
          {!editable ? <p className="text-[12px] text-foam-65" role="note">{t('classes.rules.readOnly')}</p> : null}
          <fieldset disabled={!editable || save.isPending} className="flex flex-col gap-3">
            <Checkbox label={t('classes.rules.planWindow')} hint={t('classes.rules.planWindow.hint')} checked={form.planBookingWindow} onChange={(e) => set({ planBookingWindow: e.target.checked })} />
            <Checkbox label={t('classes.rules.tier')} hint={t('classes.rules.tier.hint')} checked={form.waitlistByPlanTier} onChange={(e) => set({ waitlistByPlanTier: e.target.checked })} />
            <Checkbox label={t('classes.rules.fees')} hint={t('classes.rules.fees.hint')} checked={form.invoiceLateCancelFees} onChange={(e) => set({ invoiceLateCancelFees: e.target.checked })} />
            <Checkbox
              label={t('classes.rules.noShow')}
              hint={t('classes.rules.noShow.hint')}
              checked={noShow !== null}
              // Turning it on leaves the three numbers empty: the gym sets them, nothing is assumed.
              onChange={(e) => setNoShow(e.target.checked ? { strikes: '', withinDays: '', blockDays: '' } : null)}
            />
            {noShow ? (
              <div className="grid grid-cols-1 gap-2.5 pl-6 sm:grid-cols-3">
                <Field label={t('classes.rules.strikes')} type="number" min={1} max={20} required value={noShow.strikes} error={noShow.strikes !== '' && parsedNoShow?.strikes === null ? t('classes.rules.range', { min: 1, max: 20 }) : undefined} onChange={(e) => setNoShow({ ...noShow, strikes: e.target.value })} />
                <Field label={t('classes.rules.withinDays')} type="number" min={1} max={365} required value={noShow.withinDays} error={noShow.withinDays !== '' && parsedNoShow?.withinDays === null ? t('classes.rules.range', { min: 1, max: 365 }) : undefined} onChange={(e) => setNoShow({ ...noShow, withinDays: e.target.value })} />
                <Field label={t('classes.rules.blockDays')} type="number" min={1} max={90} required value={noShow.blockDays} error={noShow.blockDays !== '' && parsedNoShow?.blockDays === null ? t('classes.rules.range', { min: 1, max: 90 }) : undefined} onChange={(e) => setNoShow({ ...noShow, blockDays: e.target.value })} />
              </div>
            ) : null}
          </fieldset>
          {notice ? (
            <p role={notice.tone === 'bad' ? 'alert' : 'status'} className={notice.tone === 'bad' ? 'text-[12px] text-chum' : 'text-[12px] text-kelp'}>
              {notice.text}
            </p>
          ) : null}
          {editable ? (
            <div>
              <Button type="submit" variant="cta" size="md" disabled={noShowInvalid} pending={save.isPending} pendingLabel={t('classes.rules.saving')}>
                {t('classes.rules.save')}
              </Button>
            </div>
          ) : null}
        </form>
      ) : null)}
    </Panel>
  );
}

/* ——— Reason dialog (waive a fee, lift a pause) ——————————————————————————— */

function ReasonDialog({ title, body, busy, error, onConfirm, onClose }: {
  title: string;
  body: string;
  busy: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  const ok = reason.trim().length >= 4;
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('classes.cancel')}</Button>
          <Button variant="cta" disabled={!ok} pending={busy} onClick={() => onConfirm(reason.trim())}>
            {t('classes.confirm')}
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-foam-80">{body}</p>
      <TextAreaField className="mt-3" label={t('classes.reason')} hint={t('classes.reason.hint')} value={reason} maxLength={280} onChange={(e) => setReason(e.target.value)} />
      {error ? <p role="alert" className="mt-2 text-[12px] text-chum">{error}</p> : null}
    </Modal>
  );
}

/* ——— Fees ——————————————————————————————————————————————————————————— */

function FeesPanel() {
  const t = useT();
  const client = useQueryClient();
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [waiving, setWaiving] = useState<ClassFeeRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['class-fees', branchId],
    queryFn: () => api<{ items: ClassFeeRow[]; canWaive: boolean }>('/admin/schedule/class-fees', { branchId }),
  });
  const waive = useMutation({
    mutationFn: ({ fee, reason }: { fee: ClassFeeRow; reason: string }) =>
      api(`/admin/schedule/class-fees/${fee.id}/waive`, { method: 'POST', body: { reason }, branchId }),
    onSuccess: () => {
      setWaiving(null);
      setNotice(t('classes.fees.waived.done'));
      void client.invalidateQueries({ queryKey: ['class-fees'] });
    },
  });

  const state = panelState(t, query, { error: t('classes.fees.error'), noPermission: t('classes.fees.noPermission') });
  const rows = query.data?.items ?? [];
  return (
    <Panel title={t('classes.fees.title')}>
      {state ?? (rows.length === 0 ? (
        <EmptyState title={t('classes.fees.empty')} body={t('classes.fees.emptyBody')} />
      ) : (
        <>
          {notice ? <p role="status" className="px-3.5 pt-3 text-[12px] text-kelp">{notice}</p> : null}
          {!query.data!.canWaive ? <p className="px-3.5 pt-3 text-[12px] text-foam-65">{t('classes.noOverride')}</p> : null}
          <TableScroll>
            <Table label={t('classes.fees.title')}>
              <THead>
                <TH>{t('classes.fees.member')}</TH>
                <TH>{t('classes.fees.class')}</TH>
                <TH>{t('classes.fees.amount')}</TH>
                <TH>{t('classes.fees.invoice')}</TH>
                <TH>{t('classes.fees.state')}</TH>
                <TH>{''}</TH>
              </THead>
              <tbody>
                {rows.map((fee) => (
                  <TR key={fee.id}>
                    <TD>{fee.memberName}</TD>
                    <TD>{fee.className} · {formatDateTime(fee.startsAt, timeZone, 'short')}</TD>
                    <TD>{formatMoney(fee.amountMinor, 'INR')}</TD>
                    <TD>{fee.invoiceNumber ?? '—'}</TD>
                    <TD>
                      <Chip tone={fee.state === 'waived' ? 'neutral' : 'warn'} glyph={false}>
                        {fee.state === 'waived' ? t('classes.fees.waived') : t('classes.fees.invoiced')}
                      </Chip>
                    </TD>
                    <TD>
                      {fee.state === 'invoiced' && query.data!.canWaive ? (
                        <Button variant="ghost" onClick={() => { waive.reset(); setWaiving(fee); }}>
                          {t('classes.fees.waive')}
                        </Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        </>
      ))}
      {waiving ? (
        <ReasonDialog
          title={t('classes.fees.waiveTitle', { name: waiving.memberName })}
          body={t('classes.fees.waiveBody', { amount: formatMoney(waiving.amountMinor, 'INR') })}
          busy={waive.isPending}
          error={waive.error ? waive.error.message : null}
          onConfirm={(reason) => waive.mutate({ fee: waiving, reason })}
          onClose={() => setWaiving(null)}
        />
      ) : null}
    </Panel>
  );
}

/* ——— Booking pauses ——————————————————————————————————————————————————— */

function BlocksPanel() {
  const t = useT();
  const client = useQueryClient();
  const { branchId } = useBranchScope();
  const timeZone = useBranchTimeZone();
  const [clearing, setClearing] = useState<BookingBlockRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['booking-blocks', branchId],
    queryFn: () => api<{ items: BookingBlockRow[]; canClear: boolean }>('/admin/schedule/blocks', { branchId }),
  });
  const clear = useMutation({
    mutationFn: ({ block, reason }: { block: BookingBlockRow; reason: string }) =>
      api(`/admin/schedule/blocks/${block.id}/clear`, { method: 'POST', body: { reason }, branchId }),
    onSuccess: () => {
      setClearing(null);
      setNotice(t('classes.blocks.cleared.done'));
      void client.invalidateQueries({ queryKey: ['booking-blocks'] });
    },
  });

  const state = panelState(t, query, { error: t('classes.blocks.error'), noPermission: t('classes.blocks.noPermission') });
  const rows = query.data?.items ?? [];
  return (
    <Panel title={t('classes.blocks.title')}>
      {state ?? (rows.length === 0 ? (
        <EmptyState title={t('classes.blocks.empty')} body={t('classes.blocks.emptyBody')} />
      ) : (
        <>
          {notice ? <p role="status" className="px-3.5 pt-3 text-[12px] text-kelp">{notice}</p> : null}
          {!query.data!.canClear ? <p className="px-3.5 pt-3 text-[12px] text-foam-65">{t('classes.noOverride')}</p> : null}
          <TableScroll>
            <Table label={t('classes.blocks.title')}>
              <THead>
                <TH>{t('classes.fees.member')}</TH>
                <TH>{t('classes.blocks.strikes')}</TH>
                <TH>{t('classes.blocks.until')}</TH>
                <TH>{t('classes.fees.state')}</TH>
                <TH>{''}</TH>
              </THead>
              <tbody>
                {rows.map((block) => (
                  <TR key={block.id}>
                    <TD>{block.memberName}</TD>
                    <TD>{block.strikes}</TD>
                    <TD>{formatDate(block.endsAt, timeZone, 'medium')}</TD>
                    <TD>
                      <Chip tone={block.active ? 'bad' : 'neutral'} glyph={false}>
                        {block.active ? t('classes.blocks.active') : block.clearedAt ? t('classes.blocks.cleared') : t('classes.blocks.ended')}
                      </Chip>
                    </TD>
                    <TD>
                      {block.active && query.data!.canClear ? (
                        <Button variant="ghost" onClick={() => { clear.reset(); setClearing(block); }}>
                          {t('classes.blocks.clear')}
                        </Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        </>
      ))}
      {clearing ? (
        <ReasonDialog
          title={t('classes.blocks.clearTitle', { name: clearing.memberName })}
          body={t('classes.blocks.clearBody', { name: clearing.memberName })}
          busy={clear.isPending}
          error={clear.error ? clear.error.message : null}
          onConfirm={(reason) => clear.mutate({ block: clearing, reason })}
          onClose={() => setClearing(null)}
        />
      ) : null}
    </Panel>
  );
}

/* ——— Spot maps ——————————————————————————————————————————————————————— */

interface RoomRow {
  id: string;
  name: string;
  branchId: string;
  capacity: number;
  spotLayout: SpotLayout | null;
}

function SpotMapsPanel() {
  const t = useT();
  const { branchId } = useBranchScope();
  const canManage = usePermission('schedule.manage');
  const [editing, setEditing] = useState<RoomRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['schedule', 'resources', branchId],
    queryFn: () => api<{ rooms: RoomRow[] }>('/admin/schedule/resources', { branchId }),
  });
  const state = panelState(t, query, { error: t('classes.spots.error') });
  const rooms = query.data?.rooms ?? [];

  return (
    <Panel title={t('classes.spots.title')}>
      {state ?? (
        <>
          <p className="px-3.5 pt-3 text-[12px] leading-relaxed text-foam-65">{t('classes.spots.intro')}</p>
          {!canManage ? <p className="px-3.5 pt-2 text-[12px] text-foam-65">{t('classes.spots.readOnly')}</p> : null}
          {notice ? <p role="status" className="px-3.5 pt-2 text-[12px] text-kelp">{notice}</p> : null}
          {rooms.length === 0 ? (
            <EmptyState title={t('classes.spots.empty')} body="" />
          ) : (
            <TableScroll>
              <Table label={t('classes.spots.title')}>
                <THead>
                  <TH>{t('classes.spots.room')}</TH>
                  <TH>{t('classes.spots.capacity')}</TH>
                  <TH>{t('classes.spots.map')}</TH>
                  <TH>{''}</TH>
                </THead>
                <tbody>
                  {rooms.map((room) => (
                    <TR key={room.id}>
                      <TD>{room.name}</TD>
                      <TD>{room.capacity}</TD>
                      <TD>{room.spotLayout ? t('classes.spots.summary', { count: room.spotLayout.spots.length }) : t('classes.spots.none')}</TD>
                      <TD>
                        {canManage ? (
                          <Button variant="ghost" aria-label={`${t('classes.spots.edit')}: ${room.name}`} onClick={() => setEditing(room)}>
                            {t('classes.spots.edit')}
                          </Button>
                        ) : null}
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </TableScroll>
          )}
        </>
      )}
      {editing ? (
        <SpotMapDialog
          room={editing}
          onSaved={() => {
            setNotice(t('classes.spots.saved', { room: editing.name }));
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Panel>
  );
}

type Kind = 'off' | 'grid' | 'named';

function initialKind(layout: SpotLayout | null): Kind {
  if (!layout) return 'off';
  // A grid labels each spot by its row letter and seat number (A1, B4); a named map uses the names.
  const gridLabel = (row: number, col: number) => `${String.fromCharCode(65 + row)}${col + 1}`;
  return layout.spots.every((spot) => spot.label === gridLabel(spot.row, spot.col)) ? 'grid' : 'named';
}

/** The grid's gaps, for editing a grid that already has some. */
function gridGaps(layout: SpotLayout | null): string {
  if (!layout) return '';
  const present = new Set(layout.spots.map((spot) => spot.label));
  const gaps: string[] = [];
  for (let row = 0; row < layout.rows; row += 1) {
    for (let col = 0; col < layout.cols; col += 1) {
      const label = `${String.fromCharCode(65 + row)}${col + 1}`;
      if (!present.has(label)) gaps.push(label);
    }
  }
  return gaps.join(', ');
}

function SpotMapDialog({ room, onSaved, onClose }: { room: RoomRow; onSaved: () => void; onClose: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const { branchId } = useBranchScope();
  const layout = room.spotLayout;
  const startKind = initialKind(layout);
  const [kind, setKind] = useState<Kind>(startKind);
  const [rows, setRows] = useState(String(layout && startKind === 'grid' ? layout.rows : 1));
  const [cols, setCols] = useState(String(layout && startKind === 'grid' ? layout.cols : Math.min(30, Math.max(1, room.capacity))));
  const [missing, setMissing] = useState(startKind === 'grid' ? gridGaps(layout) : '');
  const [names, setNames] = useState(layout && startKind === 'named' ? layout.spots.map((spot) => spot.label).join('\n') : '');

  const input: SpotLayoutInput | null =
    kind === 'grid'
      ? { kind: 'grid', rows: Number(rows), cols: Number(cols), missing: missing.split(',').map((label) => label.trim().toUpperCase()).filter(Boolean) }
      : kind === 'named'
        ? { kind: 'named', names: names.split('\n').map((name) => name.trim()).filter(Boolean) }
        : null;
  let preview: SpotLayout | null = null;
  let previewError: string | null = null;
  if (input) {
    const built = buildSpotLayout(input);
    if (built.ok) preview = built.layout;
    else previewError = built.message;
  }
  const tooFew = preview !== null && preview.spots.length < room.capacity;

  const save = useMutation({
    mutationFn: () => api(`/admin/schedule/rooms/${room.id}/spot-layout`, { method: 'PUT', body: { layout: input }, branchId }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['schedule', 'resources'] });
      onSaved();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={t('classes.spots.editTitle', { room: room.name })}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>{t('classes.cancel')}</Button>
          <Button variant="cta" pending={save.isPending} disabled={Boolean(previewError) || tooFew} onClick={() => save.mutate()}>
            {t('classes.spots.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <SelectField
          label={t('classes.spots.kind')}
          value={kind}
          onChange={(e) => setKind(e.target.value as Kind)}
          options={[
            { value: 'off', label: t('classes.spots.kind.off') },
            { value: 'grid', label: t('classes.spots.kind.grid') },
            { value: 'named', label: t('classes.spots.kind.named') },
          ]}
        />
        {kind === 'grid' ? (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <Field label={t('classes.spots.rows')} type="number" min={1} max={26} value={rows} onChange={(e) => setRows(e.target.value)} />
              <Field label={t('classes.spots.cols')} type="number" min={1} max={30} value={cols} onChange={(e) => setCols(e.target.value)} />
            </div>
            <Field label={t('classes.spots.missing')} hint={t('classes.spots.missing.hint')} value={missing} onChange={(e) => setMissing(e.target.value)} />
          </>
        ) : null}
        {kind === 'named' ? (
          <TextAreaField label={t('classes.spots.names')} hint={t('classes.spots.names.hint')} value={names} rows={6} onChange={(e) => setNames(e.target.value)} />
        ) : null}
        {preview ? (
          <div>
            <p className="text-[12px] text-foam-65" role="status">
              {t('classes.spots.preview', { count: preview.spots.length, capacity: room.capacity })}
            </p>
            <div className="mt-2 overflow-x-auto" aria-hidden="true">
              <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${preview.cols}, minmax(32px, 1fr))` }}>
                {preview.spots.map((spot) => (
                  <span key={spot.id} style={{ gridRow: spot.row + 1, gridColumn: spot.col + 1 }} className="border border-line px-1 py-1 text-center font-utility text-[11px]">
                    {spot.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        ) : null}
        {tooFew ? <p role="alert" className="text-[12px] text-chum">{t('classes.spots.tooFew', { capacity: room.capacity })}</p> : null}
        {previewError ? <p role="alert" className="text-[12px] text-chum">{previewError}</p> : null}
        {save.error ? <p role="alert" className="text-[12px] text-chum">{save.error.message}</p> : null}
      </div>
    </Modal>
  );
}
