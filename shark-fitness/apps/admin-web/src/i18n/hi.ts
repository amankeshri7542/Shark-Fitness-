import type { MessageKey } from './en';

/**
 * Hindi for the staff console: a scaffold with nothing in it yet.
 *
 * The plan is Hindi for member surfaces first and staff later (DECISIONS §8),
 * so the console only proves that the pipeline is in place: every string that
 * goes through `t()` falls back to English until a phase translates it here.
 */
export const hi: Partial<Record<MessageKey, string>> = {};
