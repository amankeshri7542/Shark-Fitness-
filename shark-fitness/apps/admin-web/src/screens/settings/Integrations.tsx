import { useState } from 'react';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  WEBHOOK_EVENT_TYPES,
  type ApiKey,
  type ApiKeyScope,
  type WebhookDelivery,
  type WebhookEndpoint,
  type WebhookEventType,
} from '@shark/contracts';
import { formatDateTime } from '@shark/domain/format';
import { ApiError, OfflineError, api } from '../../lib/api';
import { moduleLabel, useT, type MessageKey } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { useAdmin, useBranchTimeZone } from '../../lib/store';
import {
  Button,
  Checkbox,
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
import { ConfirmDialog, Modal } from '../../ui/overlay';

/* ============================================================================
   Settings → Integrations: the public API's keys (S09) and webhooks
   (PF-INT-003).

   API keys belong to the owner (`integrations.manage`): a key is shown once,
   when it is made or rotated, and the server keeps only its hash. Webhooks
   need `settings.manage`. Creating a key or a webhook, rotating either and
   showing a webhook secret ask for a fresh password check (the API decides;
   the console's step-up dialog answers it and retries).
   ========================================================================= */

type T = ReturnType<typeof useT>;
type KeyList = { items: ApiKey[]; scopes: ApiKeyScope[] };
type EndpointList = { items: WebhookEndpoint[] };

export const API_KEYS_QUERY = ['integrations', 'api-keys'] as const;
const WEBHOOKS_QUERY = ['integrations', 'webhooks'] as const;

const GROUPS: Array<{ key: MessageKey; events: WebhookEventType[] }> = [
  { key: 'integrations.group.members', events: ['member.created', 'member.updated'] },
  { key: 'integrations.group.billing', events: ['membership.activated', 'membership.cancelled', 'payment.succeeded', 'payment.failed'] },
  { key: 'integrations.group.attendance', events: ['attendance.checked_in', 'attendance.checked_out'] },
  { key: 'integrations.group.classes', events: ['class.booked', 'class.cancelled', 'class.waitlist_promoted'] },
  { key: 'integrations.group.training', events: ['workout.completed'] },
  { key: 'integrations.group.leads', events: ['lead.created', 'lead.converted'] },
];

const EVENT_LABELS: Record<WebhookEventType, MessageKey> = {
  'member.created': 'integrations.event.memberCreated',
  'member.updated': 'integrations.event.memberUpdated',
  'membership.activated': 'integrations.event.membershipActivated',
  'membership.cancelled': 'integrations.event.membershipCancelled',
  'payment.succeeded': 'integrations.event.paymentSucceeded',
  'payment.failed': 'integrations.event.paymentFailed',
  'attendance.checked_in': 'integrations.event.checkedIn',
  'attendance.checked_out': 'integrations.event.checkedOut',
  'class.booked': 'integrations.event.classBooked',
  'class.cancelled': 'integrations.event.classCancelled',
  'class.waitlist_promoted': 'integrations.event.waitlistPromoted',
  'workout.completed': 'integrations.event.workoutCompleted',
  'lead.created': 'integrations.event.leadCreated',
  'lead.converted': 'integrations.event.leadConverted',
};

const STATE: Record<WebhookEndpoint['state'], { key: MessageKey; tone: Tone }> = {
  active: { key: 'integrations.state.active', tone: 'good' },
  paused: { key: 'integrations.state.paused', tone: 'neutral' },
  disabled: { key: 'integrations.state.disabled', tone: 'bad' },
};

const DELIVERY_STATE: Record<WebhookDelivery['state'], { key: MessageKey; tone: Tone }> = {
  pending: { key: 'integrations.delivery.pending', tone: 'warn' },
  succeeded: { key: 'integrations.delivery.succeeded', tone: 'good' },
  failed: { key: 'integrations.delivery.failed', tone: 'bad' },
};

const KEY_STATE: Record<ApiKey['state'], { key: MessageKey; tone: Tone }> = {
  active: { key: 'integrations.keys.state.active', tone: 'good' },
  expired: { key: 'integrations.keys.state.expired', tone: 'neutral' },
  revoked: { key: 'integrations.keys.state.revoked', tone: 'bad' },
};

const SCOPES: Record<ApiKeyScope, { label: MessageKey; hint: MessageKey }> = {
  'members:read': { label: 'integrations.scope.membersRead', hint: 'integrations.scope.membersReadHint' },
  'contacts:read': { label: 'integrations.scope.contactsRead', hint: 'integrations.scope.contactsReadHint' },
  'memberships:read': { label: 'integrations.scope.membershipsRead', hint: 'integrations.scope.membershipsReadHint' },
  'attendance:read': { label: 'integrations.scope.attendanceRead', hint: 'integrations.scope.attendanceReadHint' },
  'classes:read': { label: 'integrations.scope.classesRead', hint: 'integrations.scope.classesReadHint' },
  'billing:read': { label: 'integrations.scope.billingRead', hint: 'integrations.scope.billingReadHint' },
  'leads:read': { label: 'integrations.scope.leadsRead', hint: 'integrations.scope.leadsReadHint' },
  'leads:write': { label: 'integrations.scope.leadsWrite', hint: 'integrations.scope.leadsWriteHint' },
};

function messageOf(t: T, error: unknown): string {
  if (error instanceof OfflineError) return t('integrations.error.offline');
  if (error instanceof ApiError) return error.fields[0]?.message ?? error.message;
  return t('integrations.error.generic');
}

export default function Integrations({ canManage, canManageKeys }: { canManage: boolean; canManageKeys: boolean }) {
  const t = useT();
  const keys = useQuery({
    queryKey: API_KEYS_QUERY,
    queryFn: () => api<KeyList>('/admin/integrations/api-keys'),
    enabled: canManageKeys,
  });
  const endpoints = useQuery({
    queryKey: WEBHOOKS_QUERY,
    queryFn: () => api<EndpointList>('/admin/integrations/webhooks'),
    enabled: canManage,
  });

  if (!canManage && !canManageKeys) {
    return (
      <div className="flex flex-col items-start gap-2 p-6">
        <Label>{t('integrations.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('integrations.noPermission.body')}</p>
      </div>
    );
  }

  if (isNotLicensed(keys.error) || isNotLicensed(endpoints.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'integrations') })}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <ApiKeys canManage={canManageKeys} query={keys} />
      <Webhooks canManage={canManage} query={endpoints} />
    </div>
  );
}

/* — API keys ————————————————————————————————————————————————————————— */

function ApiKeys({ canManage, query }: { canManage: boolean; query: UseQueryResult<KeyList> }) {
  const t = useT();
  const timeZone = useBranchTimeZone();
  const branches = useAdmin((state) => state.branches);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<{ title: string; secret: string } | null>(null);
  const [rotating, setRotating] = useState<ApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const title = t('integrations.keys.title');
  const time = (iso: string) => formatDateTime(iso, timeZone, 'short');
  const branchName = (id: string | null) => (id ? (branches.find((branch) => branch.id === id)?.name ?? id) : t('integrations.keys.allBranches'));

  return (
    <section aria-label={title} className="border-b border-line">
      <Panel
        title={title}
        action={
          canManage && query.data ? (
            <Button variant="cta" onClick={() => setCreating(true)}>
              {t('integrations.keys.create')}
            </Button>
          ) : null
        }
      >
        <div className="flex flex-col gap-1 px-3.5 pt-3">
          <p className="max-w-[70ch] text-[13px] leading-relaxed text-foam-65">{t('integrations.keys.intro')}</p>
          <p className="max-w-[70ch] text-[12px] text-foam-45">{t('integrations.keys.header')}</p>
        </div>
        {!canManage ? (
          <p role="status" className="p-3.5 text-[13px] text-foam-65">
            {t('integrations.keys.noPermission')}
          </p>
        ) : query.isPending ? (
          <div className="p-3.5" aria-busy="true" aria-label={t('integrations.keys.loading')}>
            <Skeleton className="h-16" />
          </div>
        ) : query.isError ? (
          <ErrorState
            title={t('integrations.keys.error')}
            body={messageOf(t, query.error)}
            {...(query.error instanceof ApiError ? { requestId: query.error.requestId } : {})}
            onRetry={() => void query.refetch()}
            error={query.error}
          />
        ) : query.data.items.length === 0 ? (
          <EmptyState
            title={t('integrations.keys.empty.title')}
            body={t('integrations.keys.empty.body')}
            action={
              <Button variant="outline" onClick={() => setCreating(true)}>
                {t('integrations.keys.create')}
              </Button>
            }
          />
        ) : (
          <TableScroll>
            <Table label={t('integrations.keys.label')}>
              <THead>
                <TH>{t('integrations.keys.column.name')}</TH>
                <TH>{t('integrations.keys.column.key')}</TH>
                <TH>{t('integrations.keys.column.scopes')}</TH>
                <TH>{t('integrations.keys.column.branch')}</TH>
                <TH>{t('integrations.keys.column.lastUsed')}</TH>
                <TH>{t('integrations.keys.column.state')}</TH>
                <TH>
                  <span className="sr-only">{t('integrations.keys.column.actions')}</span>
                </TH>
              </THead>
              <tbody>
                {query.data.items.map((key) => (
                  <TR key={key.id}>
                    <TD>
                      <span className="block font-semibold">{key.name}</span>
                      <span className="block text-[11px] text-foam-45">{t('integrations.keys.createdBy', { name: key.createdByName, at: time(key.createdAt) })}</span>
                      {key.expiresAt && key.state === 'active' ? (
                        <span className="block text-[11px] text-foam-45">{t('integrations.keys.ends', { at: time(key.expiresAt) })}</span>
                      ) : null}
                      {key.previousKeyValidUntil ? (
                        <span className="block text-[11px] text-foam-45">{t('integrations.keys.overlap', { at: time(key.previousKeyValidUntil) })}</span>
                      ) : null}
                    </TD>
                    <TD>
                      <code className="font-utility text-[12px]">{t('integrations.keys.prefix', { prefix: key.prefix })}</code>
                    </TD>
                    <TD>{key.scopes.map((scope) => t(SCOPES[scope].label)).join(', ')}</TD>
                    <TD>{branchName(key.branchId)}</TD>
                    <TD>
                      {key.lastUsedAt
                        ? key.lastUsedIp
                          ? t('integrations.keys.lastUsedFrom', { at: time(key.lastUsedAt), ip: key.lastUsedIp })
                          : time(key.lastUsedAt)
                        : t('integrations.keys.neverUsed')}
                    </TD>
                    <TD>
                      <Chip tone={KEY_STATE[key.state].tone}>{t(KEY_STATE[key.state].key)}</Chip>
                    </TD>
                    <TD>
                      <span className="flex gap-1">
                        {key.state === 'active' ? (
                          <Button variant="ghost" aria-label={`${t('integrations.keys.rotate')} ${key.name}`} onClick={() => setRotating(key)}>
                            {t('integrations.keys.rotate')}
                          </Button>
                        ) : null}
                        {key.state !== 'revoked' ? (
                          <Button variant="ghost" aria-label={`${t('integrations.keys.revoke')} ${key.name}`} onClick={() => setRevoking(key)}>
                            {t('integrations.keys.revoke')}
                          </Button>
                        ) : null}
                      </span>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </TableScroll>
        )}
      </Panel>

      {creating && query.data ? (
        <ApiKeyForm
          scopes={query.data.scopes}
          onClose={() => setCreating(false)}
          onCreated={(value) => {
            setCreating(false);
            setSecret({ title: t('integrations.keySecret.title'), secret: value });
          }}
        />
      ) : null}
      {rotating ? (
        <RotateKey
          apiKey={rotating}
          onClose={() => setRotating(null)}
          onRotated={(value) => {
            setSecret({ title: t('integrations.keySecret.rotatedTitle', { name: rotating.name }), secret: value });
            setRotating(null);
          }}
        />
      ) : null}
      {revoking ? <RevokeKey apiKey={revoking} onClose={() => setRevoking(null)} /> : null}
      <SecretModal
        value={secret}
        onClose={() => setSecret(null)}
        kicker={t('integrations.keySecret.kicker')}
        body={t('integrations.keySecret.body')}
        copyLabel={t('integrations.keySecret.copy')}
        testId="api-key-secret"
      />
    </section>
  );
}

function ApiKeyForm({ scopes, onClose, onCreated }: { scopes: ApiKeyScope[]; onClose: () => void; onCreated: (secret: string) => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const branches = useAdmin((state) => state.branches);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<ApiKeyScope[]>([]);
  const [branchId, setBranchId] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<{ key: ApiKey; secret: string }>('/admin/integrations/api-keys', {
        method: 'POST',
        body: {
          name: name.trim(),
          scopes: chosen,
          branchId: branchId || null,
          expiresAt: expiresOn ? new Date(`${expiresOn}T00:00:00`).toISOString() : null,
        },
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY });
      onCreated(result.secret);
    },
  });
  const toggle = (scope: ApiKeyScope, on: boolean) =>
    setChosen(on ? scopes.filter((item) => item === scope || chosen.includes(item)) : chosen.filter((item) => item !== scope));

  return (
    <Modal
      open
      onClose={onClose}
      title={t('integrations.keyForm.title')}
      kicker={t('integrations.keyForm.kicker')}
      width="w-[min(640px,100%)]"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('integrations.cancel')}
          </Button>
          <Button
            variant="cta"
            type="submit"
            form="api-key-form"
            disabled={!name.trim() || chosen.length === 0}
            pending={create.isPending}
            pendingLabel={t('integrations.keyForm.creating')}
          >
            {t('integrations.keyForm.submit')}
          </Button>
        </>
      }
    >
      <form
        id="api-key-form"
        className="flex flex-col gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t('integrations.keyForm.name')} hint={t('integrations.keyForm.nameHint')} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{t('integrations.keyForm.scopes')}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {scopes.map((scope) => (
              <Checkbox
                key={scope}
                label={t(SCOPES[scope].label)}
                hint={t(SCOPES[scope].hint)}
                checked={chosen.includes(scope)}
                onChange={(change) => toggle(scope, change.target.checked)}
              />
            ))}
          </div>
        </fieldset>
        <SelectField
          label={t('integrations.keyForm.branch')}
          hint={t('integrations.keyForm.branchHint')}
          value={branchId}
          onChange={(event) => setBranchId(event.target.value)}
          options={[{ value: '', label: t('integrations.keys.allBranches') }, ...branches.map((branch) => ({ value: branch.id, label: branch.name }))]}
        />
        <Field
          label={t('integrations.keyForm.expires')}
          hint={t('integrations.keyForm.expiresHint')}
          type="date"
          value={expiresOn}
          onChange={(event) => setExpiresOn(event.target.value)}
        />
        {create.isError ? (
          <p role="alert" className="border border-chum bg-wash-chum p-2.5 text-[13px]">
            {messageOf(t, create.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function RotateKey({ apiKey, onClose, onRotated }: { apiKey: ApiKey; onClose: () => void; onRotated: (secret: string) => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [overlap, setOverlap] = useState<'one_hour' | 'none'>('one_hour');
  const rotate = useMutation({
    mutationFn: () =>
      api<{ key: ApiKey; secret: string }>(`/admin/integrations/api-keys/${apiKey.id}/rotate`, { method: 'POST', body: { previousKeyValidFor: overlap } }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY });
      onRotated(result.secret);
    },
  });
  const choices: Array<{ value: 'one_hour' | 'none'; key: MessageKey }> = [
    { value: 'one_hour', key: 'integrations.keyRotate.oneHour' },
    { value: 'none', key: 'integrations.keyRotate.none' },
  ];
  return (
    <Modal
      open
      onClose={onClose}
      title={t('integrations.keyRotate.title', { name: apiKey.name })}
      kicker={t('integrations.keySecret.kicker')}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('integrations.cancel')}
          </Button>
          <Button variant="cta" pending={rotate.isPending} pendingLabel={t('integrations.keyRotate.pending')} onClick={() => rotate.mutate()}>
            {t('integrations.keyRotate.confirm')}
          </Button>
        </>
      }
    >
      <fieldset className="flex flex-col gap-2 p-4">
        <legend className="mb-2 text-[13px] text-foam-65">{t('integrations.keyRotate.body')}</legend>
        {choices.map((choice) => (
          <label key={choice.value} className="flex cursor-pointer items-start gap-2.5 text-[13px]">
            <input
              type="radio"
              name="api-key-overlap"
              className="mt-0.5 accent-[var(--sf-sonar)]"
              checked={overlap === choice.value}
              onChange={() => setOverlap(choice.value)}
            />
            <span>{t(choice.key)}</span>
          </label>
        ))}
        {rotate.isError ? (
          <p role="alert" className="mt-2 border border-chum bg-wash-chum p-2.5 text-[13px]">
            {messageOf(t, rotate.error)}
          </p>
        ) : null}
      </fieldset>
    </Modal>
  );
}

function RevokeKey({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api<{ key: ApiKey }>(`/admin/integrations/api-keys/${apiKey.id}/revoke`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: API_KEYS_QUERY });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      onConfirm={() => revoke.mutate()}
      title={t('integrations.keyRevoke.title', { name: apiKey.name })}
      consequence={t('integrations.keyRevoke.consequence')}
      confirmLabel={t('integrations.keyRevoke.confirm')}
      pending={revoke.isPending}
      error={revoke.isError ? messageOf(t, revoke.error) : null}
    />
  );
}

/* — Webhooks ———————————————————————————————————————————————————————— */

function Webhooks({ canManage, query }: { canManage: boolean; query: UseQueryResult<EndpointList> }) {
  const t = useT();
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ title: string; secret: string } | null>(null);
  const title = t('integrations.webhooks.title');

  return (
    <section aria-label={title}>
      <Panel
        title={title}
        action={
          canManage ? (
            <Button variant="cta" onClick={() => setCreating(true)}>
              {t('integrations.webhooks.add')}
            </Button>
          ) : null
        }
      >
        <p className="max-w-[70ch] px-3.5 pt-3 text-[13px] leading-relaxed text-foam-65">{t('integrations.webhooks.intro')}</p>
        {!canManage ? (
          <p role="status" className="p-3.5 text-[13px] text-foam-65">
            {t('integrations.webhooks.noPermission')}
          </p>
        ) : query.isPending ? (
          <div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label={t('integrations.webhooks.loading')}>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : query.isError ? (
          <ErrorState title={t('integrations.webhooks.error')} body={messageOf(t, query.error)} onRetry={() => void query.refetch()} error={query.error} />
        ) : query.data.items.length === 0 ? (
          <EmptyState
            title={t('integrations.webhooks.empty.title')}
            body={t('integrations.webhooks.empty.body')}
            action={
              <Button variant="outline" onClick={() => setCreating(true)}>
                {t('integrations.webhooks.add')}
              </Button>
            }
          />
        ) : (
          <div className="mt-3 flex flex-col gap-px bg-line">
            {query.data.items.map((endpoint) => (
              <EndpointCard key={endpoint.id} endpoint={endpoint} onSecret={setRevealed} />
            ))}
          </div>
        )}
      </Panel>

      <EndpointForm
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(secret) => {
          setCreating(false);
          setRevealed({ title: t('integrations.secret.added'), secret });
        }}
      />
      <SecretModal
        value={revealed}
        onClose={() => setRevealed(null)}
        kicker={t('integrations.secret.kicker')}
        body={t('integrations.secret.body')}
        copyLabel={t('integrations.secret.copy')}
        testId="webhook-secret"
      />
    </section>
  );
}

function SecretModal({
  value,
  onClose,
  kicker,
  body,
  copyLabel,
  testId,
}: {
  value: { title: string; secret: string } | null;
  onClose: () => void;
  kicker: string;
  body: string;
  copyLabel: string;
  testId: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const close = () => {
    setCopied(false);
    onClose();
  };
  return (
    <Modal open={value !== null} onClose={close} title={value?.title ?? ''} kicker={kicker}>
      <div className="flex flex-col gap-3 p-4">
        <p className="text-[13px] leading-relaxed text-foam-65">{body}</p>
        <code data-testid={testId} className="break-all border border-line bg-panel px-2.5 py-2 font-utility text-[13px] font-semibold">
          {value?.secret}
        </code>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              void navigator.clipboard
                .writeText(value?.secret ?? '')
                .then(() => setCopied(true))
                .catch(() => undefined)
            }
          >
            {copied ? t('integrations.copied') : copyLabel}
          </Button>
          <Button variant="cta" onClick={close}>
            {t('integrations.done')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function EventPicker({ value, onChange }: { value: WebhookEventType[]; onChange: (next: WebhookEventType[]) => void }) {
  const t = useT();
  const toggle = (event: WebhookEventType, on: boolean) => onChange(on ? [...new Set([...value, event])] : value.filter((item) => item !== event));
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">{t('integrations.events.legend')}</legend>
      <div className="flex gap-2">
        <Button variant="ghost" onClick={() => onChange([...WEBHOOK_EVENT_TYPES])}>
          {t('integrations.events.selectAll')}
        </Button>
        <Button variant="ghost" onClick={() => onChange([])}>
          {t('integrations.events.clear')}
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {GROUPS.map((group) => (
          <div key={group.key} className="flex flex-col gap-1.5">
            <Label>{t(group.key)}</Label>
            {group.events.map((event) => (
              <Checkbox
                key={event}
                label={t(EVENT_LABELS[event])}
                hint={event}
                checked={value.includes(event)}
                onChange={(change) => toggle(event, change.target.checked)}
              />
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function EndpointForm({
  open,
  onClose,
  onCreated,
  endpoint,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (secret: string) => void;
  endpoint?: WebhookEndpoint;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState(endpoint?.url ?? '');
  const [description, setDescription] = useState(endpoint?.description ?? '');
  const [events, setEvents] = useState<WebhookEventType[]>(endpoint?.events ?? []);
  const save = useMutation({
    mutationFn: async () => {
      if (endpoint) {
        const patch: Record<string, unknown> = { description, events };
        if (url !== endpoint.url) patch.url = url;
        await api(`/admin/integrations/webhooks/${endpoint.id}`, { method: 'PATCH', body: patch });
        return null;
      }
      return (await api<{ secret: string }>('/admin/integrations/webhooks', { method: 'POST', body: { url, description, events } })).secret;
    },
    onSuccess: (secret) => {
      void queryClient.invalidateQueries({ queryKey: WEBHOOKS_QUERY });
      if (secret) onCreated?.(secret);
      else onClose();
      if (!endpoint) {
        setUrl('');
        setDescription('');
        setEvents([]);
      }
    },
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={endpoint ? t('integrations.form.editTitle') : t('integrations.form.addTitle')}
      kicker={t('integrations.form.kicker')}
      width="w-[min(640px,100%)]"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            {t('integrations.cancel')}
          </Button>
          <Button
            variant="cta"
            type="submit"
            form="webhook-endpoint-form"
            disabled={!url.trim() || events.length === 0}
            pending={save.isPending}
            pendingLabel={t('integrations.form.saving')}
          >
            {endpoint ? t('integrations.form.save') : t('integrations.webhooks.add')}
          </Button>
        </>
      }
    >
      <form
        id="webhook-endpoint-form"
        className="flex flex-col gap-4 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('integrations.form.url')}
          type="url"
          inputMode="url"
          placeholder={t('integrations.form.urlPlaceholder')}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          hint={t('integrations.form.urlHint')}
        />
        <Field label={t('integrations.form.description')} value={description} maxLength={200} onChange={(event) => setDescription(event.target.value)} />
        <EventPicker value={events} onChange={setEvents} />
        {save.isError ? (
          <p role="alert" className="border border-chum bg-wash-chum p-2.5 text-[13px]">
            {messageOf(t, save.error)}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function EndpointCard({ endpoint, onSecret }: { endpoint: WebhookEndpoint; onSecret: (value: { title: string; secret: string }) => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const timeZone = useBranchTimeZone();
  const [showLog, setShowLog] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'rotate' | 'delete' | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: WEBHOOKS_QUERY });
  const time = (iso: string) => formatDateTime(iso, timeZone, 'short');

  const test = useMutation({
    mutationFn: () => api<{ delivery: WebhookDelivery }>(`/admin/integrations/webhooks/${endpoint.id}/test`, { method: 'POST' }),
    onSuccess: () => {
      refresh();
      void queryClient.invalidateQueries({ queryKey: ['integrations', 'deliveries', endpoint.id] });
    },
  });
  const setState = useMutation({
    mutationFn: (state: 'active' | 'paused') => api(`/admin/integrations/webhooks/${endpoint.id}`, { method: 'PATCH', body: { state } }),
    onSuccess: refresh,
  });
  const rotate = useMutation({
    mutationFn: () => api<{ secret: string }>(`/admin/integrations/webhooks/${endpoint.id}/rotate-secret`, { method: 'POST' }),
    onSuccess: (result) => {
      setConfirm(null);
      refresh();
      onSecret({ title: t('integrations.secret.rotated'), secret: result.secret });
    },
  });
  const reveal = useMutation({
    mutationFn: () => api<{ secret: string }>(`/admin/integrations/webhooks/${endpoint.id}/secret`),
    onSuccess: (result) => onSecret({ title: t('integrations.secret.shown'), secret: result.secret }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/admin/integrations/webhooks/${endpoint.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirm(null);
      refresh();
    },
  });
  const failure = [test, setState, reveal].find((mutation) => mutation.isError);
  const testResult = test.data?.delivery.log.at(-1);
  const last = endpoint.lastDelivery;

  return (
    <Panel
      className="bg-abyss"
      title={
        <span className="flex flex-wrap items-center gap-2 normal-case tracking-normal">
          <span className="break-all font-body text-[13px] font-semibold text-foam">{endpoint.url}</span>
        </span>
      }
      action={<Chip tone={STATE[endpoint.state].tone}>{t(STATE[endpoint.state].key)}</Chip>}
    >
      <div className="flex flex-col gap-3 p-4">
        {endpoint.description ? <p className="text-[13px] text-foam-65">{endpoint.description}</p> : null}
        {endpoint.state === 'disabled' ? (
          <p role="status" className="border border-chum bg-wash-chum p-2.5 text-[13px]">
            {endpoint.disabledReason}
          </p>
        ) : null}
        <dl className="grid gap-x-6 gap-y-1 text-[12px] sm:grid-cols-3">
          <div>
            <dt className="text-foam-45">{t('integrations.card.events')}</dt>
            <dd>
              {endpoint.events.length === WEBHOOK_EVENT_TYPES.length
                ? t('integrations.card.allEvents')
                : endpoint.events.map((event) => t(EVENT_LABELS[event])).join(', ')}
            </dd>
          </div>
          <div>
            <dt className="text-foam-45">{t('integrations.card.lastDelivery')}</dt>
            <dd>
              {last
                ? last.statusCode
                  ? t('integrations.card.lastWithCode', { ok: last.ok ? 'yes' : 'no', code: last.statusCode, at: time(last.at) })
                  : t('integrations.card.last', { ok: last.ok ? 'yes' : 'no', at: time(last.at) })
                : t('integrations.card.nothingSent')}
            </dd>
          </div>
          <div>
            <dt className="text-foam-45">{t('integrations.card.secret')}</dt>
            <dd>
              {endpoint.previousSecretExpiresAt
                ? t('integrations.card.secretOverlap', { hint: endpoint.secretHint, at: time(endpoint.previousSecretExpiresAt) })
                : t('integrations.card.secretHint', { hint: endpoint.secretHint })}
            </dd>
          </div>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            pending={test.isPending}
            pendingLabel={t('integrations.card.sending')}
            disabled={endpoint.state === 'disabled'}
            onClick={() => test.mutate()}
          >
            {t('integrations.card.sendTest')}
          </Button>
          {endpoint.state === 'active' ? (
            <Button variant="outline" pending={setState.isPending} onClick={() => setState.mutate('paused')}>
              {t('integrations.card.pause')}
            </Button>
          ) : (
            <Button variant="outline" pending={setState.isPending} onClick={() => setState.mutate('active')}>
              {endpoint.state === 'disabled' ? t('integrations.card.turnBackOn') : t('integrations.card.resume')}
            </Button>
          )}
          <Button variant="outline" onClick={() => setEditing(true)}>
            {t('integrations.card.edit')}
          </Button>
          <Button variant="outline" pending={reveal.isPending} onClick={() => reveal.mutate()}>
            {t('integrations.card.showSecret')}
          </Button>
          <Button variant="outline" onClick={() => setConfirm('rotate')}>
            {t('integrations.card.rotateSecret')}
          </Button>
          <Button variant="ghost" aria-expanded={showLog} onClick={() => setShowLog(!showLog)}>
            {showLog ? t('integrations.card.hideDeliveries') : t('integrations.card.deliveries')}
          </Button>
          <Button variant="danger" onClick={() => setConfirm('delete')}>
            {t('integrations.card.delete')}
          </Button>
        </div>
        {testResult ? (
          <p role="status" className="text-[12px] text-foam-65">
            {testResult.statusCode
              ? t('integrations.card.testResultWithCode', { ok: testResult.ok ? 'yes' : 'no', code: testResult.statusCode, ms: testResult.latencyMs })
              : t('integrations.card.testResult', { ok: testResult.ok ? 'yes' : 'no', ms: testResult.latencyMs })}
            {testResult.error ? <span className="block">{testResult.error}</span> : null}
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="text-[12px] text-chum">
            {messageOf(t, failure.error)}
          </p>
        ) : null}
      </div>
      {showLog ? <DeliveryLog endpointId={endpoint.id} /> : null}

      {editing ? <EndpointForm open onClose={() => setEditing(false)} endpoint={endpoint} /> : null}
      <ConfirmDialog
        open={confirm === 'rotate'}
        onClose={() => setConfirm(null)}
        onConfirm={() => rotate.mutate()}
        title={t('integrations.rotate.title')}
        consequence={t('integrations.rotate.consequence')}
        confirmLabel={t('integrations.rotate.confirm')}
        tone="cta"
        pending={rotate.isPending}
        error={rotate.isError ? messageOf(t, rotate.error) : null}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        onConfirm={() => remove.mutate()}
        title={t('integrations.delete.title')}
        consequence={t('integrations.delete.consequence')}
        confirmLabel={t('integrations.delete.confirm')}
        pending={remove.isPending}
        error={remove.isError ? messageOf(t, remove.error) : null}
      />
    </Panel>
  );
}

function DeliveryLog({ endpointId }: { endpointId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const timeZone = useBranchTimeZone();
  const [open, setOpen] = useState<string | null>(null);
  const deliveries = useQuery({
    queryKey: ['integrations', 'deliveries', endpointId],
    queryFn: () => api<{ items: WebhookDelivery[] }>(`/admin/integrations/webhooks/${endpointId}/deliveries`),
  });
  const replay = useMutation({
    mutationFn: (deliveryId: string) => api(`/admin/integrations/webhooks/deliveries/${deliveryId}/replay`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['integrations', 'deliveries', endpointId] }),
  });
  const time = (iso: string) => formatDateTime(iso, timeZone, 'short');

  if (deliveries.isPending) return <Skeleton className="m-4 h-20" />;
  if (deliveries.isError) return <ErrorState title={t('integrations.log.error')} body={messageOf(t, deliveries.error)} onRetry={() => void deliveries.refetch()} error={deliveries.error} />;
  if (deliveries.data.items.length === 0) return <EmptyState title={t('integrations.log.empty.title')} body={t('integrations.log.empty.body')} />;
  return (
    <div className="border-t border-line">
      <TableScroll>
        <Table label={t('integrations.log.label')}>
          <THead>
            <TH>{t('integrations.log.column.event')}</TH>
            <TH>{t('integrations.log.column.created')}</TH>
            <TH>{t('integrations.log.column.status')}</TH>
            <TH>{t('integrations.log.column.attempts')}</TH>
            <TH>{t('integrations.log.column.lastAnswer')}</TH>
            <TH>
              <span className="sr-only">{t('integrations.log.column.actions')}</span>
            </TH>
          </THead>
          <tbody>
            {deliveries.data.items.map((delivery) => (
              <DeliveryRow
                key={delivery.id}
                delivery={delivery}
                time={time}
                expanded={open === delivery.id}
                onToggle={() => setOpen(open === delivery.id ? null : delivery.id)}
                onReplay={() => replay.mutate(delivery.id)}
                replaying={replay.isPending && replay.variables === delivery.id}
              />
            ))}
          </tbody>
        </Table>
      </TableScroll>
      {replay.isError ? (
        <p role="alert" className="p-3 text-[12px] text-chum">
          {messageOf(t, replay.error)}
        </p>
      ) : null}
    </div>
  );
}

function DeliveryRow({
  delivery,
  time,
  expanded,
  onToggle,
  onReplay,
  replaying,
}: {
  delivery: WebhookDelivery;
  time: (iso: string) => string;
  expanded: boolean;
  onToggle: () => void;
  onReplay: () => void;
  replaying: boolean;
}) {
  const t = useT();
  const eventKey = EVENT_LABELS[delivery.eventType as WebhookEventType] as MessageKey | undefined;
  return (
    <>
      <TR>
        <TD>
          {delivery.test ? t('integrations.event.test') : eventKey ? t(eventKey) : delivery.eventType}
          {delivery.replayOf ? <span className="ml-1 text-foam-45">{t('integrations.log.replayTag')}</span> : null}
        </TD>
        <TD>{time(delivery.createdAt)}</TD>
        <TD>
          <Chip tone={DELIVERY_STATE[delivery.state].tone}>
            {delivery.test && delivery.state === 'failed' ? t('integrations.delivery.testFailed') : t(DELIVERY_STATE[delivery.state].key)}
          </Chip>
        </TD>
        <TD>{delivery.attempts}</TD>
        <TD>{delivery.lastStatusCode ?? delivery.lastError ?? '—'}</TD>
        <TD>
          <span className="flex gap-1">
            <Button variant="ghost" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? t('integrations.log.hide') : t('integrations.log.show')}
            </Button>
            <Button variant="ghost" pending={replaying} onClick={onReplay}>
              {t('integrations.log.replay')}
            </Button>
          </span>
        </TD>
      </TR>
      {expanded ? (
        <tr>
          <td colSpan={6} className="border-b border-line-10 bg-panel px-3.5 py-2">
            <ol className="flex flex-col gap-1 text-[12px]" aria-label={t('integrations.log.attempts')}>
              {delivery.log.map((attempt) => (
                <li key={attempt.attempt}>
                  {t('integrations.log.attempt', {
                    attempt: attempt.attempt,
                    at: time(attempt.at),
                    status: attempt.statusCode ?? t('integrations.log.noAnswer'),
                    ms: attempt.latencyMs,
                  })}
                  {attempt.error ? <span className="block">{attempt.error}</span> : null}
                  {attempt.responseExcerpt ? <span className="block truncate text-foam-45">{attempt.responseExcerpt}</span> : null}
                </li>
              ))}
              {delivery.nextAttemptAt ? <li className="text-foam-45">{t('integrations.log.nextTry', { at: time(delivery.nextAttemptAt) })}</li> : null}
            </ol>
          </td>
        </tr>
      ) : null}
    </>
  );
}
