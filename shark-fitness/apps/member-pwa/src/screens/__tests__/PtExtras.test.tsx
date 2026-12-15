import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Viewer } from '@shark/contracts';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

import { ApiError } from '../../lib/api';
import { useSession } from '../../lib/store';
import { DietPlanCard } from '../pt/DietPlanCard';
import { PtLink } from '../pt/PtLink';

/* S07 (K-66): the coach's diet plan on Train, and the way into PT. */

const viewer = (modules: string[]) =>
  ({
    userId: 'usr_m', tenantId: 'ten_shark', memberId: 'mbr_m', staffId: null, name: 'Sample Member', initials: 'SM', email: null,
    role: 'member', accountState: 'active', homeBranchId: 'br_kor', permittedBranchIds: ['br_kor'], permissions: [],
    preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false },
    modules,
  }) as unknown as Viewer;

const plan = {
  id: 'dp_1', memberId: 'mbr_m', trainerId: 'stf_priya', trainerName: 'Priya Shah', version: 3,
  kcal: 2200, proteinG: 140, carbsG: null, fatG: 70, waterMl: 3000,
  meals: [{ name: 'SAMPLE breakfast', note: 'oats and curd' }, { name: 'SAMPLE dinner', note: '' }],
  notes: 'SAMPLE eat dal daily', state: 'active', createdAt: '2026-12-01T00:00:00.000Z',
};

const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);

beforeEach(() => useSession.setState({ viewer: viewer(['member_app', 'pt', 'training']), status: 'signed-in' } as never));
afterEach(() => api.mockReset());

describe('DietPlanCard', () => {
  it('shows the coach’s plan read only, leaving out targets the coach did not set', async () => {
    api.mockResolvedValue({ dietPlan: plan });
    wrap(<DietPlanCard />);
    const card = await screen.findByRole('region', { name: 'Diet plan from your coach' });
    expect(card).toHaveTextContent('From Priya Shah · version 3');
    expect(card).toHaveTextContent('2200 kcal');
    expect(card).toHaveTextContent('140 g');
    expect(card).toHaveTextContent('3000 ml');
    expect(card).not.toHaveTextContent('Carbs');
    expect(card).toHaveTextContent('SAMPLE breakfast');
    expect(card).toHaveTextContent('oats and curd');
    expect(card).toHaveTextContent('SAMPLE eat dal daily');
    expect(card).toHaveTextContent('Your coach sets this plan. Ask them to change it.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/member/training/diet-plan');
  });

  it('shows nothing when there is no plan', async () => {
    api.mockResolvedValue({ dietPlan: null });
    const { container } = wrap(<DietPlanCard />);
    await vi.waitFor(() => expect(api).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when the read fails or training is not licensed', async () => {
    api.mockRejectedValue(new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'x', requestId: 'r' } }));
    const { container } = wrap(<DietPlanCard />);
    await vi.waitFor(() => expect(api).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});

describe('PtLink', () => {
  it('links to personal training when the gym holds it', () => {
    wrap(<PtLink />);
    const link = screen.getByRole('link', { name: /Personal training/ });
    expect(link).toHaveAttribute('href', '/pt');
    expect(link.className).toContain('min-h-11');
  });

  it('is not shown when the gym does not hold PT', () => {
    useSession.setState({ viewer: viewer(['member_app', 'training']) } as never);
    wrap(<PtLink />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
