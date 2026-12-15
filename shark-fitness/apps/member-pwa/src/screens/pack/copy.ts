import { screenCatalogue } from '../../lib/i18n-screen';
import { packEn } from '../../i18n/en-pack';
import { packHi } from '../../i18n/hi-pack';

/** The pack's words, shared by the pack, its feed and a challenge (S08). */
export const usePackT = screenCatalogue(packEn, { hi: packHi });
