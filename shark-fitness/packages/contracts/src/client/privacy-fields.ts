/** The profile fields a member can ask the gym to correct (privacy centre). */
export const CORRECTION_FIELDS = ['name', 'email', 'phone', 'dob', 'gender', 'address', 'emergency_contact', 'other'] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];
