import { useState } from 'react';
import { useBookT } from './copy';
import { Sheet } from '../../ui/Sheet';
import { Button, Display, cx } from '../../ui/primitives';

export interface ClassSpot {
  id: string;
  label: string;
  /** From 0. */
  row: number;
  /** From 0. */
  col: number;
  taken: boolean;
}

export interface ClassSpots {
  rows: number;
  cols: number;
  spots: ClassSpot[];
}

/**
 * Pick a spot in a class that has a spot map (S07). Only shown when the class
 * has one; without a map there is nothing to pick and booking is one tap.
 *
 * The map is a group of native radio buttons laid out on the room's grid, so
 * arrow keys move between free spots, a taken spot cannot be chosen, and a
 * screen reader hears "Spot A3, free". "Any free spot" comes first and is the
 * default: the server then gives the first free spot. At 360 px a grid of up to
 * seven columns fits; a wider room scrolls sideways inside the sheet.
 */
export function SpotSheet({ name, time, spots, busy, onConfirm, onClose }: {
  name: string;
  time: string;
  spots: ClassSpots;
  busy: boolean;
  onConfirm: (spotId: string | null) => void;
  onClose: () => void;
}) {
  const t = useBookT();
  const [choice, setChoice] = useState<string | null>(null);
  const free = spots.spots.filter((spot) => !spot.taken).length;
  const chosen = spots.spots.find((spot) => spot.id === choice) ?? null;

  return (
    <Sheet label={t('book.spot.sheet')} onClose={onClose}>
      <Display size="sm" as="h2">
        {t('book.spot.sheet')}
      </Display>
      <p className="mt-2.5 text-[14px] leading-relaxed text-pretty text-foam-80">{t('book.spot.intro', { name, time })}</p>

      <fieldset className="mt-3">
        <legend className="font-utility text-[11px] uppercase tracking-[0.12em] text-foam-45">
          {t('book.spot.legend')} · {t('book.spot.counts', { free, total: spots.spots.length })}
        </legend>

        <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2.5 border border-line px-3 has-[:checked]:border-sonar has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-sonar">
          <input
            type="radio"
            name="spot"
            value=""
            checked={choice === null}
            onChange={() => setChoice(null)}
            className="h-5 w-5 accent-[var(--sf-sonar)]"
          />
          <span className="text-[14px]">{t('book.spot.any')}</span>
        </label>

        <div className="-mx-1 mt-2 overflow-x-auto px-1 pb-1">
          <div
            className="grid gap-1.5"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, spots.cols)}, minmax(44px, 1fr))` }}
          >
            {spots.spots.map((spot) => (
              <label
                key={spot.id}
                // Rows and columns count from 0 on the wire; CSS grid lines from 1.
                style={{ gridRow: spot.row + 1, gridColumn: spot.col + 1 }}
                className={cx(
                  'relative flex min-h-11 min-w-11 items-center justify-center border font-utility text-[13px] font-semibold',
                  spot.taken
                    ? 'cursor-not-allowed border-line text-foam-35 line-through'
                    : 'cursor-pointer border-line text-foam hover:border-foam-50',
                  choice === spot.id && 'border-sonar bg-sonar text-on-accent',
                  'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-sonar',
                )}
              >
                <input
                  type="radio"
                  name="spot"
                  value={spot.id}
                  checked={choice === spot.id}
                  disabled={spot.taken}
                  onChange={() => setChoice(spot.id)}
                  aria-label={t(spot.taken ? 'book.spot.taken' : 'book.spot.free', { label: spot.label })}
                  className="sr-only"
                />
                <span aria-hidden="true">{spot.label}</span>
              </label>
            ))}
          </div>
        </div>
      </fieldset>

      <div className="mt-3.5 flex gap-2.5">
        <Button variant="cta" size="lg" className="flex-1" onClick={() => onConfirm(choice)} disabled={busy}>
          {busy ? t('book.spot.busy') : chosen ? t('book.spot.confirm', { label: chosen.label }) : t('book.spot.confirmAny')}
        </Button>
        <Button variant="outline" size="lg" onClick={onClose}>
          {t('book.spot.close')}
        </Button>
      </div>
    </Sheet>
  );
}
