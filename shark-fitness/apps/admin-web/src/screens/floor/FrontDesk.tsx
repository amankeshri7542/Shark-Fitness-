import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdmitGuestResult, FrontDeskSettingsView, GuestAllowance, GuestVisitView, MyClockView } from '@shark/contracts';
import { formatTime } from '@shark/domain/format';
import { ApiError, api, idempotencyKey } from '../../lib/api';
import { useT, type MessageKey } from '../../lib/i18n';
import { useAdmin, useBranchTimeZone, usePermission } from '../../lib/store';
import { QuickAddDialog } from '../../ui/QuickAddDialog';
import { Button, Checkbox, Chip, Field, Label, Panel, Segmented, SelectField, Skeleton } from '../../ui/console';

/* ============================================================================
   The Floor's front desk (S05): the person's own clock, guests with a host,
   walk-in leads, day passes and a quick sale.

   Each part shows only to someone who already holds what it needs, and only
   when the gym's plan includes the module behind it; the server refuses the
   rest anyway. Nothing here changes who may do what: whether reception sells
   from the desk is the owner's decision, made through roles, not here. Day
   passes reuse quick add with the gym's own day-pass plan, and the quick sale
   opens the store register, so neither has a second price list.
   ========================================================================= */

export const MY_CLOCK_KEY = ['access', 'clock', 'me'] as const;

function useLicensed(module: string): boolean {
  const modules = useAdmin((s) => s.viewer?.modules);
  return !modules || modules.includes(module);
}

function branchOptions(branches: Array<{ id: string; name: string }>, allowed?: string[]) {
  return branches.filter((b) => !allowed || allowed.includes(b.id));
}

/* — My shift ———————————————————————————————————————————————————————————— */

export function MyShiftCard({ defaultBranchId }: { defaultBranchId: string | null }) {
  const t = useT();
  const canClock = usePermission('staff.clock');
  const licensed = useLicensed('access');
  const timeZone = useBranchTimeZone();
  const branches = useAdmin((s) => s.branches);
  const queryClient = useQueryClient();
  const [branchId, setBranchId] = useState(defaultBranchId ?? '');
  const [failure, setFailure] = useState<string | null>(null);

  const mine = useQuery({
    queryKey: MY_CLOCK_KEY,
    queryFn: () => api<MyClockView>('/admin/access/clock/me'),
    enabled: canClock && licensed,
  });

  const change = useMutation({
    mutationFn: (action: 'in' | 'out') =>
      api<MyClockView>(`/admin/access/clock/${action}`, { method: 'POST', body: action === 'in' ? { branchId } : {} }),
    onSuccess: (next) => {
      setFailure(null);
      queryClient.setQueryData(MY_CLOCK_KEY, next);
    },
    onError: (error) => setFailure(error instanceof ApiError ? error.message : t('frontDesk.shift.failed')),
  });

  if (!canClock || !licensed) return null;

  const title = t('frontDesk.shift.title');
  if (mine.isLoading) {
    return (
      <Panel title={title} className="border-b border-line">
        <div className="p-3.5" aria-label={t('frontDesk.shift.loading')}>
          <Skeleton className="h-10" />
        </div>
      </Panel>
    );
  }
  if (mine.error || !mine.data) {
    return (
      <Panel title={title} className="border-b border-line">
        <div role="alert" className="flex flex-wrap items-center gap-3 p-3.5">
          <p className="flex-1 text-[12px] text-foam-65">{t('frontDesk.shift.error')}</p>
          <Button variant="ghost" onClick={() => void mine.refetch()}>
            {t('frontDesk.shift.retry')}
          </Button>
        </div>
      </Panel>
    );
  }

  const view = mine.data;
  if (!view.isStaff) {
    return (
      <Panel title={title} className="border-b border-line">
        <p className="p-3.5 text-[12px] text-foam-65">{t('frontDesk.shift.notStaff')}</p>
      </Panel>
    );
  }

  const choices = branchOptions(branches, view.branchIds);
  const chosen = branchId || (choices.length === 1 ? choices[0]!.id : '');

  return (
    <Panel title={title} className="border-b border-line">
      <div className="flex flex-col gap-2.5 p-3.5">
        {view.open ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px]">
              {t('frontDesk.shift.in', {
                branch: view.open.branchName,
                time: formatTime(view.open.clockInAt, timeZone),
                minutes: view.open.minutes,
              })}
            </p>
            {view.open.late ? <Chip tone="warn">{t('frontDesk.shift.late')}</Chip> : null}
          </div>
        ) : null}
        <p className="text-[12px] text-foam-65">
          {view.shift
            ? t('frontDesk.shift.rostered', { start: formatTime(view.shift.startsAt, timeZone), end: formatTime(view.shift.endsAt, timeZone) })
            : t('frontDesk.shift.noRoster')}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          {view.open ? (
            <Button variant="outline" pending={change.isPending} onClick={() => change.mutate('out')}>
              {t('frontDesk.shift.clockOut')}
            </Button>
          ) : (
            <>
              {choices.length > 1 ? (
                <SelectField label={t('frontDesk.shift.branch')} value={chosen} onChange={(e) => setBranchId(e.target.value)} className="!w-auto min-w-[200px]">
                  <option value="" />
                  {choices.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </SelectField>
              ) : null}
              <Button
                variant="cta"
                disabled={!chosen}
                pending={change.isPending}
                onClick={() => {
                  setBranchId(chosen);
                  change.mutate('in');
                }}
              >
                {t('frontDesk.shift.clockIn')}
              </Button>
            </>
          )}
        </div>
        {failure ? (
          <p role="alert" className="text-[12px] text-chum">
            {failure}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

/* — Front desk panel ————————————————————————————————————————————————————— */

type Action = 'guest' | 'walkIn' | 'dayPass' | 'sale';

export function FrontDeskPanel({ defaultBranchId }: { defaultBranchId: string | null }) {
  const t = useT();
  const canCheckIn = usePermission('attendance.checkin');
  const canLead = usePermission('lead.manage');
  const canAddMember = usePermission('member.edit');
  const canViewStock = usePermission('inventory.view');
  const canTakePayment = usePermission('billing.record_payment');
  const canSell = canViewStock && canTakePayment;
  const access = useLicensed('access');
  const crm = useLicensed('crm');
  const store = useLicensed('store');

  const actions: Array<{ value: Action; label: string }> = [];
  if (canCheckIn && access) actions.push({ value: 'guest', label: t('frontDesk.panel.guest') });
  if (canLead && crm) actions.push({ value: 'walkIn', label: t('frontDesk.panel.walkIn') });
  if (canAddMember) actions.push({ value: 'dayPass', label: t('frontDesk.panel.dayPass') });
  if (canSell && store) actions.push({ value: 'sale', label: t('frontDesk.panel.sale') });

  const [action, setAction] = useState<Action | null>(null);
  if (actions.length === 0) return null;
  const current = action && actions.some((a) => a.value === action) ? action : actions[0]!.value;

  return (
    <Panel title={t('frontDesk.panel.title')} className="border-b border-line">
      <div className="flex flex-col gap-3 p-3.5">
        {actions.length > 1 ? <Segmented label={t('frontDesk.panel.choose')} options={actions} value={current} onChange={setAction} /> : null}
        {current === 'guest' ? <GuestForm defaultBranchId={defaultBranchId} /> : null}
        {current === 'walkIn' ? <WalkInForm defaultBranchId={defaultBranchId} /> : null}
        {current === 'dayPass' ? <DayPass /> : null}
        {current === 'sale' ? <QuickSale /> : null}
      </div>
    </Panel>
  );
}

function BranchPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const t = useT();
  const branches = useAdmin((s) => s.branches);
  if (branches.length <= 1) return null;
  return (
    <SelectField label={t('frontDesk.panel.branch')} value={value} onChange={(e) => onChange(e.target.value)} className="!w-auto min-w-[200px]">
      <option value="" />
      {branches.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
    </SelectField>
  );
}

const REFUSAL_KEY: Record<string, MessageKey> = {
  GUEST_NOT_IN_PLAN: 'frontDesk.guest.refused.notInPlan',
  GUEST_ALLOWANCE_USED: 'frontDesk.guest.refused.allowanceUsed',
  GUEST_HOST_NOT_ELIGIBLE: 'frontDesk.guest.refused.hostNotEligible',
  GUEST_BRANCH_FULL: 'frontDesk.guest.refused.branchFull',
  GUEST_BRANCH_CLOSED: 'frontDesk.guest.refused.branchClosed',
  GUEST_WAIVER_REQUIRED: 'frontDesk.guest.refused.waiverRequired',
  GUEST_ID_CHECK_REQUIRED: 'frontDesk.guest.refused.idCheckRequired',
};

interface HostResult {
  memberId: string;
  memberNo: string;
  name: string;
}

function GuestForm({ defaultBranchId }: { defaultBranchId: string | null }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const branches = useAdmin((s) => s.branches);
  const queryClient = useQueryClient();
  const [branchId, setBranchId] = useState(defaultBranchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const [query, setQuery] = useState('');
  const [host, setHost] = useState<HostResult | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [waiver, setWaiver] = useState(false);
  const [idChecked, setIdChecked] = useState(false);
  const [key, setKey] = useState(() => idempotencyKey('guest'));
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const policy = useQuery({
    queryKey: ['access', 'settings'],
    queryFn: () => api<FrontDeskSettingsView>('/admin/access/settings'),
    staleTime: 60_000,
  });
  const search = useQuery({
    queryKey: ['access', 'host-search', branchId, query.trim()],
    queryFn: () => api<{ items: HostResult[] }>(`/admin/attendance/search?q=${encodeURIComponent(query.trim())}`, { branchId: branchId || null }),
    enabled: !host && query.trim().length >= 2,
  });
  const allowance = useQuery({
    queryKey: ['access', 'allowance', host?.memberId, branchId],
    queryFn: () =>
      api<{ allowance: GuestAllowance }>(
        `/admin/access/guests/allowance?hostMemberId=${encodeURIComponent(host!.memberId)}&branchId=${encodeURIComponent(branchId)}`,
      ),
    enabled: Boolean(host && branchId),
  });
  const today = useQuery({
    queryKey: ['access', 'guests', branchId],
    queryFn: () => api<{ visits: GuestVisitView[] }>(`/admin/access/guests?branchId=${encodeURIComponent(branchId)}`),
    enabled: Boolean(branchId),
  });

  const admit = useMutation({
    mutationFn: () =>
      api<AdmitGuestResult>('/admin/access/guests', {
        method: 'POST',
        idempotencyKey: key,
        body: {
          hostMemberId: host!.memberId,
          branchId,
          guestName: guestName.trim(),
          ...(guestPhone.trim() ? { guestPhone: guestPhone.trim() } : {}),
          ...(policy.data?.guests.waiverRequired ? { waiverRecorded: waiver } : {}),
          ...(policy.data?.guests.idCheckRequired ? { idChecked } : {}),
        },
      }),
    onSuccess: (result) => {
      setFailure(null);
      setNotice(t('frontDesk.guest.admitted', { guest: result.visit.guestName, host: result.visit.hostName }));
      setGuestName('');
      setGuestPhone('');
      setWaiver(false);
      setIdChecked(false);
      setKey(idempotencyKey('guest'));
      void queryClient.invalidateQueries({ queryKey: ['access'] });
      void queryClient.invalidateQueries({ queryKey: ['floor'] });
    },
    onError: (error) => {
      setNotice(null);
      setKey(idempotencyKey('guest'));
      const code = error instanceof ApiError ? (error.details?.code as string | undefined) : undefined;
      setFailure(code && REFUSAL_KEY[code] ? t(REFUSAL_KEY[code]) : error instanceof ApiError ? error.message : t('frontDesk.guest.failed'));
      void queryClient.invalidateQueries({ queryKey: ['access', 'allowance'] });
    },
  });

  const needsWaiver = Boolean(policy.data?.guests.waiverRequired);
  const needsId = Boolean(policy.data?.guests.idCheckRequired);
  const ready = Boolean(host && branchId && guestName.trim().length >= 2 && (!needsWaiver || waiver) && (!needsId || idChecked));

  return (
    <div className="flex flex-col gap-3">
      <BranchPicker value={branchId} onChange={setBranchId} />
      {!branchId ? <p className="text-[12px] text-foam-65">{t('frontDesk.panel.chooseBranch')}</p> : null}

      {host ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-[13px]">{t('frontDesk.guest.host', { name: host.name, memberNo: host.memberNo })}</p>
          <Button
            variant="ghost"
            onClick={() => {
              setHost(null);
              setFailure(null);
            }}
          >
            {t('frontDesk.guest.changeHost')}
          </Button>
          {allowance.data ? (
            <p className="w-full text-[12px] text-foam-65">
              {t('frontDesk.guest.allowance', { used: allowance.data.allowance.used, allowed: allowance.data.allowance.allowed })}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Field label={t('frontDesk.guest.hostSearch')} hint={t('frontDesk.guest.hostHint')} value={query} maxLength={80} onChange={(e) => setQuery(e.target.value)} />
          {search.isFetching ? <p className="text-[12px] text-foam-45">{t('frontDesk.guest.searching')}</p> : null}
          {search.data && search.data.items.length === 0 ? (
            <p className="text-[12px] text-foam-65">{t('frontDesk.guest.noMatch', { query: query.trim() })}</p>
          ) : null}
          {search.data && search.data.items.length > 0 ? (
            <ul className="flex flex-col">
              {search.data.items.slice(0, 6).map((item) => (
                <li key={item.memberId} className="flex items-center gap-2 border-b border-line-10 py-1.5">
                  <span className="flex-1 text-[13px]">
                    {item.name} · {item.memberNo}
                  </span>
                  <Button
                    variant="ghost"
                    aria-label={`${t('frontDesk.guest.choose')} ${item.name}`}
                    onClick={() => {
                      setHost(item);
                      setQuery('');
                      setNotice(null);
                    }}
                  >
                    {t('frontDesk.guest.choose')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {host ? (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) admit.mutate();
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('frontDesk.guest.name')} value={guestName} maxLength={120} onChange={(e) => setGuestName(e.target.value)} autoComplete="off" />
            <Field label={t('frontDesk.guest.phone')} type="tel" value={guestPhone} maxLength={20} onChange={(e) => setGuestPhone(e.target.value)} />
          </div>
          {needsWaiver ? (
            <Checkbox label={t('frontDesk.guest.waiver')} hint={t('frontDesk.guest.waiverHint')} checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
          ) : null}
          {needsId ? (
            <Checkbox label={t('frontDesk.guest.idChecked')} hint={t('frontDesk.guest.idHint')} checked={idChecked} onChange={(e) => setIdChecked(e.target.checked)} />
          ) : null}
          <div>
            <Button type="submit" variant="cta" disabled={!ready} pending={admit.isPending}>
              {t('frontDesk.guest.admit')}
            </Button>
          </div>
        </form>
      ) : null}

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

      {branchId ? (
        <div className="flex flex-col gap-1">
          <Label>{t('frontDesk.guest.today')}</Label>
          {today.data && today.data.visits.length === 0 ? <p className="text-[12px] text-foam-65">{t('frontDesk.guest.none')}</p> : null}
          {today.data && today.data.visits.length > 0 ? (
            <ul className="flex flex-col text-[12px]">
              {today.data.visits.map((visit) => (
                <li key={visit.id} className="border-b border-line-10 py-1">
                  {t('frontDesk.guest.row', { guest: visit.guestName, host: visit.hostName, time: formatTime(visit.createdAt, timeZone) })}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function WalkInForm({ defaultBranchId }: { defaultBranchId: string | null }) {
  const t = useT();
  const branches = useAdmin((s) => s.branches);
  const queryClient = useQueryClient();
  const [branchId, setBranchId] = useState(defaultBranchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api<{ id: string }>('/admin/leads', {
        method: 'POST',
        body: { name: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), source: 'walk_in', branchId },
      }),
    onSuccess: () => {
      setFailure(null);
      setNotice(t('frontDesk.walkIn.saved', { name: name.trim() }));
      setName('');
      setPhone('');
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (error) => {
      setNotice(null);
      setFailure(error instanceof ApiError ? error.message : t('frontDesk.walkIn.failed'));
    },
  });
  const ready = Boolean(branchId) && name.trim().length >= 2;

  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <p className="text-[12px] text-foam-65">{t('frontDesk.walkIn.intro')}</p>
      <BranchPicker value={branchId} onChange={setBranchId} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t('frontDesk.walkIn.name')} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <Field label={t('frontDesk.walkIn.phone')} type="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} />
      </div>
      <div>
        <Button type="submit" variant="outline" disabled={!ready} pending={save.isPending}>
          {t('frontDesk.walkIn.save')}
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
    </form>
  );
}

function DayPass() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p className="max-w-[70ch] text-[12px] text-foam-65">{t('frontDesk.dayPass.intro')}</p>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t('frontDesk.dayPass.open')}
      </Button>
      {open ? <QuickAddDialog open onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function QuickSale() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col items-start gap-2.5">
      <p className="max-w-[70ch] text-[12px] text-foam-65">{t('frontDesk.sale.intro')}</p>
      <Button variant="outline" onClick={() => void navigate({ to: '/store', search: { tab: 'register', window: '30d' } as never })}>
        {t('frontDesk.sale.open')}
      </Button>
    </div>
  );
}
