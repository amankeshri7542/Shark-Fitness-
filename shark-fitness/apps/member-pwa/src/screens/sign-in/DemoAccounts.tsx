import { Panel } from '../../ui/primitives';

/**
 * The SAMPLE accounts, shown only in local development (`import.meta.env.DEV`),
 * so production builds drop this file. It is a developer aid, not member copy,
 * and stays in English.
 */
export function DemoAccounts({ onPick }: { onPick: (identifier: string) => void }) {
  return (
    <Panel className="mt-auto p-3.5">
      <span className="font-utility text-[10px] font-semibold uppercase tracking-[0.14em] text-foam-45">Demo accounts</span>
      <div className="mt-2 flex flex-col gap-1.5 text-[12px] leading-relaxed text-foam-65">
        <button type="button" className="text-left hover:text-sonar" onClick={() => onPick('aman@sharkfitness.in')}>
          <span className="text-foam">aman@sharkfitness.in</span> — member, active, mid-block
        </button>
        <button type="button" className="text-left hover:text-sonar" onClick={() => onPick('rohit@sharkfitness.in')}>
          <span className="text-foam">rohit@sharkfitness.in</span> — grace period, failed payment
        </button>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-foam-35">
        Password sign-in for both is <span className="text-foam-50">shark1234</span>. Staff use the dashboard.
      </p>
    </Panel>
  );
}
