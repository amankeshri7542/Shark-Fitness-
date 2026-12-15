import type { Translator } from '@shark/i18n';
import { screenCatalogue } from '../../lib/i18n-screen';
import { bookEn, type BookKey } from '../../i18n/en-book';
import { bookHi } from '../../i18n/hi-book';

/** Book's words, shared by the timetable, the spot picker and the calendar link (S08). */
export const useBookT = screenCatalogue(bookEn, { hi: bookHi });
export type BookT = Translator<BookKey>;
export type { BookKey };
