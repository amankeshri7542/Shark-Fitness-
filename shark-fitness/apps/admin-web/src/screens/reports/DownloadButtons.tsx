import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { DownloadFormat, ReportDownloadInput } from '@shark/contracts';
import { ApiError, apiDownload, saveBlob } from '../../lib/api';
import { moduleLabel, useT } from '../../lib/i18n';
import { isNotLicensed } from '../../lib/membership-changes';
import { Button } from '../../ui/console';

/* ============================================================================
   CSV and Excel downloads of one report (S10).

   Both go through `POST /v1/admin/reports/download`, which builds the file
   from the report's table model: the same permission, fresh sign-in and
   audit row as the CSV export, and a formula-safe workbook. The file is
   saved as the server named it; nothing is built in the browser.
   ========================================================================= */

/** What the report is, without the format: the buttons add that. */
export type DownloadRequest = ReportDownloadInput extends infer U ? (U extends unknown ? Omit<U, 'format'> : never) : never;

export default function DownloadButtons({
  request,
  canExport,
  disabled,
  formats = ['csv', 'xlsx'],
}: {
  request: DownloadRequest;
  canExport: boolean;
  /** Offline, or the report has not loaded: nothing to download yet. */
  disabled?: boolean;
  formats?: DownloadFormat[];
}) {
  const t = useT();
  const [saved, setSaved] = useState<string | null>(null);
  const download = useMutation({
    mutationFn: (format: DownloadFormat) =>
      apiDownload('/admin/reports/download', {
        body: { ...request, format },
        branchId: request.branchId ?? null,
      }),
    onMutate: () => setSaved(null),
    onSuccess: ({ blob, filename }, format) => {
      const name = filename ?? `shark-${request.kind}.${format}`;
      saveBlob(blob, name);
      setSaved(name);
    },
  });

  if (!canExport) {
    return (
      <Button variant="outline" disabled>
        {t('reportDownload.notPermitted')}
      </Button>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span className="inline-flex gap-2">
        {formats.map((format) => (
          <Button
            key={format}
            variant="outline"
            disabled={disabled || download.isPending}
            pending={download.isPending && download.variables === format}
            pendingLabel={t('reportDownload.preparing')}
            onClick={() => download.mutate(format)}
          >
            {format === 'csv' ? t('reportDownload.csv') : t('reportDownload.excel')}
          </Button>
        ))}
      </span>
      {download.isError ? (
        <p role="alert" className="text-[11px] text-chum">
          {isNotLicensed(download.error)
            ? t('licence.notIncluded.body', { module: moduleLabel(t, 'reports') })
            : download.error instanceof ApiError
              ? download.error.message
              : t('reportDownload.failed')}
        </p>
      ) : saved ? (
        <p role="status" className="text-[11px] text-foam-45">
          {t('reportDownload.saved', { filename: saved })} {t('reportDownload.audited')}
        </p>
      ) : null}
    </div>
  );
}
