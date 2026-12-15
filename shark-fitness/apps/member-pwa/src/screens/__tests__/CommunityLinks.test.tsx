import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/api')>()), api }));
vi.mock('@tanstack/react-router', async () => ({ Link: (await import('./communityHarness')).MockLink }));

import { useLocale } from '../../lib/i18n';
import { BoardLinks, PrivacyLinks, WearablesLink } from '../community/Links';
import { renderScreen, signIn } from './communityHarness';

/* S08: the one-line ways into the community and data screens from Pack, Progress and Profile. */

afterEach(() => {
  api.mockReset();
  act(() => useLocale.setState({ locale: 'en' }));
});

describe('community links', () => {
  it('Pack links to the board with the unread count, and to the leaderboards', async () => {
    signIn();
    api.mockResolvedValue({ items: [], unread: 2 });
    renderScreen(<BoardLinks />);
    expect(screen.getByRole('link', { name: /Gym board/ })).toHaveAttribute('href', '/pack/board');
    expect(screen.getByRole('link', { name: /Leaderboards and PRs/ })).toHaveAttribute('href', '/pack/leaderboards');
    expect(await screen.findByText('2 unread announcements')).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith('/member/engagement/announcements');
  });

  it('shows no badge when everything is read, and no links without the engagement licence', async () => {
    signIn();
    api.mockResolvedValue({ items: [], unread: 0 });
    const first = renderScreen(<BoardLinks />);
    await screen.findByRole('link', { name: /Gym board/ });
    expect(screen.queryByText(/unread/)).not.toBeInTheDocument();
    first.unmount();
    api.mockClear();
    signIn(['member_app', 'training']);
    const { container } = renderScreen(<BoardLinks />);
    expect(container).toBeEmptyDOMElement();
    expect(api).not.toHaveBeenCalled();
  });

  it('Progress links to steps and sleep only with the training licence', () => {
    signIn();
    const first = renderScreen(<WearablesLink />);
    expect(screen.getByRole('link', { name: /Steps and sleep/ })).toHaveAttribute('href', '/progress/wearables');
    first.unmount();
    signIn(['member_app', 'engagement']);
    const { container } = renderScreen(<WearablesLink />);
    expect(container).toBeEmptyDOMElement();
  });

  it('Profile links to the privacy centre and notification settings, in Hindi too', () => {
    signIn(['member_app']);
    act(() => useLocale.setState({ locale: 'hi' }));
    renderScreen(<PrivacyLinks />);
    expect(screen.getByRole('link', { name: /प्राइवेसी सेंटर/ })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: /सूचना सेटिंग/ })).toHaveAttribute('href', '/notifications/preferences');
  });
});
