import { screenCatalogue } from '../lib/i18n-screen';
import { trainEn } from '../i18n/en-train';
import { trainHi } from '../i18n/hi-train';

/** The words of Train, an exercise, habits, the weekly check-in and the library (S08). */
export const useTrainT = screenCatalogue(trainEn, { hi: trainHi });
