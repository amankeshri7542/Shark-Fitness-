import { useId, useMemo, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCalendarDate, formatDate } from '../../lib/format';
import { ApiError, API_ORIGIN, OfflineError, api } from '../../lib/api';
import { PhotoPreparationError, prepareUpload } from '../../lib/photo';
import { useOnline } from '../../lib/realtime';
import { useMemberTimeZone } from '../../lib/store';
import { Sheet } from '../../ui/Sheet';
import { useProgressT } from './copy';
import { useT } from '../../lib/i18n';
import { Button, Chip, Display, EmptyState, ErrorState, Label, Panel, SectionRule, Segmented, Skeleton } from '../../ui/primitives';

type ProgressT = ReturnType<typeof useProgressT>;

/**
 * Progress photos (P05; PF-PROG-004/006; UX-M08).
 *
 * Privacy copy is plain and complete: what is stored, who can see it, what
 * withdrawing consent does and when photos are deleted. Nothing is uploaded
 * without consent, and every photo is re-encoded on the phone first (which
 * drops location and camera data) before the server checks it again.
 */

export interface PhotoView {
  id: string;
  takenOn: string;
  pose: string;
  visibility: 'private' | 'coach';
  createdAt: string;
  width: number | null;
  height: number | null;
  url: string | null;
  urlExpiresAt: string | null;
  deleteAfter: string | null;
}

export interface PhotosPayload {
  consent: { granted: boolean; version: string | null; current: boolean; currentVersion: string; text: string };
  retentionDays: number;
  items: PhotoView[];
}

const POSES = ['front', 'side', 'back'] as const;

function dateLabel(iso: string): string {
  return formatCalendarDate(iso);
}

const src = (photo: PhotoView): string | undefined => (photo.url ? `${API_ORIGIN}${photo.url}` : undefined);

const failure = (t: ProgressT, error: unknown, fallback: string): string =>
  error instanceof OfflineError ? t('photos.offlineFailed') : error instanceof ApiError ? error.message : fallback;

const PREPARATION = {
  choose: 'photos.upload.choose',
  type: 'photos.upload.type',
  open: 'photos.upload.open',
  browser: 'photos.upload.browser',
  prepare: 'photos.upload.prepare',
} as const;

export function PhotosSection() {
  const t = useProgressT();
  const common = useT();
  const online = useOnline();
  // deleteAfter is an instant, not a calendar date: its day is the one in the
  // member's branch zone (02:00 on 11 Jan in India is 10 Jan in UTC).
  const timeZone = useMemberTimeZone();
  const client = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [deleting, setDeleting] = useState<PhotoView | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const photos = useQuery({
    queryKey: ['progress-photos'],
    queryFn: () => api<PhotosPayload>('/member/progress/photos'),
    // Signed links live five minutes; refresh before they lapse.
    refetchInterval: 4 * 60_000,
  });
  const refresh = () => void client.invalidateQueries({ queryKey: ['progress-photos'] });

  const consent = useMutation({
    mutationFn: (granted: boolean) => api<{ photos?: { scheduled: number } }>('/me/consents', { method: 'PUT', body: { purpose: 'progress_photos', granted } }),
    onSuccess: (_result, granted) => {
      setWithdrawing(false);
      setNotice(granted ? null : t('photos.withdrawn'));
      refresh();
    },
    onError: (error) => setNotice(failure(t, error, t('photos.failed'))),
  });

  const visibility = useMutation({
    mutationFn: (input: { id: string; visibility: 'private' | 'coach' }) =>
      api(`/member/progress/photos/${input.id}`, { method: 'PATCH', body: { visibility: input.visibility } }),
    onSuccess: (_r, input) => {
      setNotice(input.visibility === 'coach' ? t('photos.shared') : t('photos.privateAgain'));
      refresh();
    },
    onError: (error) => setNotice(failure(t, error, t('photos.failed'))),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/member/progress/photos/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setDeleting(null);
      setNotice(t('photos.deleted'));
      refresh();
    },
    onError: (error) => setNotice(failure(t, error, t('photos.notDeleted'))),
  });

  const data = photos.data;
  const scheduled = data?.items.find((photo) => photo.deleteAfter)?.deleteAfter ?? null;

  return (
    <div>
      <SectionRule>{t('photos.title')}</SectionRule>

      {photos.isLoading ? (
        <div className="grid grid-cols-3 gap-1.5" aria-label={t('photos.loading')}>
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="aspect-[3/4] w-full" />
          ))}
        </div>
      ) : photos.error || !data ? (
        !online ? (
          <Panel className="p-3.5">
            <p className="text-[13px] leading-relaxed text-foam-80">{t('photos.offline')}</p>
          </Panel>
        ) : (
          <ErrorState title={t('photos.error.title')} body={t('photos.error.body')} retryLabel={common('common.retry')} onRetry={() => void photos.refetch()} />
        )
      ) : !data.consent.current && data.items.length === 0 ? (
        <ConsentCard consent={data.consent} retentionDays={data.retentionDays} busy={consent.isPending} online={online} onAgree={() => consent.mutate(true)} />
      ) : (
        <div className="flex flex-col gap-3">
          {/* Without current consent nothing new can be added or shared, but
              the photos already here stay visible to their owner, who can
              still delete them before the scheduled deletion. */}
          {!data.consent.current ? (
            <ConsentCard consent={data.consent} retentionDays={data.retentionDays} busy={consent.isPending} online={online} onAgree={() => consent.mutate(true)} />
          ) : null}
          {scheduled ? (
            <Panel tone="warn" className="p-3" role="status">
              <p className="text-[13px] leading-relaxed">{t('photos.scheduled', { date: formatDate(scheduled, timeZone) })}</p>
            </Panel>
          ) : null}
          {notice ? (
            <Panel className="p-3" role="status">
              <p className="text-[13px] leading-relaxed">{notice}</p>
            </Panel>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {data.consent.current ? (
              <Button variant="cta" size="md" disabled={!online} onClick={() => setUploading(true)}>
                {t('photos.add')}
              </Button>
            ) : null}
            {data.items.length >= 2 ? (
              <Button variant="outline" size="md" onClick={() => setComparing(true)}>
                {t('photos.compare')}
              </Button>
            ) : null}
          </div>
          {!online ? <p className="text-[12px] text-foam-65">{t('photos.offlineAdd')}</p> : null}

          {data.items.length === 0 ? (
            <EmptyState title={t('photos.empty.title')} body={t('photos.empty.body')} />
          ) : (
            <ul className="grid grid-cols-2 gap-2" aria-label={t('photos.list')}>
              {data.items.map((photo) => (
                <li key={photo.id} className="flex flex-col border border-line">
                  <img src={src(photo)} alt={t('photos.alt', { pose: t('photos.poseInline', { pose: photo.pose }), date: dateLabel(photo.takenOn) })} className="aspect-[3/4] w-full bg-abyss object-cover" loading="lazy" />
                  <div className="flex flex-col gap-1.5 p-2">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[12px]">{dateLabel(photo.takenOn)}</span>
                      <Chip tone={photo.visibility === 'coach' ? 'accent' : 'neutral'} glyph={false}>
                        {photo.visibility === 'coach' ? t('photos.coach') : t('photos.private')}
                      </Chip>
                    </div>
                    <div className="flex gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!online || visibility.isPending || Boolean(photo.deleteAfter) || !data.consent.current}
                        onClick={() => visibility.mutate({ id: photo.id, visibility: photo.visibility === 'coach' ? 'private' : 'coach' })}
                        aria-label={t(photo.visibility === 'coach' ? 'photos.makePrivateLabel' : 'photos.shareLabel', { date: dateLabel(photo.takenOn) })}
                      >
                        {photo.visibility === 'coach' ? t('photos.makePrivate') : t('photos.share')}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={!online} onClick={() => setDeleting(photo)} aria-label={t('photos.deleteLabel', { date: dateLabel(photo.takenOn) })}>
                        {t('photos.delete')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {data.consent.granted ? (
            <p className="text-[12px] leading-relaxed text-foam-65">
              {t('photos.privacy')}{' '}
              <button type="button" className="underline" onClick={() => setWithdrawing(true)} disabled={!online}>
                {t('photos.withdraw')}
              </button>
            </p>
          ) : null}
        </div>
      )}

      {uploading ? (
        <UploadSheet
          onClose={() => setUploading(false)}
          onDone={(message) => {
            setUploading(false);
            setNotice(message);
            refresh();
          }}
        />
      ) : null}
      {comparing && data ? <CompareSheet photos={data.items} onClose={() => setComparing(false)} /> : null}
      {deleting ? (
        <Sheet label={t('photos.deleteSheet')} onClose={() => (remove.isPending ? undefined : setDeleting(null))}>
          <Display size="sm" as="h2">
            {t('photos.deleteTitle')}
          </Display>
          <p className="mt-2.5 text-[14px] leading-relaxed text-foam-80">
            {t('photos.deleteBody', { date: dateLabel(deleting.takenOn) })}
          </p>
          <div className="mt-3.5 flex gap-2.5">
            <Button variant="cta" size="lg" className="flex-1" disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>
              {remove.isPending ? t('photos.deleting') : t('photos.deletePhoto')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setDeleting(null)}>
              {t('photos.keep')}
            </Button>
          </div>
        </Sheet>
      ) : null}
      {withdrawing && data ? (
        <Sheet label={t('photos.withdrawSheet')} onClose={() => (consent.isPending ? undefined : setWithdrawing(false))}>
          <Display size="sm" as="h2">
            {t('photos.withdrawTitle')}
          </Display>
          <p className="mt-2.5 text-[14px] leading-relaxed text-foam-80">
            {t('photos.withdrawBody', { count: data.items.length, days: data.retentionDays })}
          </p>
          <div className="mt-3.5 flex gap-2.5">
            <Button variant="cta" size="lg" className="flex-1" disabled={consent.isPending} onClick={() => consent.mutate(false)}>
              {consent.isPending ? t('photos.withdrawing') : t('photos.withdrawConsent')}
            </Button>
            <Button variant="outline" size="lg" onClick={() => setWithdrawing(false)}>
              {t('photos.cancel')}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

function ConsentCard({ consent, retentionDays, busy, online, onAgree }: {
  consent: PhotosPayload['consent'];
  retentionDays: number;
  busy: boolean;
  online: boolean;
  onAgree: () => void;
}) {
  const t = useProgressT();
  return (
    <Panel className="p-3.5">
      <Label>{consent.granted ? t('photos.consent.changed') : t('photos.consent.before')}</Label>
      <p className="mt-2 text-[13px] leading-relaxed text-foam-80">{consent.text}</p>
      <p className="mt-2 text-[12px] leading-relaxed text-foam-65">
        {t('photos.consent.retention', { days: retentionDays, version: consent.currentVersion })}
      </p>
      <Button variant="cta" size="md" className="mt-3" disabled={busy || !online} onClick={onAgree}>
        {busy ? t('photos.consent.saving') : t('photos.consent.agree')}
      </Button>
      {!online ? <p className="mt-2 text-[12px] text-foam-65">{t('photos.consent.connect')}</p> : null}
    </Panel>
  );
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function UploadSheet({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const t = useProgressT();
  const inputId = useId();
  const dateId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [takenOn, setTakenOn] = useState(today());
  const [pose, setPose] = useState<'front' | 'side' | 'back'>('front');
  const [share, setShare] = useState<'private' | 'coach'>('private');
  const [error, setError] = useState<string | null>(null);

  const upload = useMutation({
    mutationFn: async () => {
      if (!file) throw new PhotoPreparationError('Choose a photo first.', 'choose');
      const prepared = await prepareUpload(file);
      const form = new FormData();
      form.set('file', prepared, 'progress.jpg');
      form.set('purpose', 'progress_photo');
      form.set('takenOn', takenOn);
      form.set('pose', pose);
      form.set('visibility', share);
      return api<{ photo: PhotoView }>('/member/media/uploads', { method: 'POST', form });
    },
    onMutate: () => setError(null),
    onSuccess: () => onDone(share === 'coach' ? t('photos.upload.savedShared') : t('photos.upload.saved')),
    onError: (err) => setError(err instanceof PhotoPreparationError ? t(PREPARATION[err.reason]) : failure(t, err, t('photos.upload.failed'))),
  });

  return (
    <Sheet label={t('photos.upload.sheet')} onClose={() => (upload.isPending ? undefined : onClose())}>
      <Display size="sm" as="h2">
        {t('photos.upload.sheet')}
      </Display>
      <div className="mt-3 flex flex-col gap-3">
        <div>
          <label htmlFor={inputId} className="block font-utility text-[11px] font-semibold uppercase tracking-[0.12em] text-foam-65">
            {t('photos.upload.photo')}
          </label>
          <input
            id={inputId}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="mt-1.5 block w-full text-[13px]"
            onChange={(event: ChangeEvent<HTMLInputElement>) => setFile(event.target.files?.[0] ?? null)}
          />
          <p className="mt-1 text-[12px] text-foam-65">{t('photos.upload.stripped')}</p>
        </div>
        <div>
          <label htmlFor={dateId} className="block font-utility text-[11px] font-semibold uppercase tracking-[0.12em] text-foam-65">
            {t('photos.upload.takenOn')}
          </label>
          <input id={dateId} type="date" value={takenOn} max={today()} onChange={(event) => setTakenOn(event.target.value)} className="mt-1.5 min-h-11 w-full border border-line bg-transparent px-3 text-[14px]" />
        </div>
        <div>
          <Label>{t('photos.upload.pose')}</Label>
          <Segmented className="mt-1.5" options={POSES.map((value) => ({ value, label: t('photos.pose', { pose: value }) }))} value={pose} onChange={setPose} />
        </div>
        <div>
          <Label>{t('photos.upload.who')}</Label>
          <Segmented
            className="mt-1.5"
            options={[
              { value: 'private' as const, label: t('photos.upload.onlyMe') },
              { value: 'coach' as const, label: t('photos.upload.withCoach') },
            ]}
            value={share}
            onChange={setShare}
          />
        </div>
        {error ? (
          <p role="alert" className="text-[13px] text-chum">
            {error}
          </p>
        ) : null}
      </div>
      <div className="mt-3.5 flex gap-2.5">
        <Button variant="cta" size="lg" className="flex-1" disabled={!file || upload.isPending} onClick={() => upload.mutate()}>
          {upload.isPending ? t('photos.upload.saving') : t('photos.upload.save')}
        </Button>
        <Button variant="outline" size="lg" disabled={upload.isPending} onClick={onClose}>
          {t('photos.cancel')}
        </Button>
      </div>
    </Sheet>
  );
}

export function CompareSheet({ photos, onClose }: { photos: PhotoView[]; onClose: () => void }) {
  const t = useProgressT();
  const ordered = useMemo(() => [...photos].sort((a, b) => a.takenOn.localeCompare(b.takenOn)), [photos]);
  const [beforeId, setBeforeId] = useState(ordered[0]?.id ?? '');
  const [afterId, setAfterId] = useState(ordered[ordered.length - 1]?.id ?? '');
  const [position, setPosition] = useState(50);
  const before = ordered.find((p) => p.id === beforeId) ?? null;
  const after = ordered.find((p) => p.id === afterId) ?? null;
  const beforeSelect = useId();
  const afterSelect = useId();
  const slider = useId();

  const option = (photo: PhotoView) => (
    <option key={photo.id} value={photo.id}>
      {t('photos.compare.option', { date: dateLabel(photo.takenOn), pose: t('photos.poseInline', { pose: photo.pose }) })}
    </option>
  );

  return (
    <Sheet label={t('photos.compare.sheet')} onClose={onClose}>
      <Display size="sm" as="h2">
        {t('photos.compare.title')}
      </Display>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label htmlFor={beforeSelect} className="text-[12px] text-foam-65">
          {t('photos.compare.before')}
          <select id={beforeSelect} value={beforeId} onChange={(event) => setBeforeId(event.target.value)} className="mt-1 min-h-11 w-full border border-line bg-overlay px-2 text-[13px] text-foam">
            {ordered.map(option)}
          </select>
        </label>
        <label htmlFor={afterSelect} className="text-[12px] text-foam-65">
          {t('photos.compare.after')}
          <select id={afterSelect} value={afterId} onChange={(event) => setAfterId(event.target.value)} className="mt-1 min-h-11 w-full border border-line bg-overlay px-2 text-[13px] text-foam">
            {ordered.map(option)}
          </select>
        </label>
      </div>
      {before && after ? (
        <figure className="mt-3">
          <div className="relative aspect-[3/4] w-full overflow-hidden border border-line bg-abyss">
            <img src={src(after)} alt={t('photos.compare.afterAlt', { date: dateLabel(after.takenOn) })} className="absolute inset-0 h-full w-full object-cover" />
            <img
              src={src(before)}
              alt={t('photos.compare.beforeAlt', { date: dateLabel(before.takenOn) })}
              className="absolute inset-0 h-full w-full object-cover"
              style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
            />
            <span aria-hidden="true" className="absolute inset-y-0 w-px bg-foam" style={{ left: `${position}%` }} />
          </div>
          <figcaption className="mt-2 flex justify-between text-[12px]">
            <span>{t('photos.compare.beforeCaption', { date: dateLabel(before.takenOn) })}</span>
            <span>{t('photos.compare.afterCaption', { date: dateLabel(after.takenOn) })}</span>
          </figcaption>
          <label htmlFor={slider} className="sr-only">
            {t('photos.compare.slider')}
          </label>
          <input
            id={slider}
            type="range"
            min={0}
            max={100}
            value={position}
            onChange={(event) => setPosition(Number(event.target.value))}
            aria-valuetext={t('photos.compare.value', { before: position, after: 100 - position })}
            className="mt-2 w-full accent-sonar"
          />
        </figure>
      ) : null}
      <Button variant="outline" size="lg" className="mt-3 w-full" onClick={onClose}>
        {t('photos.compare.done')}
      </Button>
    </Sheet>
  );
}
