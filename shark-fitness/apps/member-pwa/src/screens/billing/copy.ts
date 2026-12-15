import { screenCatalogue } from '../../lib/i18n-screen';
import { billingEn } from '../../i18n/en-billing';
import { billingHi } from '../../i18n/hi-billing';

/** Billing's words, shared by the screen, the plan sheet, payment progress and credits (S08). */
export const useBillingT = screenCatalogue(billingEn, { hi: billingHi });
