import { formatTime } from '@shark/domain/format';
import { useOnline } from '../lib/realtime';
import { useMemberTimeZone } from '../lib/store';
import { useT } from '../lib/i18n';
import { useCacheMeta } from '../lib/persisted-cache';

/** 24-hour clock in the member's branch zone: "07:42". */
export function savedAtLabel(savedAt: number, timeZone: string): string {
  return formatTime(savedAt, timeZone, '24h');
}

/**
 * Says plainly that what is on screen may be out of date, and how old it is.
 * Writes still work offline (the outbox queues them); reads are the saved copy.
 */
export function OfflineBanner() {
  const online = useOnline();
  const savedAt = useCacheMeta((s) => s.savedAt);
  const timeZone = useMemberTimeZone();
  const t = useT();
  if (online) return null;
  return (
    <div
      role="status"
      data-testid="offline-banner"
      className="sf-safe-x flex flex-none items-center gap-2 border-b border-flare/35 bg-wash-flare py-2 text-[12px] text-foam-80"
    >
      <span aria-hidden="true" className="font-display text-[13px] leading-none text-flare">
        !
      </span>
      <span>
        {savedAt ? t('shell.offline.savedAt', { time: savedAtLabel(savedAt, timeZone) }) : t('shell.offline.saved')}
      </span>
    </div>
  );
}
