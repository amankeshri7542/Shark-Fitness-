import { useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { SetupChecklist } from '@shark/contracts';
import { api } from '../lib/api';
import { useT } from '../lib/i18n';
import { usePermission } from '../lib/store';
import { Page } from '../ui/shell';
import { Chip, PermissionState, TabPanel, Tabs } from '../ui/console';
import Business from './settings/Business';
import Branches from './settings/Branches';
import Regions from './settings/Regions';
import Privacy from './settings/Privacy';
import Setup from './settings/Setup';
import Security from './settings/Security';
import Integrations from './settings/Integrations';
import BillingSettings from './settings/BillingSettings';
import BillingPolicies from './settings/BillingPolicies';
import DeskModeSettings from './settings/DeskModeSettings';
import FrontDeskSettings from './settings/FrontDeskSettings';
import Devices from './settings/Devices';
import Franchise from './settings/Franchise';

/* ============================================================================
   Settings — tenant, branches and policy (PF-TEN).

   Four surfaces, ordered by how a gym is actually set up: what the company is,
   where it trades, what it promises about data, and what is left to do.

   The screen is deliberately a set of forms and tables rather than a
   dashboard. Nobody opens Settings to browse; they open it to change one
   thing, and every section commits on its own so changing that one thing does
   not drag three abandoned edits along with it.

   Which surface is open lives in the URL, because "set your tax number" is
   something one person sends another.
   ========================================================================= */

const TABS = [
  { key: 'business', label: 'Business' },
  { key: 'branches', label: 'Locations' },
  // S03: the label comes from the i18n catalogue (settings.tabs.regions).
  { key: 'regions', label: null },
  { key: 'privacy', label: 'Privacy' },
  { key: 'security', label: 'Security' },
  { key: 'integrations', label: 'Integrations' },
  // S04: payment reminders, and (round 2) branch settlement and test-mode
  // autopay; the label comes from the catalogue (settings.tabs.billing).
  { key: 'billing', label: null },
  // S05: the offline desk and the kiosk (settings.tabs.desk).
  { key: 'desk', label: null },
  // S05: door devices, guest and staff-clock policy (settings.tabs.frontDesk).
  { key: 'frontDesk', label: null },
  // S10: branch ownership, franchisees and royalty rules (settings.tabs.franchise).
  { key: 'franchise', label: null },
  { key: 'setup', label: 'Setup' },
] as const;

export type SettingsTab = (typeof TABS)[number]['key'];

export default function SettingsScreen() {
  const canManage = usePermission('settings.manage');
  const canManageKeys = usePermission('integrations.manage');
  const t = useT();
  const labelOf = (item: (typeof TABS)[number]): string =>
    item.label ??
    (item.key === 'billing' ? t('settings.tabs.billing') : item.key === 'desk' ? t('settings.tabs.desk') : item.key === 'frontDesk' ? t('settings.tabs.frontDesk') : item.key === 'franchise' ? t('settings.tabs.franchise') : t('settings.tabs.regions'));
  const { tab } = useSearch({ from: '/console/settings' });
  const navigate = useNavigate({ from: '/settings' });

  // Loaded on every tab: the outstanding count belongs beside the tab that
  // clears it, not only on the tab nobody opens.
  const setup = useQuery({
    queryKey: ['settings', 'setup'],
    queryFn: () => api<SetupChecklist>('/admin/settings/setup'),
    enabled: canManage,
    staleTime: 30_000,
  });

  if (!canManage) {
    return (
      <Page title="Settings">
        <PermissionState what="Gym settings" />
      </Page>
    );
  }

  const outstanding = setup.data ? setup.data.total - setup.data.done : 0;

  return (
    <Page
      title="Settings"
      kicker={TABS.filter((item) => item.key === tab).map(labelOf)[0]}
      actions={
        setup.data && !setup.data.readyToOpen ? (
          <Chip tone="warn">
            {setup.data.items.filter((i) => i.blocking && !i.done).length} before members arrive
          </Chip>
        ) : setup.data ? (
          <Chip tone="good">Ready to open</Chip>
        ) : null
      }
    >
      <Tabs
        panelled
        label="Settings"
        active={tab}
        items={TABS.map((item) => ({
          key: item.key,
          label: labelOf(item),
          ...(item.key === 'setup' && outstanding > 0 ? { hint: String(outstanding) } : {}),
        }))}
        onChange={(key) => void navigate({ search: () => ({ tab: key as SettingsTab }), replace: true })}
      />

      <TabPanel id={tab}>
        {tab === 'business' ? <Business canManage={canManage} /> : null}
        {tab === 'branches' ? <Branches canManage={canManage} /> : null}
        {tab === 'regions' ? <Regions canManage={canManage} /> : null}
        {tab === 'privacy' ? <Privacy canManage={canManage} /> : null}
        {tab === 'security' ? <Security canManage={canManage} /> : null}
        {tab === 'integrations' ? <Integrations canManage={canManage} canManageKeys={canManageKeys} /> : null}
        {tab === 'billing' ? (
          <>
            <BillingSettings canManage={canManage} />
            <BillingPolicies canManage={canManage} />
          </>
        ) : null}
        {tab === 'desk' ? <DeskModeSettings canManage={canManage} /> : null}
        {tab === 'frontDesk' ? (
          <>
            <FrontDeskSettings canManage={canManage} />
            <Devices canManage={canManage} />
          </>
        ) : null}
        {tab === 'franchise' ? <Franchise /> : null}
        {tab === 'setup' ? <Setup canManage={canManage} /> : null}
      </TabPanel>
    </Page>
  );
}
