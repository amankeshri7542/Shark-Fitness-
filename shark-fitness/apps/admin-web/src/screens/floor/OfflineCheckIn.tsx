import { useState } from 'react';
import { formatTime } from '@shark/domain/format';
import type { DeskOffline, OfflineVerdict } from '../../lib/desk-mode';
import { searchRoster } from '../../lib/desk-outbox';
import { useT } from '../../lib/i18n';
import { Button, Field, Panel } from '../../ui/console';

/**
 * Check-in by name while the desk is offline (S05): a search of the member
 * list this desk saved while it was online, and a button that records the
 * attempt for the offline queue. With no recent saved list it says so, and
 * the pass scan above still records attempts.
 *
 * What the desk may say about a recorded attempt is the owner's choice: by
 * default "recorded, not yet checked", never "in".
 */

export function OfflineVerdictNotice({ verdict, name }: { verdict: OfflineVerdict; name: string | null }) {
  const t = useT();
  const text =
    verdict === 'admitted_offline'
      ? name
        ? t('desk.offline.verdict.admitted', { name })
        : t('desk.offline.verdict.admittedScan')
      : name
        ? t('desk.offline.verdict.unchecked', { name })
        : t('desk.offline.verdict.uncheckedScan');
  return (
    <Panel tone={verdict === 'admitted_offline' ? 'good' : 'warn'} className="border border-line">
      <p role="status" className="px-3.5 py-2.5 text-[13px] leading-relaxed">
        {text}
      </p>
    </Panel>
  );
}

export function OfflineCheckIn({ desk, timeZone }: { desk: DeskOffline; timeZone: string }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [recorded, setRecorded] = useState<{ verdict: OfflineVerdict; name: string } | null>(null);
  const [failed, setFailed] = useState(false);

  if (!desk.branchId) {
    return <p className="p-3.5 text-[12px] leading-relaxed text-foam-65">{t('desk.offline.noBranch')}</p>;
  }
  if (!desk.roster) {
    return <p className="p-3.5 text-[12px] leading-relaxed text-foam-65">{t('desk.offline.noRoster')}</p>;
  }

  const matches = searchRoster(desk.roster, query);
  const record = async (member: { memberId: string; name: string }): Promise<void> => {
    setFailed(false);
    try {
      const { verdict } = await desk.captureCheckIn(member);
      setRecorded({ verdict, name: member.name });
      setQuery('');
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-3.5">
      <Field
        label={t('desk.offline.searchLabel')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        hint={t('desk.offline.searchHint', { savedAt: formatTime(desk.roster.savedAt, timeZone) })}
        className="max-w-[380px]"
      />
      {desk.roster.truncated ? <p className="text-[11px] text-foam-45">{t('desk.offline.truncated', { count: desk.roster.items.length })}</p> : null}
      {query.trim().length >= 2 ? (
        matches.length > 0 ? (
          <ul className="flex flex-col border border-line">
            {matches.map((row) => (
              <li key={row.memberId} className="flex items-center gap-3 border-b border-line-10 px-3 py-2 last:border-b-0">
                <span className="grid h-8 w-8 flex-none place-items-center border border-line-strong font-utility text-[10px] font-semibold">
                  {row.initials}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px]">{row.name}</div>
                  <div className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">{row.memberNo}</div>
                </div>
                <Button variant="cta" onClick={() => void record({ memberId: row.memberId, name: row.name })}>
                  {t('desk.offline.record')}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] text-foam-45">{t('desk.offline.noMatch', { query: query.trim() })}</p>
        )
      ) : null}
      {failed ? (
        <p role="alert" className="text-[12px] text-chum">
          {t('desk.offline.recordFailed')}
        </p>
      ) : null}
      {recorded ? <OfflineVerdictNotice verdict={recorded.verdict} name={recorded.name} /> : null}
    </div>
  );
}
