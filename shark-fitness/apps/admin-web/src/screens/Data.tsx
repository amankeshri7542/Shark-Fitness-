import { useNavigate, useSearch } from '@tanstack/react-router';
import { can, type Permission } from '@shark/domain';
import { useT } from '../lib/i18n';
import { useOnline } from '../lib/realtime';
import { useAdmin } from '../lib/store';
import { Page } from '../ui/shell';
import { PermissionState, Segmented } from '../ui/console';
import { DataImport } from './exchange/DataImport';
import { DataExport } from './exchange/DataExport';
import { SyncConflicts } from './exchange/SyncConflicts';
import { AccountingExport } from './exchange/AccountingExport';

/* ============================================================================
   Data exchange (S09), at `/data`, part of the integrations module.

   - Import: members, memberships and visits from CSV, with a dry run first.
   - Export: the same entities as CSV that imports back as a no-op.
   - Sync and conflicts: connections to other gym software and the records
     that changed on both sides.
   - Accounting export: the GST sales register for Tally or as plain CSV.

   Each tab shows only to the roles whose permission it needs; the server
   checks the same permission on every route.
   ========================================================================= */

export const DATA_TABS = ['import', 'export', 'sync', 'accounting'] as const;
export type DataTab = (typeof DATA_TABS)[number];
export interface DataSearch {
  tab: DataTab;
}

const TAB_PERMISSION: Record<DataTab, Permission> = {
  import: 'data.import',
  export: 'data.export',
  sync: 'data.sync',
  accounting: 'accounting.export',
};

export default function DataScreen() {
  const t = useT();
  const online = useOnline();
  const role = useAdmin((s) => s.viewer?.role);
  const search = useSearch({ strict: false }) as Partial<DataSearch>;
  const navigate = useNavigate();
  const allowed = DATA_TABS.filter((tab) => Boolean(role) && can(role!, TAB_PERMISSION[tab]));

  if (allowed.length === 0) {
    return (
      <Page title={t('data.title')}>
        <PermissionState what={t('data.noPermission')} />
      </Page>
    );
  }
  const tab: DataTab = allowed.includes(search.tab as DataTab) ? (search.tab as DataTab) : allowed[0]!;

  return (
    <Page title={t(`data.tabs.${tab}`)} kicker={t('data.kicker')}>
      <div className="mx-auto flex w-full max-w-[960px] flex-col">
        {allowed.length > 1 ? (
          <div className="border-b border-line p-3.5">
            <Segmented<DataTab>
              label={t('data.tabs.label')}
              size="md"
              value={tab}
              onChange={(next) => void navigate({ to: '/data', search: { tab: next } as never })}
              options={allowed.map((value) => ({ value, label: t(`data.tabs.${value}`) }))}
            />
          </div>
        ) : null}
        {!online ? (
          <p role="status" className="border-b border-line bg-wash-flare px-3.5 py-2 text-[12px]">
            {t('data.offline')}
          </p>
        ) : null}
        {tab === 'import' ? <DataImport /> : tab === 'export' ? <DataExport /> : tab === 'sync' ? <SyncConflicts /> : <AccountingExport />}
      </div>
    </Page>
  );
}
