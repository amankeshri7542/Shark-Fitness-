import { screenCatalogue } from '../../lib/i18n-screen';
import { workoutEn } from '../../i18n/en-workout';
import { workoutHi } from '../../i18n/hi-workout';

/** The logger's words, shared with the summary and the freestyle picker (S08). */
export const useWorkoutT = screenCatalogue(workoutEn, { hi: workoutHi });
export type WorkoutT = ReturnType<typeof useWorkoutT>;
