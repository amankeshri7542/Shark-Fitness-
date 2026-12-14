import { describe, expect, it } from 'vitest';
import { isRedirect } from '@tanstack/react-router';
import { trainerLanding } from '../router';
import { signInAs } from '../test/harness';

/* S07: the trainer role lands on Today in the trainer console; every other role keeps the Command Center. */
describe('trainer landing', () => {
  it('sends a trainer from / to the trainer console', () => {
    signInAs('trainer');
    let thrown: unknown;
    try {
      trainerLanding();
    } catch (error) {
      thrown = error;
    }
    expect(isRedirect(thrown)).toBe(true);
    expect(thrown).toMatchObject({ to: '/trainer', search: { tab: 'today' } });
  });

  it('leaves other roles on the Command Center', () => {
    for (const role of ['owner', 'branch_manager', 'reception'] as const) {
      signInAs(role);
      expect(() => trainerLanding()).not.toThrow();
    }
  });
});
