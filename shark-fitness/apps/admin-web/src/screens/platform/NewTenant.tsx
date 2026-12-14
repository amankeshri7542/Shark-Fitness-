import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CreateTenantInput, CreateTenantResult, LicenceInput, TenantUsage } from '@shark/contracts';
import { LIMIT_KEYS, SELLABLE_MODULES } from '@shark/domain';
import { formatDateTime } from '@shark/domain/format';
import { ApiError, api } from '../../lib/api';
import { useT, type T } from '../../lib/i18n';
import { useBranchTimeZone } from '../../lib/store';
import { Button, Field, SelectField } from '../../ui/console';
import { Modal } from '../../ui/overlay';
import { Alert, Section } from './shared';
import { DependencyWarning, LicenceRows, limitError, limitLabel, parseLimit } from './TenantPlan';
import { dayNotOver, endOfDay, unmetDependencies, withDependencies, type LicenceDrafts } from './licence-form';

/* ============================================================================
   Opening a new gym (S03).

   One form, in the order an operator has the facts on a signed order form:
   the gym, its owner, its first branch, what it bought, any limits, and why.
   The server creates the owner *invited*, with no password, and answers once
   with a link that lets the owner set their own. That link is shown here and
   nowhere else: it is not stored in the console, and closing the dialog is
   the end of it.

   Nothing is filled in on the gym's behalf that is a business decision. A
   trial needs the day it ends, typed by the operator; there is no default
   length. Every module starts ticked because most gyms take the whole product,
   and unticking is one click each.

   The server asks for a fresh password (and two-step) check before it opens a
   gym. That check is the console's own dialog (ui/SessionGuard.tsx), which
   resends this request unchanged once it passes; if the operator dismisses
   it, nothing was created and the form says so.
   ========================================================================= */

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BRANCH_SLUG = /^[a-z0-9-]+$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const REASON_MIN = 4;

type GymStatus = CreateTenantInput['status'];

interface Values {
  displayName: string;
  legalName: string;
  slug: string;
  timezone: string;
  ownerName: string;
  ownerEmail: string;
  branchName: string;
  branchSlug: string;
  addressLine: string;
  city: string;
  capacity: string;
  opensAt: string;
  closesAt: string;
  status: GymStatus | '';
  trialEnds: string;
  limits: Record<TenantUsage['key'], string>;
  reason: string;
}

const EMPTY: Values = {
  displayName: '',
  legalName: '',
  slug: '',
  // The product is sold in India; any other zone is one edit away.
  timezone: 'Asia/Kolkata',
  ownerName: '',
  ownerEmail: '',
  branchName: '',
  branchSlug: '',
  addressLine: '',
  city: '',
  capacity: '',
  opensAt: '',
  closesAt: '',
  status: '',
  trialEnds: '',
  limits: { branches: '', staffSeats: '', activeMembers: '' },
  reason: '',
};

/** A web address name suggested from a gym or branch name, until somebody types their own. */
export function suggestSlug(name: string, max: number): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/** Where each form value sits in the request, which is how the server names a field it refuses. */
const PATHS: Partial<Record<keyof Values, string>> = {
  ownerName: 'owner.name',
  ownerEmail: 'owner.email',
  branchName: 'branch.name',
  branchSlug: 'branch.slug',
  addressLine: 'branch.addressLine',
  city: 'branch.city',
  capacity: 'branch.capacity',
  opensAt: 'branch.opensAt',
  closesAt: 'branch.closesAt',
};

const clockMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

function allModulesOn(): LicenceDrafts {
  return Object.fromEntries(
    SELLABLE_MODULES.map((module) => [module, { on: true, status: 'active' as const, trialEnds: '', paidUntil: '', original: { trialEndsAt: null, expiresAt: null } }]),
  );
}

/** Problems before sending, by the same paths the server uses for its own field errors. */
function check(t: T, values: Values, now: number): Record<string, string> {
  const errors: Record<string, string> = {};
  const required = t('platform.form.required');
  const need = (path: string, value: string) => {
    if (!value.trim()) errors[path] = required;
  };
  need('displayName', values.displayName);
  need('legalName', values.legalName);
  need('timezone', values.timezone);
  need('owner.name', values.ownerName);
  need('branch.name', values.branchName);
  need('branch.addressLine', values.addressLine);
  need('branch.city', values.city);

  const slug = values.slug.trim();
  if (!slug) errors.slug = required;
  else if (slug.length < 2 || !SLUG.test(slug)) errors.slug = t('platform.newGym.error.slug');

  const branchSlug = values.branchSlug.trim();
  if (!branchSlug) errors['branch.slug'] = required;
  else if (!BRANCH_SLUG.test(branchSlug)) errors['branch.slug'] = t('platform.newGym.error.branchSlug');

  const email = values.ownerEmail.trim();
  if (!email) errors['owner.email'] = required;
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors['owner.email'] = t('platform.newGym.error.email');

  const capacity = values.capacity.trim();
  if (!capacity) errors['branch.capacity'] = required;
  else if (!/^\d+$/.test(capacity) || Number(capacity) < 1 || Number(capacity) > 10_000) errors['branch.capacity'] = t('platform.newGym.error.capacity');

  for (const path of ['branch.opensAt', 'branch.closesAt'] as const) {
    const value = path === 'branch.opensAt' ? values.opensAt.trim() : values.closesAt.trim();
    if (!value) errors[path] = required;
    else if (!CLOCK.test(value)) errors[path] = t('platform.newGym.error.clock');
  }
  if (!errors['branch.opensAt'] && !errors['branch.closesAt'] && clockMinutes(values.closesAt.trim()) <= clockMinutes(values.opensAt.trim())) {
    errors['branch.closesAt'] = t('platform.newGym.error.closesBeforeOpens');
  }

  if (!values.status) errors.status = required;
  // A trial ends on the day the operator types; there is no default length.
  if (values.status === 'trial') {
    if (!values.trialEnds) errors.trialEnds = t('platform.licences.problem.trialMissing');
    else if (endOfDay(values.trialEnds) === null) errors.trialEnds = t('platform.licences.problem.notADay');
    else if (!dayNotOver(values.trialEnds, now)) errors.trialEnds = t('platform.licences.problem.trialOver');
  }

  for (const key of LIMIT_KEYS) {
    if (!parseLimit(key, values.limits[key]).ok) errors[`limits.${key}`] = limitError(t, key);
  }
  if (values.reason.trim().length < REASON_MIN) errors.reason = t('platform.form.reasonShort');
  return errors;
}

function bodyOf(values: Values, modules: LicenceDrafts): CreateTenantInput {
  const status = values.status as GymStatus;
  const trialEndsAt = status === 'trial' ? endOfDay(values.trialEnds) : null;
  const licences: LicenceInput[] = SELLABLE_MODULES.filter((module) => modules[module]?.on).map((module) => ({
    module,
    status,
    trialEndsAt,
    expiresAt: null,
  }));
  const limits: CreateTenantInput['limits'] = {};
  for (const key of LIMIT_KEYS) {
    const parsed = parseLimit(key, values.limits[key]);
    if (parsed.ok && parsed.value !== null) limits[key] = parsed.value;
  }
  return {
    slug: values.slug.trim(),
    legalName: values.legalName.trim(),
    displayName: values.displayName.trim(),
    timezone: values.timezone.trim(),
    owner: { name: values.ownerName.trim(), email: values.ownerEmail.trim() },
    branch: {
      name: values.branchName.trim(),
      slug: values.branchSlug.trim(),
      addressLine: values.addressLine.trim(),
      city: values.city.trim(),
      capacity: Number(values.capacity.trim()),
      opensAt: values.opensAt.trim(),
      closesAt: values.closesAt.trim(),
    },
    status,
    licences,
    limits,
    reason: values.reason.trim(),
  };
}

/** The owner's one-time link, in the same shape as every other staff activation link (ui/AccountActivation.tsx). */
export function ownerActivationLink(activation: CreateTenantResult['activation'], origin = window.location.origin): string {
  return `${origin}/admin/sign-in#${new URLSearchParams({
    activationId: activation.activationId,
    activationToken: activation.token,
    gym: activation.tenantSlug,
  })}`;
}

export default function NewTenantDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Values>(EMPTY);
  const [slugEdited, setSlugEdited] = useState({ gym: false, branch: false });
  const [modules, setModules] = useState<LicenceDrafts>(allModulesOn);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [openedAt] = useState(() => Date.now());

  const local = check(t, values, openedAt);
  const unmet = unmetDependencies(modules);
  const errorFor = (path: string): string | undefined => serverErrors[path] ?? (submitted ? local[path] : undefined);

  const set = <K extends keyof Values>(key: K, value: Values[K], path: string = PATHS[key] ?? key) => {
    setValues((current) => ({ ...current, [key]: value }));
    // A field the operator changed no longer carries what the server said about the old value.
    setServerErrors((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  };

  const create = useMutation({
    mutationFn: (body: CreateTenantInput) => api<CreateTenantResult>('/platform/tenants', { method: 'POST', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform', 'tenants'] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'STEP_UP_REQUIRED') {
        setFormError(t('platform.newGym.stepUp'));
      } else if (error instanceof ApiError && error.status === 409) {
        setServerErrors({ slug: error.message });
        setFormError(null);
      } else if (error instanceof ApiError && error.fields.length > 0) {
        setServerErrors(Object.fromEntries(error.fields.map((field) => [field.path, field.message])));
        setFormError(error.message);
      } else {
        setFormError(error instanceof ApiError ? error.message : t('platform.newGym.failed'));
      }
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    setSubmitted(true);
    setFormError(null);
    if (Object.keys(local).length > 0 || unmet.length > 0) {
      setFormError(t('platform.newGym.fix'));
      return;
    }
    setServerErrors({});
    create.mutate(bodyOf(values, modules));
  };

  const result = create.data;

  return (
    <Modal
      open
      onClose={onClose}
      title={t('platform.newGym.title')}
      width="w-[min(760px,100%)]"
      footer={
        result ? (
          <Button variant="cta" onClick={onClose}>
            {t('platform.newGym.done.close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={create.isPending}>
              {t('platform.form.cancel')}
            </Button>
            <Button variant="cta" type="submit" form="new-gym-form" pending={create.isPending} pendingLabel={t('platform.newGym.submitting')}>
              {t('platform.newGym.submit')}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <Activation result={result} />
      ) : (
        <form id="new-gym-form" noValidate onSubmit={submit} className="flex flex-col">
          <Section title={t('platform.newGym.section.gym')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label={t('platform.newGym.displayName')}
                hint={t('platform.newGym.displayNameHint')}
                value={values.displayName}
                error={errorFor('displayName')}
                autoFocus
                onChange={(event) => {
                  const name = event.target.value;
                  set('displayName', name);
                  if (!slugEdited.gym) set('slug', suggestSlug(name, 64));
                }}
              />
              <Field
                label={t('platform.newGym.legalName')}
                hint={t('platform.newGym.legalNameHint')}
                value={values.legalName}
                error={errorFor('legalName')}
                onChange={(event) => set('legalName', event.target.value)}
              />
              <Field
                label={t('platform.newGym.slug')}
                hint={t('platform.newGym.slugHint')}
                value={values.slug}
                error={errorFor('slug')}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => {
                  setSlugEdited((current) => ({ ...current, gym: true }));
                  set('slug', event.target.value);
                }}
              />
              <Field
                label={t('platform.newGym.timezone')}
                hint={t('platform.newGym.timezoneHint')}
                value={values.timezone}
                error={errorFor('timezone')}
                spellCheck={false}
                onChange={(event) => set('timezone', event.target.value)}
              />
            </div>
          </Section>

          <Section title={t('platform.newGym.section.owner')}>
            <p className="max-w-[70ch] text-[11px] leading-relaxed text-foam-45">{t('platform.newGym.ownerNote')}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label={t('platform.newGym.ownerName')}
                value={values.ownerName}
                error={errorFor('owner.name')}
                autoComplete="off"
                onChange={(event) => set('ownerName', event.target.value)}
              />
              <Field
                label={t('platform.newGym.ownerEmail')}
                type="email"
                inputMode="email"
                autoComplete="off"
                value={values.ownerEmail}
                error={errorFor('owner.email')}
                onChange={(event) => set('ownerEmail', event.target.value)}
              />
            </div>
          </Section>

          <Section title={t('platform.newGym.section.branch')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label={t('platform.newGym.branchName')}
                value={values.branchName}
                error={errorFor('branch.name')}
                onChange={(event) => {
                  const name = event.target.value;
                  set('branchName', name);
                  if (!slugEdited.branch) set('branchSlug', suggestSlug(name, 48));
                }}
              />
              <Field
                label={t('platform.newGym.branchSlug')}
                hint={t('platform.newGym.branchSlugHint')}
                value={values.branchSlug}
                error={errorFor('branch.slug')}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => {
                  setSlugEdited((current) => ({ ...current, branch: true }));
                  set('branchSlug', event.target.value);
                }}
              />
              <Field
                label={t('platform.newGym.address')}
                value={values.addressLine}
                error={errorFor('branch.addressLine')}
                onChange={(event) => set('addressLine', event.target.value)}
              />
              <Field label={t('platform.newGym.city')} value={values.city} error={errorFor('branch.city')} onChange={(event) => set('city', event.target.value)} />
              <Field
                label={t('platform.newGym.capacity')}
                hint={t('platform.newGym.capacityHint')}
                inputMode="numeric"
                value={values.capacity}
                error={errorFor('branch.capacity')}
                onChange={(event) => set('capacity', event.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label={t('platform.newGym.opensAt')}
                  hint={t('platform.newGym.clockHint')}
                  placeholder="06:00"
                  inputMode="numeric"
                  value={values.opensAt}
                  error={errorFor('branch.opensAt')}
                  onChange={(event) => set('opensAt', event.target.value)}
                />
                <Field
                  label={t('platform.newGym.closesAt')}
                  hint={t('platform.newGym.closesHint')}
                  placeholder="22:00"
                  inputMode="numeric"
                  value={values.closesAt}
                  error={errorFor('branch.closesAt')}
                  onChange={(event) => set('closesAt', event.target.value)}
                />
              </div>
            </div>
          </Section>

          <Section title={t('platform.newGym.section.modules')}>
            <div className="flex flex-wrap items-start gap-3">
              <SelectField
                label={t('platform.newGym.status')}
                className="!w-auto"
                value={values.status}
                error={errorFor('status')}
                onChange={(event) => set('status', event.target.value as Values['status'])}
                options={[
                  { value: '', label: t('platform.newGym.status.choose') },
                  { value: 'trial', label: t('platform.newGym.status.trial') },
                  { value: 'active', label: t('platform.newGym.status.active') },
                ]}
              />
              {values.status === 'trial' ? (
                <Field
                  type="date"
                  label={t('platform.newGym.trialEnds')}
                  hint={t('platform.newGym.trialEndsHint')}
                  className="!w-auto"
                  value={values.trialEnds}
                  error={errorFor('trialEnds')}
                  onChange={(event) => set('trialEnds', event.target.value)}
                />
              ) : null}
            </div>
            <p className="max-w-[70ch] text-[11px] leading-relaxed text-foam-45">{t('platform.newGym.modulesNote')}</p>
            <LicenceRows
              modules={SELLABLE_MODULES}
              drafts={modules}
              problems={{}}
              showStatus={false}
              onChange={(module, next) => setModules({ ...modules, [module]: next })}
            />
            <DependencyWarning drafts={modules} onAdd={() => setModules(withDependencies(modules))} />
          </Section>

          <Section title={t('platform.usage.title')}>
            <p className="max-w-[70ch] text-[11px] leading-relaxed text-foam-45">{t('platform.newGym.limitsNote')}</p>
            <div className="flex flex-wrap items-start gap-2">
              {LIMIT_KEYS.map((key) => (
                <Field
                  key={key}
                  label={t('platform.limits.field', { limit: limitLabel(t, key) })}
                  hint={t('platform.limits.hint')}
                  className="w-[200px]"
                  inputMode="numeric"
                  value={values.limits[key]}
                  error={errorFor(`limits.${key}`)}
                  onChange={(event) => set('limits', { ...values.limits, [key]: event.target.value }, `limits.${key}`)}
                />
              ))}
            </div>
          </Section>

          <Section title={t('platform.form.reason')}>
            <Field
              label={t('platform.newGym.reason')}
              hint={t('platform.form.reasonHint')}
              placeholder={t('platform.newGym.reasonPlaceholder')}
              value={values.reason}
              error={errorFor('reason')}
              onChange={(event) => set('reason', event.target.value)}
            />
          </Section>

          {formError ? (
            <div className="px-4 py-3">
              <Alert>{formError}</Alert>
            </div>
          ) : null}
        </form>
      )}
    </Modal>
  );
}

function Activation({ result }: { result: CreateTenantResult }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const link = ownerActivationLink(result.activation);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-[14px] leading-relaxed text-foam">{t('platform.newGym.done.heading', { name: result.tenant.displayName })}</p>
      <p className="max-w-[70ch] border border-flare px-3 py-2 text-[12px] leading-relaxed text-foam-80">{t('platform.newGym.done.once')}</p>
      <div className="flex items-end">
        <Field
          label={t('platform.newGym.done.link')}
          className="flex-1"
          value={link}
          readOnly
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button variant="outline" className="-ml-px" onClick={() => void copy()}>
          {copied ? t('platform.newGym.done.copied') : t('platform.newGym.done.copy')}
        </Button>
      </div>
      {copyFailed ? <Alert>{t('platform.newGym.done.copyBlocked')}</Alert> : null}
      <p className="text-[12px] leading-relaxed text-foam-65">
        {t('platform.newGym.done.forOwner', { email: result.activation.email, time: formatDateTime(result.activation.expiresAt, timeZone) })}
      </p>
    </div>
  );
}
