import { formatTime } from '@shark/domain/format';
import { clearFinished, flushDeskQueue, retryFailed, useDeskQueue, type DeskQueueEntry } from '../../lib/desk-outbox';
import { useT, type MessageKey, type T } from '../../lib/i18n';
import { deskMessages } from '../../i18n/en-desk';
import { Button, Chip, Panel } from '../../ui/console';

/**
 * The desk's offline queue (S05): what was recorded while the desk had no
 * connection, and what the server made of it. Counts by status, the newest
 * attempts with their result ("Synced: refused — reason"), a retry for the
 * ones that failed, and a send that runs by itself once on reconnect.
 *
 * Hidden while there is nothing to show and the desk is online.
 */

/** The reason a sync refused an attempt, in the console's language. */
export function reasonText(t: T, reason: string | null): string {
  // Decision codes are snake_case (denied_token_expired); catalogue keys are lower camel.
  const code = (reason ?? 'unknown').replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  const key = `desk.reason.${code}`;
  return key in deskMessages ? t(key as MessageKey) : t('desk.reason.unknown');
}

export function statusText(t: T, entry: DeskQueueEntry): string {
  switch (entry.status) {
    case 'queued':
      return t('desk.queue.status.queued');
    case 'sending':
      return t('desk.queue.status.sending');
    case 'synced':
      return entry.reason === 'already_checked_in' ? t('desk.queue.status.already') : t('desk.queue.status.admitted');
    case 'refused':
      return t('desk.queue.status.refused', { reason: reasonText(t, entry.reason) });
    case 'failed':
      return entry.lastError ? t('desk.queue.status.failed', { error: entry.lastError }) : t('desk.queue.status.failedUnknown');
  }
}

const STATUS_TONE = { queued: 'warn', sending: 'accent', synced: 'good', refused: 'bad', failed: 'bad' } as const;

export function OfflineQueue({ online, timeZone }: { online: boolean; timeZone: string }) {
  const t = useT();
  const { entries, counts } = useDeskQueue();

  if (entries.length === 0 && online) return null;

  const waiting = counts.queued + counts.sending;
  return (
    <Panel
      title={t('desk.queue.title')}
      tone={counts.refused + counts.failed > 0 ? 'bad' : waiting > 0 ? 'warn' : 'plain'}
      className="border-b border-line"
      action={
        <div className="flex flex-wrap gap-2">
          {counts.queued > 0 ? (
            <Button variant="outline" disabled={!online} onClick={() => void flushDeskQueue()}>
              {t('desk.queue.sendNow')}
            </Button>
          ) : null}
          {counts.failed > 0 ? (
            <Button variant="outline" disabled={!online} onClick={() => void retryFailed()}>
              {t('desk.queue.retry')}
            </Button>
          ) : null}
          {counts.synced + counts.refused > 0 ? (
            <Button variant="ghost" onClick={() => void clearFinished()}>
              {t('desk.queue.clear')}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-wrap gap-2 px-3.5 pt-3" aria-label={t('desk.queue.title')}>
        {(['queued', 'sending', 'synced', 'refused', 'failed'] as const).map((status) =>
          counts[status] > 0 ? (
            <Chip key={status} tone={STATUS_TONE[status]}>
              {t(`desk.queue.count.${status}`, { count: counts[status] })}
            </Chip>
          ) : null,
        )}
      </div>
      {entries.length === 0 ? (
        <p className="px-3.5 py-3 text-[12px] text-foam-45">{t('desk.queue.empty')}</p>
      ) : (
        <ul className="mt-2 flex flex-col border-t border-line">
          {entries.slice(0, 20).map((entry) => (
            <li key={entry.key} className="flex flex-wrap items-center gap-3 border-b border-line-10 px-3.5 py-2 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px]">{entry.memberName ?? entry.label ?? t('desk.offline.unknownMember')}</div>
                <div className="font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">
                  {t('desk.queue.capturedAt', { time: formatTime(entry.capture.capturedAt, timeZone) })}
                  {entry.capture.admittedOffline ? ` · ${t('desk.queue.admittedOffline')}` : ''}
                </div>
              </div>
              <span role="status" className="text-[12px]">
                {statusText(t, entry)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!online && waiting > 0 ? <p className="px-3.5 pb-3 text-[11px] text-foam-45">{t('desk.queue.offlineNote')}</p> : null}
    </Panel>
  );
}
