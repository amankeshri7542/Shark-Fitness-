import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DemoAccounts } from '../sign-in/DemoAccounts';

/** The SAMPLE accounts on the sign-in screen in local development only (S08: moved out of SignIn.tsx). */
describe('DemoAccounts', () => {
  it('lists the two SAMPLE members and hands the chosen address back', () => {
    const onPick = vi.fn();
    render(<DemoAccounts onPick={onPick} />);
    expect(screen.getByText('Demo accounts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /rohit@sharkfitness\.in/ }));
    expect(onPick).toHaveBeenCalledWith('rohit@sharkfitness.in');
    fireEvent.click(screen.getByRole('button', { name: /aman@sharkfitness\.in/ }));
    expect(onPick).toHaveBeenLastCalledWith('aman@sharkfitness.in');
  });
});
