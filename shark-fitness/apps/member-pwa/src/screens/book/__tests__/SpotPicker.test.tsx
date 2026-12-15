import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { SpotSheet, type ClassSpots } from '../SpotPicker';

/* The spot picker on its own (S07): placement on the room grid, labels, the
   keyboard group and what it hands back. Book.tsx's flow is in BookRules.test.tsx. */

const spots: ClassSpots = {
  rows: 2,
  cols: 3,
  spots: [
    { id: 'A1', label: 'A1', row: 0, col: 0, taken: false },
    { id: 'A2', label: 'A2', row: 0, col: 1, taken: true },
    { id: 'A3', label: 'A3', row: 0, col: 2, taken: false },
    { id: 'B1', label: 'B1', row: 1, col: 0, taken: false },
  ],
};

const open = (onConfirm = vi.fn(), busy = false) =>
  render(<SpotSheet name="Spin" time="07:13" spots={spots} busy={busy} onConfirm={onConfirm} onClose={vi.fn()} />);

describe('SpotSheet', () => {
  it('lays each spot on its row and column, counting from the first grid line', () => {
    open();
    const dialog = screen.getByRole('dialog', { name: 'Pick your spot' });
    const cell = (name: string) => within(dialog).getByRole('radio', { name }).closest('label')!;
    expect(cell('Spot A1, free').style.gridRow).toBe('1');
    expect(cell('Spot A1, free').style.gridColumn).toBe('1');
    expect(cell('Spot A3, free').style.gridColumn).toBe('3');
    expect(cell('Spot B1, free').style.gridRow).toBe('2');
  });

  it('keeps 44 px targets so the grid fits a 360 px screen, scrolling sideways when wider', () => {
    open();
    const grid = within(screen.getByRole('dialog')).getByRole('radio', { name: 'Spot A1, free' }).closest('label')!.parentElement!;
    expect(grid.style.gridTemplateColumns).toBe('repeat(3, minmax(44px, 1fr))');
    expect(grid.parentElement!.className).toContain('overflow-x-auto');
  });

  it('is one radio group: free spots enabled, taken ones not, any free spot chosen first', () => {
    open();
    const radios = within(screen.getByRole('group', { name: /Spots in the room · 3 of 4 free/ })).getAllByRole('radio');
    expect(radios).toHaveLength(5);
    expect(new Set(radios.map((radio) => radio.getAttribute('name')))).toEqual(new Set(['spot']));
    expect(radios[0]).toHaveAccessibleName('Any free spot');
    expect(radios[0]).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Spot A2, taken' })).toBeDisabled();
  });

  it('hands back the spot chosen, or null for any free spot', () => {
    const onConfirm = vi.fn();
    open(onConfirm);
    fireEvent.click(screen.getByRole('button', { name: 'Book any free spot' }));
    expect(onConfirm).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole('radio', { name: 'Spot A3, free' }));
    fireEvent.click(screen.getByRole('button', { name: 'Book spot A3' }));
    expect(onConfirm).toHaveBeenLastCalledWith('A3');
  });

  it('says it is booking and takes no second tap while busy', () => {
    const onConfirm = vi.fn();
    open(onConfirm, true);
    const button = screen.getByRole('button', { name: 'Booking…' });
    expect(button).toBeDisabled();
  });
});
