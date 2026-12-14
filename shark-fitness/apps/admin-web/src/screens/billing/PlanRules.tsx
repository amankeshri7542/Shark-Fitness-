import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { AccessRules, FamilyRules, NetworkAccess, NetworkPeriod, PlanChangeRules, TransferRules } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { useAdmin } from '../../lib/store';
import { Button, Checkbox, Field, Label, SelectField } from '../../ui/console';
import { Modal } from '../../ui/overlay';

/* ============================================================================
   A plan's membership rules (S04): moving branch, giving the membership to
   another person, changing plan mid-term, where the plan lets a member in,
   how many visits a week it allows and (S04 round 2) whether one payer's
   plan can cover other people.

   Every one of these is the gym owner's business choice (PRD-v3 §13). They
   all start off: a plan allows nothing it was not told to allow. A member's
   terms are frozen when they buy, so a change here reaches plans bought
   after it is saved, never a membership already sold. The server checks the
   same limits again; this form only saves a round trip.
   ========================================================================= */

export interface PlanRulesDraft {
  branchAllowed: boolean;
  branchMaxPerTerm: string;
  branchMinGapDays: string;
  branchFee: string;
  personAllowed: boolean;
  personFee: string;
  upgradeAllowed: boolean;
  downgradeAllowed: boolean;
  networkMode: NetworkAccess['mode'];
  networkBranchIds: string[];
  elsewhereOn: boolean;
  elsewhereVisits: string;
  elsewherePeriod: NetworkPeriod;
  visitsPerWeek: string;
  /** S07: most classes booked ahead at once; blank for no cap. */
  maxUpcomingBookings: string;
  familyAllowed: boolean;
  familyMaxMembers: string;
}

export interface PlanRulesSource {
  transfer?: TransferRules | undefined;
  planChange?: PlanChangeRules | undefined;
  family?: FamilyRules | undefined;
  access?: Partial<Pick<AccessRules, 'visitsPerWeek' | 'network' | 'maxUpcomingBookings'>> | undefined;
}

const majorOf = (minor: number): string => (minor > 0 ? String(minor / 100) : '0');

/** All off: what a plan allows before the owner decides otherwise. */
export function defaultPlanRules(): PlanRulesDraft {
  return planRulesFrom({});
}

export function planRulesFrom(source: PlanRulesSource): PlanRulesDraft {
  const branch = source.transfer?.branch;
  const person = source.transfer?.person;
  const network = source.access?.network;
  return {
    branchAllowed: branch?.allowed ?? false,
    branchMaxPerTerm: String(branch?.maxPerTerm ?? 0),
    branchMinGapDays: String(branch?.minGapDays ?? 0),
    branchFee: majorOf(branch?.feeMinor ?? 0),
    personAllowed: person?.allowed ?? false,
    personFee: majorOf(person?.feeMinor ?? 0),
    upgradeAllowed: source.planChange?.upgradeAllowed ?? false,
    downgradeAllowed: source.planChange?.downgradeAllowed ?? false,
    networkMode: network?.mode ?? 'home',
    networkBranchIds: network?.branchIds ?? [],
    elsewhereOn: Boolean(network?.visitsElsewhere),
    elsewhereVisits: String(network?.visitsElsewhere?.visits ?? 4),
    elsewherePeriod: network?.visitsElsewhere?.period ?? 'month',
    visitsPerWeek: source.access?.visitsPerWeek == null ? '' : String(source.access.visitsPerWeek),
    maxUpcomingBookings: source.access?.maxUpcomingBookings == null ? '' : String(source.access.maxUpcomingBookings),
    familyAllowed: source.family?.allowed ?? false,
    familyMaxMembers: String(source.family?.maxMembers ?? 1),
  };
}

const wholeIn = (value: string, min: number, max: number): boolean => {
  if (!/^\d+$/.test(value.trim())) return false;
  const n = Number(value);
  return n >= min && n <= max;
};
const rupees = (value: string): boolean => /^\d{1,7}(\.\d{1,2})?$/.test(value.trim());
const paise = (value: string): number => Math.round(Number(value.trim() || '0') * 100);

/** The first thing wrong with the rules, in words, or null. */
export function planRulesProblem(t: T, draft: PlanRulesDraft): string | null {
  if (draft.branchAllowed) {
    if (!wholeIn(draft.branchMaxPerTerm, 1, 52)) return t('planRules.problem.maxPerTerm');
    if (!wholeIn(draft.branchMinGapDays, 0, 365)) return t('planRules.problem.minGap');
    if (!rupees(draft.branchFee)) return t('planRules.problem.fee');
  }
  if (draft.personAllowed && !rupees(draft.personFee)) return t('planRules.problem.fee');
  if (draft.networkMode === 'listed' && draft.networkBranchIds.length === 0) return t('planRules.problem.listedBranches');
  if (draft.networkMode !== 'all' && draft.elsewhereOn && !wholeIn(draft.elsewhereVisits, 1, 100)) return t('planRules.problem.elsewhere');
  if (draft.visitsPerWeek.trim() !== '' && !wholeIn(draft.visitsPerWeek, 1, 50)) return t('planRules.problem.visitsPerWeek');
  if (draft.maxUpcomingBookings.trim() !== '' && !wholeIn(draft.maxUpcomingBookings, 1, 100)) return t('planRules.problem.maxUpcomingBookings');
  if (draft.familyAllowed && !wholeIn(draft.familyMaxMembers, 1, 20)) return t('planRules.problem.familyMaxMembers');
  return null;
}

/** The rules as the product API takes them. Call only when `planRulesProblem` is null. */
export function planRulesPayload(draft: PlanRulesDraft): {
  transfer: TransferRules;
  planChange: PlanChangeRules;
  visitsPerWeek: number | null;
  maxUpcomingBookings: number | null;
  network: NetworkAccess;
  family: FamilyRules;
} {
  return {
    transfer: {
      branch: draft.branchAllowed
        ? { allowed: true, maxPerTerm: Number(draft.branchMaxPerTerm), minGapDays: Number(draft.branchMinGapDays), feeMinor: paise(draft.branchFee) }
        : { allowed: false, maxPerTerm: 0, minGapDays: 0, feeMinor: 0 },
      person: draft.personAllowed ? { allowed: true, feeMinor: paise(draft.personFee) } : { allowed: false, feeMinor: 0 },
    },
    planChange: { upgradeAllowed: draft.upgradeAllowed, downgradeAllowed: draft.downgradeAllowed },
    visitsPerWeek: draft.visitsPerWeek.trim() === '' ? null : Number(draft.visitsPerWeek),
    maxUpcomingBookings: draft.maxUpcomingBookings.trim() === '' ? null : Number(draft.maxUpcomingBookings),
    network: {
      mode: draft.networkMode,
      branchIds: draft.networkMode === 'listed' ? draft.networkBranchIds : [],
      visitsElsewhere:
        draft.networkMode !== 'all' && draft.elsewhereOn ? { visits: Number(draft.elsewhereVisits), period: draft.elsewherePeriod } : null,
    },
    // Off covers the payer alone: the same as a plan saved before family plans existed.
    family: draft.familyAllowed ? { allowed: true, maxMembers: Number(draft.familyMaxMembers) } : { allowed: false, maxMembers: 1 },
  };
}

export function PlanRulesFields({ draft, onChange }: { draft: PlanRulesDraft; onChange: (draft: PlanRulesDraft) => void }) {
  const t = useT();
  const branches = useAdmin((s) => s.branches);
  const set = (patch: Partial<PlanRulesDraft>): void => onChange({ ...draft, ...patch });
  return (
    <fieldset className="flex flex-col gap-3.5 border border-line p-3">
      <legend className="px-1 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{t('planRules.title')}</legend>
      <p className="text-[12px] leading-relaxed text-foam-65">{t('planRules.help')}</p>

      <div className="flex flex-col gap-2">
        <Label>{t('planRules.branch.title')}</Label>
        <Checkbox label={t('planRules.branch.allowed')} hint={t('planRules.branch.hint')} checked={draft.branchAllowed} onChange={(e) => set({ branchAllowed: e.target.checked })} />
        {draft.branchAllowed ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label={t('planRules.branch.maxPerTerm')} type="number" inputMode="numeric" min={1} value={draft.branchMaxPerTerm} onChange={(e) => set({ branchMaxPerTerm: e.target.value })} />
            <Field label={t('planRules.branch.minGapDays')} type="number" inputMode="numeric" min={0} value={draft.branchMinGapDays} onChange={(e) => set({ branchMinGapDays: e.target.value })} hint={t('planRules.branch.minGapHint')} />
            <Field label={t('planRules.fee')} type="number" inputMode="decimal" min={0} value={draft.branchFee} onChange={(e) => set({ branchFee: e.target.value })} hint={t('planRules.feeHint')} />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label>{t('planRules.person.title')}</Label>
        <Checkbox label={t('planRules.person.allowed')} hint={t('planRules.person.hint')} checked={draft.personAllowed} onChange={(e) => set({ personAllowed: e.target.checked })} />
        {draft.personAllowed ? (
          <Field label={t('planRules.fee')} type="number" inputMode="decimal" min={0} value={draft.personFee} onChange={(e) => set({ personFee: e.target.value })} hint={t('planRules.feeHint')} />
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label>{t('planRules.planChange.title')}</Label>
        <Checkbox label={t('planRules.planChange.upgrade')} hint={t('planRules.planChange.upgradeHint')} checked={draft.upgradeAllowed} onChange={(e) => set({ upgradeAllowed: e.target.checked })} />
        <Checkbox label={t('planRules.planChange.downgrade')} hint={t('planRules.planChange.downgradeHint')} checked={draft.downgradeAllowed} onChange={(e) => set({ downgradeAllowed: e.target.checked })} />
      </div>

      <div className="flex flex-col gap-2">
        <Label>{t('planRules.network.title')}</Label>
        <SelectField
          label={t('planRules.network.mode')}
          value={draft.networkMode}
          onChange={(e) => set({ networkMode: e.target.value as NetworkAccess['mode'] })}
          options={[
            { value: 'home', label: t('planRules.network.home') },
            { value: 'listed', label: t('planRules.network.listed') },
            { value: 'all', label: t('planRules.network.all') },
          ]}
        />
        {draft.networkMode === 'listed' ? (
          <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
            <legend className="mb-1 text-[12px] text-foam-65">{t('planRules.network.branches')}</legend>
            {branches.map((branch) => (
              <Checkbox
                key={branch.id}
                label={branch.name}
                checked={draft.networkBranchIds.includes(branch.id)}
                onChange={(e) =>
                  set({ networkBranchIds: e.target.checked ? [...draft.networkBranchIds, branch.id] : draft.networkBranchIds.filter((id) => id !== branch.id) })
                }
              />
            ))}
          </fieldset>
        ) : null}
        {draft.networkMode !== 'all' ? (
          <>
            <Checkbox label={t('planRules.network.elsewhere')} hint={t('planRules.network.elsewhereHint')} checked={draft.elsewhereOn} onChange={(e) => set({ elsewhereOn: e.target.checked })} />
            {draft.elsewhereOn ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('planRules.network.visits')} type="number" inputMode="numeric" min={1} max={100} value={draft.elsewhereVisits} onChange={(e) => set({ elsewhereVisits: e.target.value })} />
                <SelectField
                  label={t('planRules.network.period')}
                  value={draft.elsewherePeriod}
                  onChange={(e) => set({ elsewherePeriod: e.target.value as NetworkPeriod })}
                  options={[
                    { value: 'week', label: t('planRules.network.week') },
                    { value: 'month', label: t('planRules.network.month') },
                  ]}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      <Field
        label={t('planRules.visitsPerWeek')}
        type="number"
        inputMode="numeric"
        min={1}
        value={draft.visitsPerWeek}
        onChange={(e) => set({ visitsPerWeek: e.target.value })}
        hint={t('planRules.visitsPerWeekHint')}
      />

      <Field
        label={t('planRules.maxUpcomingBookings')}
        type="number"
        inputMode="numeric"
        min={1}
        max={100}
        value={draft.maxUpcomingBookings}
        onChange={(e) => set({ maxUpcomingBookings: e.target.value })}
        hint={t('planRules.maxUpcomingBookingsHint')}
      />

      <div className="flex flex-col gap-2">
        <Label>{t('planRules.family.title')}</Label>
        <Checkbox
          label={t('planRules.family.allowed')}
          hint={t('planRules.family.hint')}
          checked={draft.familyAllowed}
          onChange={(e) => set({ familyAllowed: e.target.checked })}
        />
        {draft.familyAllowed ? (
          <Field
            label={t('planRules.family.maxMembers')}
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            value={draft.familyMaxMembers}
            onChange={(e) => set({ familyMaxMembers: e.target.value })}
            hint={t('planRules.family.maxMembersHint')}
          />
        ) : null}
      </div>
    </fieldset>
  );
}

export interface RulesProduct extends PlanRulesSource {
  id: string;
  name: string;
  status: string;
  access: AccessRules;
}

/** Edit the rules of one plan. Saving bumps a published plan's version; memberships already sold keep their terms. */
export function PlanRulesSheet({ product, onClose, onDone }: { product: RulesProduct; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState(() => planRulesFrom(product));
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const rules = planRulesPayload(draft);
      return api(`/admin/billing/products/${product.id}`, {
        method: 'PATCH',
        body: {
          transfer: rules.transfer,
          planChange: rules.planChange,
          family: rules.family,
          access: { ...product.access, visitsPerWeek: rules.visitsPerWeek, maxUpcomingBookings: rules.maxUpcomingBookings, network: rules.network },
        },
      });
    },
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (error) => setProblem(error instanceof ApiError ? error.message : t('planRules.failed')),
  });
  const submit = (): void => {
    const found = planRulesProblem(t, draft);
    setProblem(found);
    if (!found) save.mutate();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t('planRules.sheetTitle', { plan: product.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('planRules.cancel')}
          </Button>
          <Button variant="cta" size="md" pending={save.isPending} pendingLabel={t('planRules.saving')} onClick={submit}>
            {t('planRules.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        {product.status === 'active' ? <p className="text-[12px] text-flare">{t('planRules.published')}</p> : null}
        <PlanRulesFields draft={draft} onChange={setDraft} />
        {problem ? (
          <p role="alert" className="text-[12px] text-chum">
            {problem}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
