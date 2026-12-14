import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PlanLimits, type TenantDetail, type TenantLicence, type TenantUsage } from '@shark/contracts';
import { MODULES, isModuleKey } from '@shark/domain';
import { formatDate, formatNumber } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { en, moduleMessageKey } from '../../i18n/en';
import { useT, type T } from '../../lib/i18n';
import { useBranchTimeZone } from '../../lib/store';
import { Button, Checkbox, Chip, Field, SelectField, type Tone } from '../../ui/console';
import { Alert, Section } from './shared';
import {
  dateProblems,
  draftsFrom,
  licencesFrom,
  moduleLabel,
  unmetDependencies,
  withDependencies,
  type DateProblem,
  type LicenceChoice,
  type LicenceDraft,
  type LicenceDrafts,
} from './licence-form';

/* ============================================================================
   What a gym has bought, and how much of it they use (S03).

   Two sections of the customer dialog. Everybody who can open a customer can
   read them: support needs to know why a gym says "not included" before they
   answer the ticket. Changing either is `platform.admin`, which the server
   enforces on its own; for anyone else the controls are not drawn.

   Licences are saved as a whole set (PUT), so the editor always starts from
   what the server holds and sends every module that stays ticked.
   ========================================================================= */

const STATE_TONE: Record<TenantLicence['state'], Tone> = {
  active: 'good',
  trial: 'accent',
  expired: 'bad',
  suspended: 'bad',
  none: 'neutral',
};

const REASON_MIN = 4;

function stateText(t: T, licence: TenantLicence, timeZone: string): string {
  switch (licence.state) {
    case 'active':
      return licence.expiresAt ? t('platform.modules.state.activeUntil', { date: formatDate(licence.expiresAt, timeZone) }) : t('platform.modules.state.active');
    case 'trial':
      // A live trial always has its end (licenceState); '—' only if the server ever says otherwise.
      return t('platform.modules.state.trial', { date: licence.trialEndsAt ? formatDate(licence.trialEndsAt, timeZone) : '—' });
    case 'expired': {
      const ended = licence.status === 'trial' ? licence.trialEndsAt : licence.expiresAt;
      return ended ? t('platform.modules.state.expiredOn', { date: formatDate(ended, timeZone) }) : t('platform.modules.state.expired');
    }
    case 'suspended':
      return t('platform.modules.state.suspended');
    case 'none':
      return t('platform.modules.state.none');
  }
}

/** A module's name in the console's language; the product's own label for one the catalogue does not know. */
export function moduleName(t: T, module: string): string {
  const key = moduleMessageKey(module);
  return Object.hasOwn(en, key) ? t(key) : moduleLabel(module);
}

const sellable = (tenant: TenantDetail) => tenant.licences.filter((licence) => licence.module !== 'core');

const isLive = (state: TenantLicence['state']) => state === 'active' || state === 'trial';

/* ——— Modules ————————————————————————————————————————————— */

export function ModulesSection({ tenant, canAdminister }: { tenant: TenantDetail; canAdminister: boolean }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const [editing, setEditing] = useState(false);
  // Core is never sold, so it is drawn once as always included whatever the list says.
  const licences = sellable(tenant);
  const live = new Set(['core', ...licences.filter((l) => isLive(l.state)).map((l) => l.module)]);

  return (
    <Section title={t('platform.modules.title')}>
      <ul className="divide-y divide-line border-y border-line">
        <li className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[13px]">{moduleName(t, 'core')}</span>
          <Chip tone="good">{t('platform.modules.core')}</Chip>
        </li>
        {licences.map((licence) => {
          // The server switches a module off while something it needs is missing
          // (licensedModules), so a licence alone does not mean it works.
          const needs = isLive(licence.state) ? licence.dependsOn.filter((dep) => !live.has(dep)) : [];
          return (
            <li key={licence.module} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 flex-1 truncate text-[13px]">{moduleName(t, licence.module)}</span>
              {needs.length > 0 ? (
                <span className="text-[11px] text-flare">
                  {t('platform.modules.blocked', { modules: needs.map((m) => moduleName(t, m)).join(', ') })}
                </span>
              ) : null}
              <Chip tone={STATE_TONE[licence.state]}>{stateText(t, licence, timeZone)}</Chip>
            </li>
          );
        })}
      </ul>
      {!canAdminister ? (
        <p className="text-[11px] leading-relaxed text-foam-45">{t('platform.modules.readOnly')}</p>
      ) : editing ? (
        <LicenceEditor tenant={tenant} onDone={() => setEditing(false)} />
      ) : (
        <div>
          <Button variant="outline" onClick={() => setEditing(true)}>
            {t('platform.modules.change')}
          </Button>
        </div>
      )}
    </Section>
  );
}

function problemText(t: T, problem: DateProblem): string {
  return {
    trialMissing: t('platform.licences.problem.trialMissing'),
    trialOver: t('platform.licences.problem.trialOver'),
    notADay: t('platform.licences.problem.notADay'),
  }[problem];
}

/** The licence rows of a form: shared by the editor here and by "New gym". */
export function LicenceRows({
  modules,
  drafts,
  problems,
  onChange,
  showStatus = true,
}: {
  modules: readonly string[];
  drafts: LicenceDrafts;
  problems: Record<string, DateProblem>;
  onChange: (module: string, next: LicenceDraft) => void;
  /** False when the whole form decides the terms (a new gym): only the ticks are drawn. */
  showStatus?: boolean;
}) {
  const t = useT();
  const statusOptions: Array<{ value: LicenceChoice; label: string }> = [
    { value: 'active', label: t('platform.licences.status.active') },
    { value: 'trial', label: t('platform.licences.status.trial') },
    { value: 'suspended', label: t('platform.licences.status.suspended') },
  ];
  return (
    <ul className="divide-y divide-line border-y border-line">
      {modules.map((module) => {
        const draft = drafts[module];
        if (!draft) return null;
        const label = moduleName(t, module);
        const deps = isModuleKey(module) ? MODULES[module].dependsOn.filter((dep) => dep !== 'core') : [];
        const problem = problems[module];
        return (
          <li key={module} className="flex flex-col gap-2 py-2">
            <Checkbox
              label={label}
              hint={deps.length > 0 ? t('platform.licences.needs', { modules: deps.map((m) => moduleName(t, m)).join(', ') }) : undefined}
              checked={draft.on}
              onChange={(event) => onChange(module, { ...draft, on: event.target.checked })}
            />
            {showStatus && draft.on ? (
              <div className="flex flex-wrap items-start gap-2 pl-6">
                <SelectField
                  label={t('platform.licences.status', { module: label })}
                  className="!w-auto"
                  value={draft.status}
                  onChange={(event) => onChange(module, { ...draft, status: event.target.value as LicenceChoice })}
                  options={statusOptions}
                />
                {draft.status === 'trial' ? (
                  <Field
                    type="date"
                    label={t('platform.licences.trialEnds', { module: label })}
                    className="!w-auto"
                    value={draft.trialEnds}
                    required
                    error={problem ? problemText(t, problem) : undefined}
                    onChange={(event) => onChange(module, { ...draft, trialEnds: event.target.value })}
                  />
                ) : draft.status === 'active' ? (
                  <Field
                    type="date"
                    label={t('platform.licences.paidUntil', { module: label })}
                    className="!w-auto"
                    hint={problem ? undefined : t('platform.licences.paidUntilHint')}
                    error={problem ? problemText(t, problem) : undefined}
                    value={draft.paidUntil}
                    onChange={(event) => onChange(module, { ...draft, paidUntil: event.target.value })}
                  />
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** "Personal training needs Classes to work." with one button that adds them all. */
export function DependencyWarning({ drafts, onAdd }: { drafts: LicenceDrafts; onAdd: () => void }) {
  const t = useT();
  const unmet = unmetDependencies(drafts);
  if (unmet.length === 0) return null;
  return (
    <div role="alert" className="flex flex-col items-start gap-2 border border-flare px-3 py-2 text-[12px] leading-relaxed text-foam-80">
      <ul>
        {unmet.map(({ module, needs }) => (
          <li key={module}>{t('platform.licences.unmet', { module: moduleName(t, module), modules: needs.map((m) => moduleName(t, m)).join(', ') })}</li>
        ))}
      </ul>
      <Button variant="outline" onClick={onAdd}>
        {t('platform.licences.addMissing')}
      </Button>
    </div>
  );
}

function LicenceEditor({ tenant, onDone }: { tenant: TenantDetail; onDone: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const modules = sellable(tenant).map((l) => l.module);
  const [drafts, setDrafts] = useState<LicenceDrafts>(() => draftsFrom(sellable(tenant)));
  const [reason, setReason] = useState('');
  // Trial ends are judged against the moment the editor opened; the server
  // judges them again against its own clock when they arrive.
  const [openedAt] = useState(() => Date.now());
  const problems = dateProblems(drafts, openedAt);
  const unmet = unmetDependencies(drafts);

  const save = useMutation({
    mutationFn: () =>
      api<{ tenant: TenantDetail }>(`/platform/tenants/${tenant.id}/licences`, {
        method: 'PUT',
        body: { licences: licencesFrom(drafts, modules), reason: reason.trim() },
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['platform', 'tenant', tenant.id], result);
      void queryClient.invalidateQueries({ queryKey: ['platform'] });
      onDone();
    },
  });

  const ready = Object.keys(problems).length === 0 && unmet.length === 0 && reason.trim().length >= REASON_MIN;

  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-[70ch] text-[11px] leading-relaxed text-foam-45">{t('platform.licences.replaceNote')}</p>
      <p className="max-w-[70ch] text-[11px] leading-relaxed text-foam-45">{t('platform.licences.dayNote')}</p>
      <LicenceRows modules={modules} drafts={drafts} problems={problems} onChange={(module, next) => setDrafts({ ...drafts, [module]: next })} />
      <DependencyWarning drafts={drafts} onAdd={() => setDrafts(withDependencies(drafts))} />
      <Field
        label={t('platform.form.reason')}
        hint={t('platform.form.reasonHint')}
        placeholder={t('platform.licences.reasonPlaceholder')}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {save.isError ? <Alert>{save.error instanceof ApiError ? save.error.message : t('platform.licences.failed')}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="cta" disabled={!ready} pending={save.isPending} pendingLabel={t('platform.form.saving')} onClick={() => save.mutate()}>
          {t('platform.licences.save')}
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={onDone}>
          {t('platform.form.cancel')}
        </Button>
      </div>
    </div>
  );
}

/* ——— Plan limits ————————————————————————————————————————— */

const LIMIT_LABEL = {
  branches: 'platform.usage.branches',
  staffSeats: 'platform.usage.staffSeats',
  activeMembers: 'platform.usage.activeMembers',
} as const satisfies Record<TenantUsage['key'], string>;

/** The highest number each limit can be set to, from the contract a new gym is opened with. */
const LIMIT_MAX: Record<TenantUsage['key'], number> = {
  branches: PlanLimits.shape.branches.unwrap().maxValue ?? Number.MAX_SAFE_INTEGER,
  staffSeats: PlanLimits.shape.staffSeats.unwrap().maxValue ?? Number.MAX_SAFE_INTEGER,
  activeMembers: PlanLimits.shape.activeMembers.unwrap().maxValue ?? Number.MAX_SAFE_INTEGER,
};

/** '' is no limit; anything else must be a whole number from 1 to the contract's ceiling. */
export function parseLimit(key: TenantUsage['key'], value: string): { ok: true; value: number | null } | { ok: false } {
  const text = value.trim();
  if (!text) return { ok: true, value: null };
  if (!/^\d+$/.test(text)) return { ok: false };
  const n = Number(text);
  return n >= 1 && n <= LIMIT_MAX[key] ? { ok: true, value: n } : { ok: false };
}

export function limitLabel(t: T, key: TenantUsage['key']): string {
  return t(LIMIT_LABEL[key]);
}

export function limitError(t: T, key: TenantUsage['key']): string {
  return t('platform.limits.invalid', { max: formatNumber(LIMIT_MAX[key]) });
}

export function UsageSection({ tenant, canAdminister }: { tenant: TenantDetail; canAdminister: boolean }) {
  const t = useT();
  const [editing, setEditing] = useState(false);

  return (
    <Section title={t('platform.usage.title')}>
      {tenant.usage.length === 0 ? (
        <p className="text-[12px] text-foam-45">{t('platform.usage.empty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {tenant.usage.map((row) => {
            const over = row.max !== null && row.used > row.max;
            const at = row.max !== null && row.used === row.max;
            return (
              <li key={row.key} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px]">{limitLabel(t, row.key)}</span>
                <span className={over || at ? 'font-utility text-[11px] tabular-nums text-chum' : 'font-utility text-[11px] tabular-nums text-foam-45'}>
                  {row.max === null
                    ? t('platform.usage.usedNoLimit', { used: formatNumber(row.used) })
                    : t('platform.usage.usedOfMax', { used: formatNumber(row.used), max: formatNumber(row.max) })}
                </span>
                {over ? <Chip tone="bad">{t('platform.usage.overLimit')}</Chip> : at ? <Chip tone="warn">{t('platform.usage.atLimit')}</Chip> : null}
              </li>
            );
          })}
        </ul>
      )}
      {canAdminister && tenant.usage.length > 0 ? (
        editing ? (
          <LimitsEditor tenant={tenant} onDone={() => setEditing(false)} />
        ) : (
          <div>
            <Button variant="outline" onClick={() => setEditing(true)}>
              {t('platform.usage.change')}
            </Button>
          </div>
        )
      ) : null}
    </Section>
  );
}

/**
 * Plan limits live in the gym's quotas, which the entitlements route already
 * changes (merging, with a reason in the audit log). Only the limits that
 * changed are sent; a cleared one is sent as 0, which every reader of a quota
 * takes as "no limit" (`checkLimit`, `usageFor`).
 */
function LimitsEditor({ tenant, onDone }: { tenant: TenantDetail; onDone: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(tenant.usage.map((row) => [row.key, row.max === null ? '' : String(row.max)])),
  );
  const [reason, setReason] = useState('');

  const parsed = tenant.usage.map((row) => ({ row, result: parseLimit(row.key, values[row.key] ?? '') }));
  const invalid = parsed.some(({ result }) => !result.ok);
  const changes = Object.fromEntries(
    parsed.flatMap(({ row, result }) => (result.ok && result.value !== row.max ? [[row.key, result.value ?? 0]] : [])),
  );
  const ready = !invalid && Object.keys(changes).length > 0 && reason.trim().length >= REASON_MIN;

  const save = useMutation({
    mutationFn: () =>
      api<{ tenant: TenantDetail }>(`/platform/tenants/${tenant.id}/entitlements`, {
        method: 'PATCH',
        body: { quotas: changes, reason: reason.trim() },
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['platform', 'tenant', tenant.id], result);
      void queryClient.invalidateQueries({ queryKey: ['platform'] });
      onDone();
    },
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-2">
        {parsed.map(({ row, result }) => (
          <Field
            key={row.key}
            label={t('platform.limits.field', { limit: limitLabel(t, row.key) })}
            className="w-[200px]"
            inputMode="numeric"
            value={values[row.key] ?? ''}
            error={result.ok ? undefined : limitError(t, row.key)}
            hint={
              result.ok && result.value !== null && result.value < row.used
                ? t('platform.limits.belowUse', { used: formatNumber(row.used) })
                : t('platform.limits.hint')
            }
            onChange={(event) => setValues({ ...values, [row.key]: event.target.value })}
          />
        ))}
      </div>
      <Field
        label={t('platform.form.reason')}
        hint={t('platform.form.reasonHint')}
        placeholder={t('platform.limits.reasonPlaceholder')}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      {save.isError ? <Alert>{save.error instanceof ApiError ? save.error.message : t('platform.limits.failed')}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="cta" disabled={!ready} pending={save.isPending} pendingLabel={t('platform.form.saving')} onClick={() => save.mutate()}>
          {t('platform.limits.save')}
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={onDone}>
          {t('platform.form.cancel')}
        </Button>
      </div>
    </div>
  );
}
