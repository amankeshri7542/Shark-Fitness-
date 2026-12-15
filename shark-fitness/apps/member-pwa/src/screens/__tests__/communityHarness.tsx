import type { ReactElement } from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ErrorEnvelope, Viewer } from '@shark/contracts';
import { ApiError } from '../../lib/api';
import { useSession } from '../../lib/store';

/* Shared set-up for the S08 community and data screen tests. Each test file
   still mocks lib/api and the router itself (vi.mock is hoisted per file). */

export const viewer = {
  userId: 'usr_m', tenantId: 'ten_shark', memberId: 'mbr_m', staffId: null, name: 'Sample Member', initials: 'SM', email: null,
  role: 'member', accountState: 'active', homeBranchId: 'br_kor', permittedBranchIds: ['br_kor'], permissions: [],
  preferences: { register: 'plain', unitSystem: 'metric', theme: 'dark', haptics: true, reducedMotion: false },
  modules: ['member_app', 'engagement', 'training'],
} as unknown as Viewer;

export function signIn(modules: string[] = ['member_app', 'engagement', 'training']): void {
  useSession.setState({
    viewer: { ...viewer, modules } as Viewer,
    status: 'signed-in',
    branches: [{ id: 'br_kor', name: 'Koramangala Depot', timezone: 'Asia/Kolkata' }],
    activeBranchId: 'br_kor',
  } as never);
}

export function renderScreen(ui: ReactElement): RenderResult {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
}

export const notLicensed = (module: string) =>
  new ApiError(403, { error: { code: 'MODULE_NOT_LICENSED', message: 'Not licensed', requestId: 'r', details: { module } } });
export const forbidden = () => new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Not allowed', requestId: 'r' } });
export const serverError = () => new ApiError(500, { error: { code: 'INTERNAL', message: 'Broken', requestId: 'r' } });
export const refusal = (status: number, code: ErrorEnvelope['error']['code'], message: string, details: Record<string, unknown> = {}) =>
  new ApiError(status, { error: { code, message, requestId: 'r', details } });

/** The router's Link, as a plain anchor. */
export function MockLink({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={to} className={className}>
      {children}
    </a>
  );
}
