import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatNumber } from '@shark/domain/format';
import { ApiError, api } from '../lib/api';
import { usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { buttonClass, Bar, Button, Checkbox, Chip, ErrorState, Field, Label, Metric, Panel, Seam, SelectField as ConsoleSelectField, Skeleton, Table, TableScroll, cx, type Tone } from '../ui/console';
import { Modal } from '../ui/overlay';
import { useIdempotentAttempt } from '../lib/idempotent-attempt';
import { MemberEditor } from './MemberEditor';
import { MemberPurchases } from './MemberPurchases';
import { MemberCredits } from './members/MemberCredits';
import { MemberPhotos } from './members/MemberPhotos';
import { MembershipActions } from './members/MembershipActions';
import { FamilySection } from './members/FamilySection';
import { AutopaySection } from './members/AutopaySection';
import { MemberPrivacyPanel } from './members/MemberPrivacyPanel';
import { AccountRecovery } from '../ui/AccountRecovery';
import { AccountActivation } from '../ui/AccountActivation';
import { RecordPaymentSheet } from './Billing';
import { NewTaskDialog } from '../ui/NewTaskDialog';
import type { MemberOrigin } from '@shark/contracts';
import { MemberCrmPanel } from './members/MemberCrm';

interface Detail {
  member: {
    id: string;
    memberNo: string;
    name: string;
    initials: string;
    firstName: string;
    lastName: string;
    addressLine: string | null;
    importedContactOnly?: boolean;
    email: string | null;
    phone: string | null;
    dob: string | null;
    emergencyContact: { name: string; phone: string; relationship: string } | null;
    lifecycle: string;
    joinedOn: string;
    homeBranchId?: string;
    lastVisitLabel: string;
    branchName: string;
    trainerId: string | null;
    trainerName: string | null;
    tags: string[];
    memberNotes: string | null;
    staffNotes?: string | null;
    riskScore: number | null;
    riskBand: 'high' | 'watch' | 'low' | null;
    riskReasons: Array<{ code: string; label: string; points: number }>;
    version: number;
    /** S06: present only when the gym holds CRM. */
    origin?: MemberOrigin | null;
    referralCode?: string | null;
  };
  training: {
    activeAssignment: {
      id: string;
      programName: string;
      version: number;
      week: number;
      of: number;
      block: string;
      state: string;
    } | null;
  };
  level: { level: number; name: string; progressPct: number; nextName: string | null };
  membership: {
    id: string;
    productName: string;
    state: string;
    startedOn: string;
    endsOn: string | null;
    autoRenew: boolean;
    freezeDaysUsed: number;
    freezeRules: { allowed: boolean; maxDaysPerTerm: number; minDaysPerFreeze: number; extendsExpiry: boolean };
    cancellation: { noticeDays: number; description: string };
    priceLabel: string;
  } | null;
  membershipHistory: Array<{ id: string; from: string; to: string; reason: string; actorName: string; relativeTime: string }>;
  billing: {
    outstandingLabel: string;
    invoices: Array<{ id: string; number: string; state: string; issuedOn: string; dueOn: string; totalLabel: string; dueMinor: number; dueLabel: string }>;
  } | null;
  credits: Array<{ kind: string; balance: number }>;
  visits: Array<{ id: string; relativeTime: string; granted: boolean; decision: string; minutes: number | null; overrideByName: string | null; overrideReason: string | null }>;
  workouts: Array<{ id: string; title: string; relativeTime: string; volumeKg: number; sets: number; minutes: number }>;
  bookings: Array<{ id: string; name: string; state: string; relativeTime: string }>;
  audit: Array<{ id: string; action: string; actorName: string; reason: string | null; relativeTime: string; changes: Array<{ field: string; from: string; to: string }> }>;
}

const STATE_TONE: Record<string, Tone> = {
  active: 'good',
  trial: 'accent',
  frozen: 'neutral',
  grace: 'warn',
  expired: 'bad',
  suspended: 'bad',
  cancel_scheduled: 'warn',
  cancelled: 'bad',
  pending_payment: 'warn',
};

type Sheet = 'freeze' | 'cancel' | 'assign-plan' | 'assign-training' | null;

export default function MemberDetailScreen() {
  const { memberId } = useParams({ from: '/console/members/$memberId' });
  const queryClient = useQueryClient();
  const canManage = usePermission('membership.manage');
  const canEdit = usePermission('member.edit');
  const canTraining = usePermission('training.assign');
  const canRecordPayment = usePermission('billing.record_payment');
  const [payingInvoice, setPayingInvoice] = useState<{ id: string; dueLabel: string; dueMinor: number } | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [taskOpen, setTaskOpen] = useState(false);
  const canTask = usePermission('task.view');

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['member', memberId],
    queryFn: () => api<Detail>(`/admin/members/${memberId}`),
  });

  if (isLoading) return <DetailSkeleton />;

  if (error || !data) {
    return (
      <Page title="Member">
        <ErrorState
          title={error instanceof ApiError && error.status === 403 ? 'Not available to your role' : 'Could not load this member'}
          body={
            error instanceof ApiError
              ? error.message
              : 'The API did not answer. Nothing has changed.'
          }
          onRetry={() => void refetch()}
          error={error}
        />
      </Page>
    );
  }

  const m = data.member;
  const status = data.membership?.state === 'pending_payment' ? 'pending_payment'
    : m.lifecycle === 'trial' && !data.membership ? 'awaiting_plan' : m.lifecycle;

  return (
    <Page
      title={m.name}
      kicker={`${m.memberNo} · ${m.branchName}`}
      actions={
        <div className="flex gap-2">
          <Link to="/members" className={buttonClass('ghost')}>
            ← Directory
          </Link>
          {canTask ? (
            <Button variant="outline" onClick={() => setTaskOpen(true)}>
              Create task
            </Button>
          ) : null}
          {canManage && data.membership ? (
            <>
              {data.membership.state === 'frozen' ? (
                <Button variant="outline" onClick={() => setSheet('freeze')}>
                  Unfreeze
                </Button>
              ) : (
                <Button variant="outline" onClick={() => setSheet('freeze')} disabled={!data.membership.freezeRules.allowed}>
                  Freeze
                </Button>
              )}
              <Button variant="danger" onClick={() => setSheet('cancel')}>
                Cancel plan
              </Button>
            </>
          ) : null}
          {canManage && !data.membership ? (
            <Button variant="cta" onClick={() => setSheet('assign-plan')}>
              Assign plan
            </Button>
          ) : null}
        </div>
      }
    >
      {/* Identity strip */}
      {canEdit ? <AccountActivation key={memberId} memberId={memberId} /> : null}
      {canEdit ? <MemberEditor key={`${memberId}:${m.version}`} member={m} onSaved={() => { void queryClient.invalidateQueries({ queryKey: ['member', memberId] }); void queryClient.invalidateQueries({ queryKey: ['members'] }); }} /> : null}
      <AccountRecovery key={`recovery:${memberId}`} memberId={memberId} />
      {canManage ? <MemberPurchases key={`purchases:${memberId}`} memberId={memberId} /> : null}
      {/* S04: pause days, transfers and plan changes, once the first payment has started the membership. */}
      {canManage && data.membership && data.membership.state !== 'pending_payment' ? (
        <MembershipActions key={`membership-actions:${memberId}`} memberId={memberId} memberName={m.name} />
      ) : null}
      {/* S04 round 2: who shares the plan, and the test-mode autopay mandate. Each checks its own permission. */}
      {data.membership && data.membership.state !== 'pending_payment' ? (
        <>
          <FamilySection key={`family:${memberId}`} memberId={memberId} />
          <AutopaySection key={`autopay:${memberId}`} memberId={memberId} />
        </>
      ) : null}
      <MemberCredits key={`credits:${memberId}`} memberId={memberId} />
      {/* S11: under 18 and the guardian's consent; health notes for the owner and the member's own trainer. */}
      <MemberPrivacyPanel key={`privacy:${memberId}`} memberId={memberId} />
      <MemberPhotos key={`photos:${memberId}`} memberId={memberId} />
      <Seam className="border-b border-line">
        <div className="min-w-[190px] flex-1 px-3.5 py-3">
          <Label>Status</Label>
          <div className="mt-1.5 flex items-center gap-2">
            <Chip tone={STATE_TONE[status] ?? 'neutral'}>{status.replace(/_/g, ' ')}</Chip>
            {data.membership ? <span className="text-[12px] text-foam-65">{data.membership.productName}</span> : null}
          </div>
          <p className="mt-1.5 text-[11px] text-foam-45">Joined {m.joinedOn}</p>
        </div>
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Last seen</Label>
          <div className="mt-1.5 font-utility text-[15px] font-semibold">{m.lastVisitLabel}</div>
          <p className="mt-1.5 text-[11px] text-foam-45">{m.trainerName ? `Coach ${m.trainerName}` : 'No coach assigned'}</p>
        </div>
        {data.billing ? (
          <div className="min-w-[150px] flex-1 px-3.5 py-3">
            <Label>Outstanding</Label>
            <div className="mt-1.5">
              <Metric
                value={data.billing.outstandingLabel}
                size="md"
                tone={data.billing.invoices.some((i) => i.dueMinor > 0) ? 'bad' : 'good'}
              />
            </div>
          </div>
        ) : null}
        <div className="min-w-[150px] flex-1 px-3.5 py-3">
          <Label>Tier</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <Metric value={data.level.level} size="md" tone="accent" />
            <span className="text-[12px] text-sonar">{data.level.name}</span>
          </div>
          <Bar className="mt-1.5" value={data.level.progressPct} height="h-[3px]" />
        </div>
      </Seam>

      {/* Risk — always with its reasons and a recommended action, never bare. */}
      {m.riskBand && m.riskBand !== 'low' ? (
        <div className={cx('border-b border-line px-4 py-3', m.riskBand === 'high' ? 'bg-wash-chum' : 'bg-wash-flare')}>
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className={m.riskBand === 'high' ? 'text-chum' : 'text-flare'}>
              {m.riskBand === 'high' ? '×' : '!'}
            </span>
            <span className="font-utility text-[12px] font-semibold uppercase tracking-[0.12em]">
              Retention risk {m.riskScore} · {m.riskBand}
            </span>
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {m.riskReasons.map((r) => (
              <li key={r.code} className="text-[12px] text-foam-65">
                {r.label} <span className="text-foam-35">+{r.points}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px]">
        <div className="seam-y flex flex-col border-b border-line xl:border-r">
          <Panel title="Membership">
            {data.membership ? (
              <div className="px-3.5 py-3">
                <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
                  <div>
                    <Label>Plan</Label>
                    <div className="mt-1 font-utility text-[14px] font-semibold">{data.membership.productName}</div>
                  </div>
                  {/* The header already names a pending payment or a matching
                      lifecycle; repeat the term's state here only when it adds
                      something, such as grace under an active lifecycle. */}
                  {data.membership.state !== 'active' && data.membership.state !== status ? (
                    <div>
                      <Label>State</Label>
                      <div className="mt-1">
                        <Chip tone={STATE_TONE[data.membership.state] ?? 'neutral'}>
                          {data.membership.state.replace(/_/g, ' ')}
                        </Chip>
                      </div>
                    </div>
                  ) : null}
                  <div>
                    <Label>Term</Label>
                    <div className="mt-1 text-[13px]">
                      {data.membership.startedOn} → {data.membership.endsOn ?? 'open-ended'}
                    </div>
                  </div>
                  <div>
                    <Label>Price</Label>
                    <div className="mt-1 font-display text-[15px]">{data.membership.priceLabel}</div>
                  </div>
                  <div>
                    <Label>Renewal</Label>
                    <div className="mt-1">
                      <Chip tone="warn">
                        Manual at reception
                      </Chip>
                    </div>
                  </div>
                  <div>
                    <Label>Freeze used</Label>
                    <div className="mt-1 text-[13px]">
                      {data.membership.freezeDaysUsed} / {data.membership.freezeRules.maxDaysPerTerm} days
                    </div>
                  </div>
                </div>
                <p className="mt-3 border-t border-line pt-2.5 text-[12px] leading-relaxed text-foam-45">
                  {data.membership.cancellation.description}
                </p>
              </div>
            ) : (
              <div className="flex flex-col items-start gap-2 px-3.5 py-3">
                <p className="text-[13px] text-foam-45">No membership on file.</p>
                {canManage ? (
                  <Button variant="cta" onClick={() => setSheet('assign-plan')}>
                    Assign plan
                  </Button>
                ) : null}
              </div>
            )}
          </Panel>

          <Panel title="Recent training">
            {data.workouts.length === 0 ? (
              <p className="px-3.5 py-3 text-[13px] text-foam-45">Nothing logged yet.</p>
            ) : (
              <TableScroll><Table>
                <thead>
                  <tr>
                    <th>Session</th>
                    <th>When</th>
                    <th className="text-right">Volume</th>
                    <th className="text-right">Sets</th>
                    <th className="text-right">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {data.workouts.map((w) => (
                    <tr key={w.id}>
                      <td className="text-[13px]">{w.title}</td>
                      <td className="text-[12px] text-foam-45">{w.relativeTime}</td>
                      <td data-numeric>{formatNumber(w.volumeKg)} kg</td>
                      <td data-numeric>{w.sets}</td>
                      <td data-numeric>{w.minutes}m</td>
                    </tr>
                  ))}
                </tbody>
              </Table></TableScroll>
            )}
          </Panel>

          <TrainingPlanPanel
            training={data.training}
            trainerName={m.trainerName}
            canManage={canTraining}
            onAssign={() => setSheet('assign-training')}
          />

          {data.billing ? (
            <Panel title="Invoices">
              {data.billing.invoices.length === 0 ? (
                <p className="px-3.5 py-3 text-[13px] text-foam-45">No invoices raised.</p>
              ) : (
                <TableScroll><Table>
                  <thead>
                    <tr>
                      <th>Number</th>
                      <th>Issued</th>
                      <th>Due</th>
                      <th>State</th>
                      <th className="text-right">Total</th>
                      <th className="text-right">Outstanding</th>
                      {canRecordPayment ? <th aria-label="Actions" /> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {data.billing.invoices.map((i) => (
                      <tr key={i.id}>
                        <td className="font-utility text-[12px]">{i.number}</td>
                        <td className="text-[12px] text-foam-45">{i.issuedOn}</td>
                        <td className="text-[12px] text-foam-45">{i.dueOn}</td>
                        <td>
                          <Chip
                            tone={i.state === 'paid' ? 'good' : i.state === 'overdue' ? 'bad' : i.state === 'void' ? 'neutral' : 'warn'}
                          >
                            {i.state.replace(/_/g, ' ')}
                          </Chip>
                        </td>
                        <td data-numeric>{i.totalLabel}</td>
                        <td data-numeric className={i.dueMinor > 0 ? 'text-chum' : 'text-foam-25'}>
                          {i.dueMinor > 0 ? i.dueLabel : '—'}
                        </td>
                        {canRecordPayment ? (
                          <td className="text-right">
                            {i.dueMinor > 0 && i.state !== 'void' ? (
                              <Button
                                variant="outline"
                                onClick={() => setPayingInvoice({ id: i.id, dueLabel: i.dueLabel, dueMinor: i.dueMinor })}
                              >
                                Collect
                              </Button>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </Table></TableScroll>
              )}
            </Panel>
          ) : null}
        </div>

        {/* Right rail: contact, timeline, door, audit */}
        <div className="seam-y flex flex-col border-b border-line">
          <Panel title="Contact">
            <dl className="px-3.5 py-3 text-[13px]">
              <div className="flex gap-2 py-1">
                <dt className="w-24 flex-none text-foam-45">Email</dt>
                {/* Wraps rather than cutting the address off (WCAG 1.4.12, UX-ADM-014). */}
                <dd className="min-w-0 break-all">{m.email ?? '—'}</dd>
              </div>
              <div className="flex gap-2 py-1">
                <dt className="w-24 flex-none text-foam-45">Phone</dt>
                <dd>{m.phone ?? '—'}</dd>
              </div>
              <div className="flex gap-2 py-1">
                <dt className="w-24 flex-none text-foam-45">Born</dt>
                <dd>{m.dob ?? '—'}</dd>
              </div>
              {m.emergencyContact ? (
                <div className="flex gap-2 py-1">
                  <dt className="w-24 flex-none text-foam-45">Emergency</dt>
                  <dd>
                    {m.emergencyContact.name} · {m.emergencyContact.phone}
                    <span className="block text-[11px] text-foam-35">{m.emergencyContact.relationship}</span>
                  </dd>
                </div>
              ) : null}
            </dl>
            {m.tags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 border-t border-line px-3.5 py-2.5">
                {m.tags.map((t) => (
                  <Chip key={t} tone="neutral" glyph={false}>
                    {t}
                  </Chip>
                ))}
              </div>
            ) : null}
          </Panel>

          {'referralCode' in m ? <MemberCrmPanel memberId={m.id} origin={m.origin ?? null} referralCode={m.referralCode ?? null} /> : null}

          {/* Private staff notes are only rendered when the role may read them —
              the key is absent from the payload otherwise. */}
          {'staffNotes' in m ? (
            <Panel title="Private staff notes">
              <p className="px-3.5 py-3 text-[13px] leading-relaxed text-foam-65">
                {m.staffNotes || 'Nothing recorded. These are never shown to the member.'}
              </p>
            </Panel>
          ) : null}

          <Panel title="Membership timeline">
            <ul className="px-3.5 py-2">
              {data.membershipHistory.map((h) => (
                <li key={h.id} className="border-l border-line py-2 pl-3">
                  <div className="text-[12px]">
                    <span className="text-foam-45">{h.from}</span>
                    <span aria-hidden="true" className="mx-1.5 text-foam-25">
                      →
                    </span>
                    <span className="text-foam">{h.to}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-foam-45">{h.reason}</div>
                  <div className="mt-0.5 font-utility text-[10px] uppercase tracking-[0.1em] text-foam-35">
                    {h.actorName} · {h.relativeTime}
                  </div>
                </li>
              ))}
              {data.membershipHistory.length === 0 ? (
                <li className="py-2 text-[12px] text-foam-45">No state changes recorded.</li>
              ) : null}
            </ul>
          </Panel>

          <Panel title="Door history">
            <ul>
              {data.visits.slice(0, 8).map((v) => (
                <li key={v.id} className="flex items-center gap-2.5 border-b border-line-10 px-3.5 py-2 last:border-0">
                  <span aria-hidden="true" className={cx('h-1.5 w-1.5 flex-none', v.granted ? 'bg-kelp' : 'bg-chum')} />
                  <span className="flex-1 text-[12px]">{v.relativeTime}</span>
                  {v.overrideByName ? (
                    <span title={v.overrideReason ?? ''}>
                      <Chip tone="warn">override</Chip>
                    </span>
                  ) : !v.granted ? (
                    <Chip tone="bad">denied</Chip>
                  ) : (
                    <span className="font-utility text-[11px] tabular-nums text-foam-45">
                      {v.minutes !== null ? `${v.minutes}m` : 'inside'}
                    </span>
                  )}
                </li>
              ))}
              {data.visits.length === 0 ? (
                <li className="px-3.5 py-3 text-[12px] text-foam-45">Never checked in.</li>
              ) : null}
            </ul>
          </Panel>

          {data.audit.length > 0 ? (
            <Panel title="Audit">
              <ul>
                {data.audit.map((a) => (
                  <li key={a.id} className="border-b border-line-10 px-3.5 py-2 last:border-0">
                    <div className="font-utility text-[11px] font-semibold uppercase tracking-[0.1em] text-foam-65">
                      {a.action.replace(/[._]/g, ' ')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-foam-45">
                      {a.actorName} · {a.relativeTime}
                      {a.reason ? ` · ${a.reason}` : ''}
                    </div>
                    {a.changes.slice(0, 3).map((ch) => (
                      <div key={ch.field} className="mt-0.5 text-[11px] text-foam-35">
                        {ch.field}: {ch.from} → {ch.to}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
      </div>

      {sheet === 'freeze' || sheet === 'cancel' ? (
        <ActionSheet
          kind={sheet}
          detail={data}
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            void queryClient.invalidateQueries({ queryKey: ['member', memberId] });
            void queryClient.invalidateQueries({ queryKey: ['members'] });
          }}
        />
      ) : null}
      {sheet === 'assign-plan' ? (
        <AssignPlanSheet
          memberId={memberId}
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            void queryClient.invalidateQueries({ queryKey: ['member', memberId] });
            void queryClient.invalidateQueries({ queryKey: ['members'] });
          }}
        />
      ) : null}
      {payingInvoice ? (
        <RecordPaymentSheet
          invoiceId={payingInvoice.id}
          dueLabel={payingInvoice.dueLabel}
          dueMinor={payingInvoice.dueMinor}
          onClose={() => setPayingInvoice(null)}
          onDone={() => {
            setPayingInvoice(null);
            void queryClient.invalidateQueries({ queryKey: ['member', memberId] });
            void queryClient.invalidateQueries({ queryKey: ['members'] });
            void queryClient.invalidateQueries({ queryKey: ['billing'] });
          }}
        />
      ) : null}
      {sheet === 'assign-training' ? (
        <AssignTrainingSheet
          memberId={memberId}
          memberBranchName={m.branchName}
          currentTrainerId={m.trainerId}
          hasActiveAssignment={Boolean(data.training.activeAssignment)}
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            void queryClient.invalidateQueries({ queryKey: ['member', memberId] });
            void queryClient.invalidateQueries({ queryKey: ['members'] });
          }}
        />
      ) : null}
      {taskOpen ? (
        <NewTaskDialog
          open
          onClose={() => setTaskOpen(false)}
          prefill={{ title: `Follow up with ${m.name}`, memberId: m.id, branchId: m.homeBranchId ?? null }}
        />
      ) : null}
    </Page>
  );
}

function TrainingPlanPanel({ training, trainerName, canManage, onAssign }: { training: Detail['training']; trainerName: string | null; canManage: boolean; onAssign: () => void }) {
  const active = training.activeAssignment;
  return (
    <Panel title="Training plan" action={canManage ? <Button variant="outline" onClick={onAssign}>{active ? 'Replace plan' : 'Assign plan'}</Button> : null}>
      {active ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-3.5 py-3">
          <div><Label>Program</Label><p className="mt-1 text-[13px]">{active.programName} · v{active.version}</p></div>
          <div><Label>Progress</Label><p className="mt-1 text-[13px]">Week {active.week} of {active.of} · Block {active.block}</p></div>
          <div><Label>Trainer</Label><p className="mt-1 text-[13px]">{trainerName ?? 'Not assigned'}</p></div>
          <Chip tone="good">{active.state}</Chip>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 px-3.5 py-3">
          <p className="text-[13px] text-foam-45">No active program. A published plan can be assigned with a trainer and start date.</p>
          {canManage ? <Button variant="cta" onClick={onAssign}>Assign program</Button> : null}
        </div>
      )}
    </Panel>
  );
}

interface TrainerOption { id: string; name: string; branchIds: string[]; employmentStatus: string }
interface ProgramOption { id: string; name: string; version: number; weeks: number; state: string }

function AssignTrainingSheet({ memberId, memberBranchName, currentTrainerId, hasActiveAssignment, onClose, onDone }: { memberId: string; memberBranchName: string; currentTrainerId: string | null; hasActiveAssignment: boolean; onClose: () => void; onDone: () => void }) {
  const [trainerId, setTrainerId] = useState(currentTrainerId ?? '');
  const [programId, setProgramId] = useState('');
  const [startsOn, setStartsOn] = useState(new Date().toISOString().slice(0, 10));
  const [replaceActive, setReplaceActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trainers = useQuery({
    queryKey: ['staff', 'trainers', memberBranchName],
    queryFn: () => api<{ items: TrainerOption[] }>('/admin/staff?role=trainer&pageSize=100'),
  });
  const programs = useQuery({
    queryKey: ['training', 'programs', 'published'],
    queryFn: () => api<{ items: ProgramOption[] }>('/admin/training/programs?state=published'),
  });
  const attempt = useIdempotentAttempt('training-assignment', memberId);
  const assign = useMutation({
    mutationFn: async () => {
      if (!trainerId) throw new Error('Choose a trainer before assigning a program.');
      if (!programId) throw new Error('Choose a published program.');
      const payload = { memberId, programId, startsOn, trainerId, replaceActive };
      return api('/admin/training/assign-program', { method: 'POST', idempotencyKey: attempt.keyFor(payload), body: payload });
    },
    onSuccess: () => {
      attempt.retire();
      onDone();
    },
    onError: (reason) => setError(reason instanceof ApiError ? reason.message : reason instanceof Error ? reason.message : 'That program could not be assigned.'),
  });

  const branchTrainers = (trainers.data?.items ?? []).filter((trainer) => trainer.employmentStatus === 'active');
  const busy = assign.isPending;
  return (
    <Modal
      open
      onClose={onClose}
      title="Assign training program"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="cta" disabled={!trainerId || !programId || (hasActiveAssignment && !replaceActive)} pending={busy} pendingLabel="Assigning…" onClick={() => assign.mutate()}>Assign program</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
          <p className="text-[12px] text-foam-45">Only active trainers visible to this branch can receive the member.</p>
          {trainers.isLoading || programs.isLoading ? <Skeleton className="h-24" /> : null}
          {trainers.error || programs.error ? <Panel tone="bad"><p className="px-3 py-2.5 text-[12px]">Could not load trainers or published programs. Nothing has changed.</p></Panel> : null}
          {!trainers.isLoading && !programs.isLoading && !trainers.error && !programs.error ? <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SelectField label="Trainer" value={trainerId} onChange={setTrainerId} options={[['', 'Choose trainer'], ...branchTrainers.map((trainer) => [trainer.id, trainer.name] as [string, string])]} />
              <SelectField label="Published program" value={programId} onChange={setProgramId} options={[['', 'Choose program'], ...(programs.data?.items ?? []).map((program) => [program.id, `${program.name} · v${program.version}`] as [string, string])]} />
            </div>
            <Field label="Starts on" type="date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
            {hasActiveAssignment ? <div className="border border-line-strong px-3 py-2.5"><Checkbox checked={replaceActive} onChange={(event) => setReplaceActive(event.target.checked)} label="Replace the current active plan" hint="The old assignment is retained as replaced history." /></div> : null}
          </> : null}
          {error ? <Panel tone="bad"><p className="px-3 py-2.5 text-[12px]">{error}</p></Panel> : null}
      </div>
    </Modal>
  );
}

interface AssignableProduct {
  id: string;
  name: string;
  priceLabel: string;
  cadence: string;
  status: string;
  access: { allBranches: boolean; branchIds: string[] };
}

/** Plan assignment from a member's profile — the missing link once a lead
 *  has been converted (see leads.ts's convert endpoint, which deliberately
 *  stops short of this so Billing owns the money-moving parts). */
function AssignPlanSheet({ memberId, onClose, onDone }: { memberId: string; onClose: () => void; onDone: () => void }) {
  const [productId, setProductId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const products = useQuery({
    queryKey: ['products', 'assignable'],
    queryFn: () => api<{ items: AssignableProduct[] }>('/admin/billing/products'),
  });

  const assign = useMutation({
    mutationFn: () => api<{ activated: boolean; totalMinor: number }>(`/admin/billing/members/${memberId}/assign-plan`, { method: 'POST', body: { productId } }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof ApiError ? e.message : 'That did not work.'),
  });

  const publishedProducts = (products.data?.items ?? []).filter((p) => p.status === 'active');

  return (
    <Modal
      open
      onClose={onClose}
      title="Assign a plan"
      width="w-[min(480px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="cta" size="md" disabled={!productId} pending={assign.isPending} pendingLabel="Assigning…" onClick={() => assign.mutate()}>
            Assign plan
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
          {products.isLoading ? (
            <Skeleton className="h-24" />
          ) : products.error ? (
            <ErrorState title="Could not load plans"
              body={products.error instanceof ApiError ? products.error.message : 'The API did not answer. Reconnect and retry; nothing has changed.'}
              onRetry={() => void products.refetch()}
              error={products.error}
            />
          ) : publishedProducts.length === 0 ? (
            <Panel tone="warn">
              <p className="px-3 py-2.5 text-[12px] leading-relaxed">No published products yet. Publish one from Plans first.</p>
            </Panel>
          ) : (
            <div className="flex flex-col gap-2">
              {publishedProducts.map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center justify-between gap-2 border border-line-strong px-3 py-2.5 has-[:checked]:border-sonar">
                  <span className="flex items-center gap-2.5">
                    <input type="radio" name="product" checked={productId === p.id} onChange={() => setProductId(p.id)} className="h-4 w-4 accent-[var(--sf-sonar)]" />
                    <span className="text-[13px]">{p.name}</span>
                  </span>
                  <span className="font-display text-[13px]">
                    {p.priceLabel} <span className="text-[10px] text-foam-45">/ {p.cadence.replace(/_/g, ' ')}</span>
                  </span>
                </label>
              ))}
            </div>
          )}

          {error ? (
            <Panel tone="bad">
              <p className="px-3 py-2.5 text-[12px] leading-relaxed">{error}</p>
            </Panel>
          ) : null}
      </div>
    </Modal>
  );
}

/** Every destructive or financially significant action states its impact,
 *  its scope, and when it takes effect before it can be confirmed. */
function ActionSheet({ kind, detail, onClose, onDone }: {
  kind: 'freeze' | 'cancel';
  detail: Detail;
  onClose: () => void;
  onDone: () => void;
}) {
  const frozen = detail.membership?.state === 'frozen';
  const [days, setDays] = useState(String(detail.membership?.freezeRules.minDaysPerFreeze ?? 7));
  const [reason, setReason] = useState('');
  const [immediate, setImmediate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: () => {
      const base = `/admin/members/${detail.member.id}`;
      if (kind === 'freeze') {
        return frozen
          ? api(`${base}/unfreeze`, { method: 'POST', body: { reason } })
          : api(`${base}/freeze`, { method: 'POST', body: { days: Number(days), reason } });
      }
      return api(`${base}/cancel`, { method: 'POST', body: { reason, immediate } });
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof ApiError ? e.message : 'That did not work.'),
  });

  const title =
    kind === 'freeze' ? (frozen ? 'Unfreeze this membership' : 'Freeze this membership') : 'Cancel this membership';

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      width="w-[min(520px,100%)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Never mind
          </Button>
          <Button
            variant={kind === 'cancel' ? 'danger' : 'cta'}
            size="md"
            disabled={reason.trim().length < 4}
            pending={run.isPending}
            pendingLabel="Working…"
            onClick={() => run.mutate()}
          >
            {kind === 'cancel' ? 'Cancel membership' : frozen ? 'Unfreeze' : 'Freeze'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5 p-4">
          {kind === 'freeze' && !frozen ? (
            <>
              <Field
                label="Days"
                type="number"
                min={detail.membership?.freezeRules.minDaysPerFreeze ?? 1}
                max={detail.membership?.freezeRules.maxDaysPerTerm ?? 90}
                value={days}
                onChange={(e) => setDays(e.target.value)}
                hint={`Minimum ${detail.membership?.freezeRules.minDaysPerFreeze} days. ${detail.membership?.freezeDaysUsed ?? 0} of ${detail.membership?.freezeRules.maxDaysPerTerm} used this term.`}
              />
              <Panel>
                <p className="px-3 py-2.5 text-[12px] leading-relaxed text-foam-65">
                  {detail.membership?.freezeRules.extendsExpiry
                    ? `The end date moves out by ${days || 0} days. Access pauses for that period.`
                    : 'This plan does not extend the end date when frozen — the member loses those days.'}
                </p>
              </Panel>
            </>
          ) : null}

          {kind === 'cancel' ? (
            <>
              <Panel tone="warn">
                <p className="px-3 py-2.5 text-[12px] leading-relaxed text-foam-80">
                  {detail.membership?.cancellation.description}
                </p>
              </Panel>
              <Checkbox
                checked={immediate}
                onChange={(e) => setImmediate(e.target.checked)}
                label={`Cancel immediately, waiving the ${detail.membership?.cancellation.noticeDays}-day notice`}
                hint={
                  immediate
                    ? 'Access ends now. This cannot be undone — a new membership would have to be created.'
                    : 'Access continues through the notice period. The member keeps their bookings until then.'
                }
              />
            </>
          ) : null}

          <Field
            label="Reason"
            placeholder="Recorded in the audit log"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            hint="Required. Shown in the member's timeline and the audit trail."
          />

          {error ? (
            <Panel tone="bad">
              <p className="px-3 py-2.5 text-[12px] leading-relaxed">{error}</p>
            </Panel>
          ) : null}
      </div>
    </Modal>
  );
}

function DetailSkeleton() {
  return (
    <Page title="Member" kicker="Loading">
      <Seam className="border-b border-line">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="min-w-[150px] flex-1 px-3.5 py-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-6 w-24" />
          </div>
        ))}
      </Seam>
      <Skeleton className="m-4 h-64" />
    </Page>
  );
}

/* Tuple-shaped call sites, the shared control underneath. This screen carried
   its own label-and-select pair, which is how the gap under a label and the
   height of a control came to differ from the rest of the console. */
function SelectField({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<[string, string]> }) {
  return (
    <ConsoleSelectField
      label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      options={options.map(([optionValue, optionLabel]) => ({ value: optionValue, label: optionLabel }))}
    />
  );
}
