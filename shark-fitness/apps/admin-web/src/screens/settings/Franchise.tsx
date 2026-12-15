import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { BranchOwnershipView, OwnershipType, SetBranchOwnershipInput } from '@shark/contracts';
import { ApiError, api } from '../../lib/api';
import { moduleLabel, useT } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { usePermission } from '../../lib/store';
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
} from '../../ui/console';
import RoyaltyRules from './RoyaltyRules';

/* ============================================================================
   Settings → Franchise (S10): who owns each branch, and what a franchised one
   pays.

   Every branch is company-owned until the owner says otherwise. Marking one
   franchised records the franchisee (legal name, optional GSTIN, a contact);
   it does not by itself make the branch owe anything: that takes a royalty
   rule, and until one exists the branch says "No royalty rule set". Owner
   only (`franchise.manage`), every save asks for a fresh sign-in (the API
   answers STEP_UP_REQUIRED and the console's session handler asks), and every
   save is audited on the server.
   ========================================================================= */

const KEY = ['settings', 'franchise'] as const;

const messageOf = (error: unknown, fallback: string): string => (error instanceof ApiError ? error.message : fallback);

export default function Franchise() {
  const t = useT();
  const canManage = usePermission('franchise.manage');
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [rulesFor, setRulesFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const branches = useQuery({
    queryKey: KEY,
    queryFn: () => api<{ items: BranchOwnershipView[] }>('/admin/franchise/branches'),
    enabled: canManage,
  });

  if (!canManage) {
    return (
      <div className="flex flex-col items-start gap-2 p-6">
        <Label>{t('franchise.noPermission.title')}</Label>
        <p className="max-w-[46ch] text-[13px] leading-relaxed text-foam-65">{t('franchise.noPermission.body')}</p>
      </div>
    );
  }
  if (isNotLicensed(branches.error)) {
    return (
      <div role="status" className="flex flex-col items-start gap-1.5 p-6">
        <Label>{t('licence.notIncluded.title')}</Label>
        <p className="text-[12px] text-foam-65">{t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })}</p>
      </div>
    );
  }
  if (branches.isLoading) {
    return (
      <div aria-busy="true" aria-label={t('franchise.loading')}>
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (branches.error || !branches.data) {
    return (
      <ErrorState
        title={t('franchise.error.title')}
        body={messageOf(branches.error, t('franchise.error.body'))}
        onRetry={() => void branches.refetch()}
        {...(branches.error instanceof ApiError ? { requestId: branches.error.requestId } : {})}
        error={branches.error}
      />
    );
  }

  const items = branches.data.items;
  const edited = items.find((item) => item.branchId === editing) ?? null;
  const ruled = items.find((item) => item.branchId === rulesFor) ?? null;

  return (
    <>
      <p className="max-w-[80ch] border-b border-line px-3.5 py-2.5 text-[12px] leading-relaxed text-foam-65">{t('franchise.intro')}</p>
      {notice ? (
        <Panel tone="good" className="border-b border-line">
          <p role="status" className="px-3.5 py-2.5 text-[12px]">
            {notice}
          </p>
        </Panel>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title={t('franchise.empty.title')} body={t('franchise.empty.body')} />
      ) : (
        <TableScroll className="border-b border-line">
          <Table label={t('franchise.table.label')}>
            <THead>
              <TH>{t('franchise.col.branch')}</TH>
              <TH>{t('franchise.col.ownership')}</TH>
              <TH>{t('franchise.col.franchisee')}</TH>
              <TH>{t('franchise.col.rule')}</TH>
              <TH align="right">{t('franchise.edit')}</TH>
            </THead>
            <tbody>
              {items.map((item) => (
                <TR key={item.branchId}>
                  <TD>{item.branchName}</TD>
                  <TD>
                    {item.ownershipType === 'franchise' ? (
                      <Chip tone="accent">{t('franchise.ownership.franchise')}</Chip>
                    ) : (
                      t('franchise.ownership.companyOwned')
                    )}
                  </TD>
                  <TD>{item.franchisee?.legalName ?? ''}</TD>
                  <TD>
                    {item.ownershipType !== 'franchise'
                      ? ''
                      : item.currentRuleId
                        ? t('franchise.rule.inForce')
                        : item.hasOpenRule
                          ? t('franchise.rule.scheduledOnly')
                          : t('franchise.rule.none')}
                  </TD>
                  <TD align="right">
                    <span className="inline-flex gap-2">
                      <Button
                        variant="ghost"
                        aria-label={`${t('franchise.edit')}: ${item.branchName}`}
                        onClick={() => {
                          setNotice(null);
                          setRulesFor(null);
                          setEditing(item.branchId);
                        }}
                      >
                        {t('franchise.edit')}
                      </Button>
                      {item.ownershipType === 'franchise' ? (
                        <Button
                          variant="ghost"
                          aria-label={`${t('franchise.rules')}: ${item.branchName}`}
                          onClick={() => {
                            setNotice(null);
                            setEditing(null);
                            setRulesFor(item.branchId);
                          }}
                        >
                          {t('franchise.rules')}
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

      {edited ? (
        <OwnershipForm
          key={edited.branchId}
          branch={edited}
          onCancel={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            setNotice(t('franchise.notice.saved', { branch: saved.branchName }));
            void queryClient.invalidateQueries({ queryKey: KEY });
            void queryClient.invalidateQueries({ queryKey: ['reports', 'royalty'] });
          }}
        />
      ) : null}

      {ruled ? (
        <RoyaltyRules
          key={ruled.branchId}
          branchId={ruled.branchId}
          branchName={ruled.branchName}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: KEY });
            void queryClient.invalidateQueries({ queryKey: ['reports', 'royalty'] });
          }}
        />
      ) : null}
    </>
  );
}

function OwnershipForm({
  branch,
  onCancel,
  onSaved,
}: {
  branch: BranchOwnershipView;
  onCancel: () => void;
  onSaved: (saved: BranchOwnershipView) => void;
}) {
  const t = useT();
  const [ownership, setOwnership] = useState<OwnershipType>(branch.ownershipType);
  const [legalName, setLegalName] = useState(branch.franchisee?.legalName ?? '');
  const [gstin, setGstin] = useState(branch.franchisee?.gstin ?? '');
  const [contactName, setContactName] = useState(branch.franchisee?.contactName ?? '');
  const [contactPhone, setContactPhone] = useState(branch.franchisee?.contactPhone ?? '');
  const [contactEmail, setContactEmail] = useState(branch.franchisee?.contactEmail ?? '');

  const save = useMutation({
    mutationFn: () => {
      const body: SetBranchOwnershipInput =
        ownership === 'company_owned'
          ? { ownershipType: 'company_owned' }
          : {
              ownershipType: 'franchise',
              franchisee: {
                legalName: legalName.trim(),
                gstin: gstin.trim() ? gstin.trim().toUpperCase() : null,
                contactName: contactName.trim(),
                contactPhone: contactPhone.trim(),
                contactEmail: contactEmail.trim() ? contactEmail.trim() : null,
              },
            };
      return api<BranchOwnershipView>(`/admin/franchise/branches/${encodeURIComponent(branch.branchId)}`, { method: 'PUT', body });
    },
    onSuccess: onSaved,
  });

  // The server's field errors, by path, beside the field they name.
  const fieldError = (path: string): string | undefined => {
    if (!(save.error instanceof ApiError)) return undefined;
    return save.error.fields.find((field) => field.path === path || field.path === `franchisee.${path}`)?.message;
  };
  const lockedFranchise = branch.ownershipType === 'franchise' && branch.hasOpenRule;
  const incomplete = ownership === 'franchise' && (!legalName.trim() || !contactName.trim() || !contactPhone.trim());

  return (
    <section aria-label={t('franchise.form.title', { branch: branch.branchName })} className="border-b border-line">
      <form
        className="flex flex-col gap-3 px-3.5 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!incomplete) save.mutate();
        }}
      >
        <Label>{t('franchise.form.title', { branch: branch.branchName })}</Label>
        <SelectField
          label={t('franchise.form.ownership')}
          className="max-w-[280px]"
          value={ownership}
          onChange={(e) => setOwnership(e.target.value as OwnershipType)}
          options={[
            { value: 'company_owned', label: t('franchise.ownership.companyOwned'), disabled: lockedFranchise },
            { value: 'franchise', label: t('franchise.ownership.franchise') },
          ]}
        />
        {lockedFranchise ? <p className="text-[12px] text-foam-65">{t('franchise.form.openRule')}</p> : null}
        {ownership === 'franchise' ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('franchise.form.legalName')} value={legalName} maxLength={200} required onChange={(e) => setLegalName(e.target.value)} error={fieldError('legalName')} />
            <Field
              label={t('franchise.form.gstin')}
              hint={t('franchise.form.gstinHint')}
              value={gstin}
              maxLength={20}
              onChange={(e) => setGstin(e.target.value)}
              error={fieldError('gstin')}
            />
            <Field label={t('franchise.form.contactName')} value={contactName} maxLength={120} required onChange={(e) => setContactName(e.target.value)} error={fieldError('contactName')} />
            <Field
              label={t('franchise.form.contactPhone')}
              type="tel"
              value={contactPhone}
              required
              onChange={(e) => setContactPhone(e.target.value)}
              error={fieldError('contactPhone')}
            />
            <Field
              label={t('franchise.form.contactEmail')}
              hint={t('franchise.form.optional')}
              type="email"
              value={contactEmail}
              maxLength={200}
              onChange={(e) => setContactEmail(e.target.value)}
              error={fieldError('contactEmail')}
            />
          </div>
        ) : branch.ownershipType === 'franchise' ? (
          <p className="text-[12px] text-foam-65">{t('franchise.form.companyOwnedNote')}</p>
        ) : null}
        <p className="text-[11px] text-foam-45">{t('franchise.form.stepUp')}</p>
        {save.isError ? (
          <p role="alert" className="text-[12px] text-chum">
            {messageOf(save.error, t('franchise.failed'))}
          </p>
        ) : null}
        <span className="inline-flex gap-2">
          <Button type="submit" variant="cta" disabled={incomplete} pending={save.isPending} pendingLabel={t('franchise.form.saving')}>
            {t('franchise.form.save')}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {t('franchise.form.cancel')}
          </Button>
        </span>
      </form>
    </section>
  );
}
