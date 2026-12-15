import { useState, type ReactNode } from 'react';
import { zonedDay } from '@shark/domain';
import { saveBlob } from '../../lib/api';
import { useT } from '../../lib/i18n';
import { useAdmin, useBranchScope } from '../../lib/store';
import { SelectField } from '../../ui/console';

/**
 * The branch a data screen works on. With one branch selected in the frame,
 * that branch. Otherwise the person picks one, or, where the server takes
 * "every branch I may see" (`allowAll`), leaves it at all of them.
 */
export function useDataBranch(allowAll: boolean): { branchId: string | null; picker: ReactNode } {
  const t = useT();
  const scope = useBranchScope();
  const branches = useAdmin((s) => s.branches);
  const [picked, setPicked] = useState<string | null>(null);
  const fallback = allowAll ? null : (branches[0]?.id ?? null);
  const branchId = scope.branchId ?? (picked === '' ? null : picked) ?? fallback;
  const picker =
    scope.branchId === null && (branches.length > 1 || allowAll) ? (
      <SelectField
        label={t('data.branch')}
        value={branchId ?? ''}
        onChange={(event) => setPicked(event.target.value)}
        options={[...(allowAll ? [{ value: '', label: t('data.branch.all') }] : []), ...branches.map((branch) => ({ value: branch.id, label: branch.name }))]}
      />
    ) : null;
  return { branchId, picker };
}

/** Saves CSV text the server built (it starts with a byte-order mark, for spreadsheets) as a file. */
export function downloadCsv(csv: string, filename: string): void {
  saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
}

/** Today in a zone, as `YYYY-MM-DD`. */
export function todayIn(timeZone: string): string {
  return zonedDay(Date.now(), timeZone);
}
