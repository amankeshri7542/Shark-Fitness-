import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Viewer } from '@shark/contracts';
import { ApiError, api } from '../lib/api';
import { useSession, useViewer } from '../lib/store';
import { ScreenBody, Stack } from '../ui/shell';
import { MoreMenu } from '../ui/MoreMenu';
import { PushSettings } from '../ui/PushSettings';
import { SignOutPanel } from '../ui/SignOut';
import { LanguageSwitch } from '../ui/LanguageSwitch';
import { useT } from '../lib/i18n';
import { screenCatalogue } from '../lib/i18n-screen';
import { profileEn } from '../i18n/en-profile';
import { profileHi } from '../i18n/hi-profile';
import { PrivacyLinks } from './community/Links';
import { requestDeletionAndSignOut } from '../lib/session';
import { useNavigate } from '@tanstack/react-router';
import {
  Button,
  Chip,
  Display,
  ErrorState,
  Label,
  Panel,
  SectionRule,
  Segmented,
  Skeleton,
} from '../ui/primitives';

const useProfileT = screenCatalogue(profileEn, { hi: profileHi });

/**
 * Profile, preferences, privacy and devices.
 *
 * Privacy copy is plain register throughout — consent, export and deletion are
 * exactly the surfaces where the predator voice would be wrong. Each control
 * states what it does before it is used, and the destructive one states what
 * survives it.
 */

interface Consent {
  purpose: string;
  granted: boolean;
  required: boolean;
  description: string;
  updatedAt: string;
}

interface SessionRow {
  id: string;
  userAgent: string;
  ip: string;
  current: boolean;
  lastSeenLabel?: string;
  createdAt?: string;
}

export default function ProfileScreen() {
  const viewer = useViewer();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const t = useProfileT();
  const common = useT();

  const consents = useQuery({
    queryKey: ['consents'],
    queryFn: () => api<{ items: Consent[] }>('/me/consents'),
  });

  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ items: SessionRow[] }>('/me/sessions'),
  });

  const fail = (err: unknown): void =>
    setError(err instanceof ApiError ? err.message : t('profile.failed'));

  // Applied at once (theme, motion, units and tone change on screen before
  // the server answers) and rolled back if the save fails. The viewer lives in
  // the session store, not the query cache, so the server's answer goes there.
  const savePreferences = useMutation({
    mutationFn: (patch: Partial<Viewer['preferences']>) =>
      api<{ viewer: Viewer }>('/me/preferences', { method: 'PATCH', body: patch }),
    onMutate: (patch) => {
      const before = useSession.getState().viewer;
      if (before) useSession.getState().setViewer({ ...before, preferences: { ...before.preferences, ...patch } });
      return { before };
    },
    onSuccess: (result, patch) => {
      setError(null);
      useSession.getState().setViewer(result.viewer);
      // Tone changes server-composed copy; nothing else needs a refetch.
      if (patch.register) void queryClient.invalidateQueries();
    },
    onError: (err, _patch, context) => {
      if (context?.before) useSession.getState().setViewer(context.before);
      fail(err);
    },
  });

  const setConsent = useMutation({
    mutationFn: (input: { purpose: string; granted: boolean }) =>
      api('/me/consents', { method: 'PUT', body: input }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ['consents'] });
    },
    onError: fail,
  });

  const revoke = useMutation({
    mutationFn: (sessionId: string) => api(`/me/sessions/${sessionId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setError(null);
      setMessage(t('profile.deviceSignedOut'));
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: fail,
  });

  const exportData = useMutation({
    mutationFn: () => api<{ message: string }>('/me/data-export', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setError(null);
      setMessage(r.message);
    },
    onError: fail,
  });

  // The server locks the account and revokes every session, and the copy
  // says this phone is signed out: so it is, with the same wipe as Sign out
  // (lib/session.ts requestDeletionAndSignOut).
  const navigate = useNavigate();
  const requestDeletion = useMutation({
    mutationFn: requestDeletionAndSignOut,
    onSuccess: async () => {
      setError(null);
      setConfirmDelete(false);
      await navigate({ to: '/sign-in' });
    },
    onError: fail,
  });

  if (!viewer) {
    return (
      <ScreenBody title={common('shell.profile.link')}>
        <Stack>
          <Skeleton className="h-24" />
          <Skeleton className="h-40" />
        </Stack>
      </ScreenBody>
    );
  }

  const prefs = viewer.preferences;

  return (
    <ScreenBody title={common('shell.profile.link')}>
      <Stack>
        {message ? (
          <Panel tone="good" className="p-4">
            <p className="text-[13px] leading-relaxed">{message}</p>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setMessage(null)}>
              {common('common.dismiss')}
            </Button>
          </Panel>
        ) : null}

        {error ? (
          <Panel tone="bad" className="p-4">
            <p className="text-[13px] leading-relaxed">{error}</p>
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setError(null)}>
              {common('common.dismiss')}
            </Button>
          </Panel>
        ) : null}

        {/* — Identity ————————————————————————————————————————— */}

        <Panel className="flex items-center gap-3 p-4">
          <span className="grid h-12 w-12 flex-none place-items-center border border-line-strong font-display text-[16px]">
            {viewer.initials}
          </span>
          <div className="min-w-0 flex-1">
            <Display size="sm" as="h2" className="break-words">
              {viewer.name}
            </Display>
            <p className="mt-1 break-all text-[12px] text-foam-50">{viewer.email ?? t('profile.noEmail')}</p>
          </div>
          <Chip tone={viewer.accountState === 'active' ? 'good' : 'warn'}>{t('profile.accountState', { state: viewer.accountState })}</Chip>
        </Panel>

        <MoreMenu />

        {/* — Preferences ——————————————————————————————————————— */}

        <div>
          <SectionRule>{t('profile.speaks.title')}</SectionRule>
          <Panel className="flex flex-col gap-4 p-4">
            <LanguageSwitch />

            <div>
              <Label>{t('profile.tone.label')}</Label>
              <div className="mt-2">
                <Segmented
                  value={prefs.register}
                  onChange={(register) => savePreferences.mutate({ register })}
                  options={[
                    { value: 'predator', label: t('profile.tone.predator') },
                    { value: 'plain', label: t('profile.tone.plain') },
                  ]}
                />
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-foam-50">{t('profile.tone.hint')}</p>
            </div>

            <div>
              <Label>{t('profile.units.label')}</Label>
              <div className="mt-2">
                <Segmented
                  value={prefs.unitSystem}
                  onChange={(unitSystem) => savePreferences.mutate({ unitSystem })}
                  options={[
                    { value: 'metric', label: t('profile.units.kg') },
                    { value: 'imperial', label: t('profile.units.lb') },
                  ]}
                />
              </div>
            </div>

            <div>
              <Label>{t('profile.theme.label')}</Label>
              <div className="mt-2">
                <Segmented
                  value={prefs.theme}
                  onChange={(theme) => savePreferences.mutate({ theme })}
                  options={[
                    { value: 'dark', label: t('profile.theme.dark') },
                    { value: 'light', label: t('profile.theme.light') },
                    { value: 'system', label: t('profile.theme.system') },
                  ]}
                />
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <ToggleRow
                label={t('profile.haptics.label')}
                hint={t('profile.haptics.hint')}
                checked={prefs.haptics}
                onChange={(haptics) => savePreferences.mutate({ haptics })}
              />
              <ToggleRow
                label={t('profile.motion.label')}
                hint={t('profile.motion.hint')}
                checked={prefs.reducedMotion}
                onChange={(reducedMotion) => savePreferences.mutate({ reducedMotion })}
              />
            </div>
          </Panel>
        </div>

        <PushSettings />

        {/* — Consent ——————————————————————————————————————————— */}

        <div>
          <SectionRule>{t('profile.data.title')}</SectionRule>
          {consents.isLoading ? (
            <Skeleton className="h-40" />
          ) : !consents.data ? (
            // Saved permissions (kept for offline use) stay on screen when a
            // refresh fails; only with none is the failure shown.
            <ErrorState error={consents.error}
              title={t('profile.data.error.title')}
              body={t('profile.data.error.body')}
              onRetry={() => void consents.refetch()}
              retryLabel={common('common.retry')}
            />
          ) : (
            <Panel className="flex flex-col gap-3 p-4">
              {consents.data.items.map((consent) => (
                <ToggleRow
                  key={consent.purpose}
                  label={consent.description}
                  hint={consent.required ? t('profile.data.required') : undefined}
                  checked={consent.granted}
                  disabled={consent.required || setConsent.isPending}
                  onChange={(granted) => setConsent.mutate({ purpose: consent.purpose, granted })}
                />
              ))}
            </Panel>
          )}
        </div>

        {/* — Devices ——————————————————————————————————————————— */}

        <div>
          <SectionRule>{t('profile.devices.title')}</SectionRule>
          {sessions.isLoading ? (
            <Skeleton className="h-24" />
          ) : sessions.error || !sessions.data ? (
            <ErrorState error={sessions.error}
              title={t('profile.devices.error.title')}
              body={t('profile.devices.error.body')}
              onRetry={() => void sessions.refetch()}
              retryLabel={common('common.retry')}
            />
          ) : (
            <Panel className="flex flex-col gap-2 p-4">
              {sessions.data.items.map((row) => (
                <div key={row.id} className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px]">{row.userAgent || t('profile.devices.unknown')}</p>
                    <p className="mt-0.5 font-utility text-[10px] uppercase tracking-[0.12em] text-foam-35">{row.ip}</p>
                  </div>
                  {row.current ? (
                    <Chip tone="accent">{t('profile.devices.current')}</Chip>
                  ) : (
                    <Button variant="outline" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(row.id)}>
                      {t('profile.devices.signOut')}
                    </Button>
                  )}
                </div>
              ))}
            </Panel>
          )}
        </div>

        <PrivacyLinks />
        <SignOutPanel />

        {/* — Rights ————————————————————————————————————————————— */}

        <div>
          <SectionRule>{t('profile.rights.title')}</SectionRule>
          <Panel className="flex flex-col gap-3 p-4">
            <div>
              <Button variant="outline" disabled={exportData.isPending} onClick={() => exportData.mutate()}>
                {t('profile.rights.export')}
              </Button>
              <p className="mt-2 text-[12px] leading-relaxed text-foam-50">{t('profile.rights.exportHint')}</p>
            </div>

            {confirmDelete ? (
              <Panel tone="bad" className="flex flex-col gap-3 p-4">
                <Display size="sm" as="h3">
                  {t('profile.rights.deleteTitle')}
                </Display>
                <p className="text-[13px] leading-relaxed text-foam-65">{t('profile.rights.deleteBody')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="danger" disabled={requestDeletion.isPending} onClick={() => requestDeletion.mutate()}>
                    {t('profile.rights.deleteConfirm')}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
                    {t('profile.rights.keep')}
                  </Button>
                </div>
              </Panel>
            ) : (
              <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                {t('profile.rights.delete')}
              </Button>
            )}
          </Panel>
        </div>
      </Stack>
    </ScreenBody>
  );
}

/** A labelled switch with a real checkbox behind it, so it is reachable by
 *  keyboard and announced correctly. */
function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        className="h-5 w-5 flex-none accent-[var(--sf-sonar)]"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px]">{label}</span>
        {hint ? <span className="mt-0.5 block text-[12px] leading-relaxed text-foam-50">{hint}</span> : null}
      </span>
    </label>
  );
}
