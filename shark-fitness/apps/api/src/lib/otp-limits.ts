import { runtimeConfig } from './config.js';
import { rateLimited } from './errors.js';
import { DAY, HOUR } from './time.js';

/**
 * Send limits for sign-in codes, on top of the per-route IP limit. Each code
 * costs money and can be abused to spam a phone, so they are keyed on the
 * phone or email an identifier names (normalised), not on how it was typed.
 * startOtp takes them for every request, member or not, so they never tell
 * the two apart.
 *
 * In-memory: correct for the single API instance we run today. A second
 * instance needs these counters in a shared store.
 */

/** SHARK_OTP_RESEND_COOLDOWN_SEC, SHARK_OTP_MAX_PER_DESTINATION_PER_DAY and
 * SHARK_OTP_MAX_PER_IP_PER_HOUR, validated at boot by lib/config.ts. */
export const OTP_LIMITS = runtimeConfig.otp.limits;

type Window = { count: number; resetAt: number };
const windows = new Map<string, Window>();

/**
 * The keys include identifiers nobody owns, which the caller chooses, so the
 * map is bounded: expired windows are swept every OTP_LIMIT_SWEEP_EVERY takes,
 * and once OTP_LIMIT_MAX_KEYS live windows are held the oldest is forgotten
 * rather than growing without end. Forgetting is the same for a member and a
 * stranger, and needs a flood from far more addresses than takeIpSend allows
 * one of them in a day.
 */
export const OTP_LIMIT_MAX_KEYS = 100_000;
const OTP_LIMIT_SWEEP_EVERY = 1_024;
let takesSinceSweep = 0;

function sweepExpired(at: number): void {
  for (const [key, window] of windows) {
    if (window.resetAt <= at) windows.delete(key);
  }
}

function take(key: string, max: number, windowMs: number, at: number): void {
  takesSinceSweep += 1;
  if (takesSinceSweep >= OTP_LIMIT_SWEEP_EVERY) {
    sweepExpired(at);
    takesSinceSweep = 0;
  }
  const current = windows.get(key);
  if (!current || current.resetAt <= at) {
    if (!current && windows.size >= OTP_LIMIT_MAX_KEYS) {
      const oldest = windows.keys().next();
      if (!oldest.done) windows.delete(oldest.value);
    }
    windows.set(key, { count: 1, resetAt: at + windowMs });
    return;
  }
  if (current.count >= max) throw rateLimited(Math.ceil((current.resetAt - at) / 1000));
  current.count += 1;
}

/** Checks the caller's IP. Runs for every request, known member or not. */
export function takeIpSend(ip: string, at = Date.now()): void {
  take(`ip:${ip}`, OTP_LIMITS.perIpPerHour, HOUR, at);
}

/** Checks the resend cooldown and daily cap for one phone or email. */
export function takeDestinationSend(destination: string, at = Date.now()): void {
  take(`cool:${destination}`, 1, OTP_LIMITS.resendCooldownMs, at);
  take(`day:${destination}`, OTP_LIMITS.perDestinationPerDay, DAY, at);
}

export function resetOtpLimits(): void {
  windows.clear();
  takesSinceSweep = 0;
}
