import { Link } from '@tanstack/react-router';
import { useActiveBranch } from '../lib/store';
import { useRouteLicensed } from '../lib/modules';
import { ScreenBody, Stack } from '../ui/shell';
import { Display, Eyebrow, Panel, SectionRule } from '../ui/primitives';
import { screenCatalogue } from '../lib/i18n-screen';
import { helpEn } from '../i18n/en-help';
import { helpHi } from '../i18n/hi-help';

const useHelpT = screenCatalogue(helpEn, { hi: helpHi });

/**
 * Help. Plain register: support is one of the surfaces where the predator
 * voice is never used (docs/DESIGN.md "Voice").
 */
export default function HelpScreen() {
  const branch = useActiveBranch();
  const phone = branch?.phone ?? null;
  const licensed = useRouteLicensed();
  const t = useHelpT();

  return (
    <ScreenBody>
      <Stack>
        <div>
          <Eyebrow>{t('help.eyebrow')}</Eyebrow>
          <Display size="md" className="mt-1.5">
            {t('help.title')}
          </Display>
        </div>

        <div>
          <SectionRule>{t('help.talk.title')}</SectionRule>
          <Panel className="flex flex-col gap-3 p-4">
            <p className="text-[13px] leading-relaxed text-foam-65">
              {t('help.talk.body')}
            </p>
            {licensed('/messages') ? (
              <Link to="/messages" className="sf-btn">
                {t('help.talk.message')}
              </Link>
            ) : null}
            {phone ? (
              <a href={`tel:${phone.replace(/[^\d+]/g, '')}`} className="sf-btn">
                {t('help.talk.call', { name: branch?.name ?? t('help.talk.reception'), phone })}
              </a>
            ) : null}
            {branch ? (
              <p className="text-[12px] leading-relaxed text-foam-50">
                {t('help.talk.hours', {
                  name: branch.name,
                  opens: branch.opensAt,
                  closes: branch.closesAt,
                  address: branch.addressLine,
                  city: branch.city,
                })}
              </p>
            ) : null}
          </Panel>
        </div>

        <div>
          <SectionRule>{t('help.app.title')}</SectionRule>
          <Panel className="flex flex-col divide-y divide-line">
            {(['signal', 'entry', 'notifications', 'shared', 'data'] as const).map((item) => (
              <HelpItem key={item} title={t(`help.app.${item}.title`)}>
                {t(`help.app.${item}.body`)}
              </HelpItem>
            ))}
          </Panel>
        </div>
      </Stack>
    </ScreenBody>
  );
}

function HelpItem({ title, children }: { title: string; children: string }) {
  return (
    <div className="p-4">
      <h2 className="font-body text-[14px] font-semibold normal-case tracking-normal">{title}</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-foam-65">{children}</p>
    </div>
  );
}
