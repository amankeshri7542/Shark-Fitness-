import { en } from '../../i18n/en';
import type { MessageKey, T } from '../../lib/i18n';

/* Shared words for the S06 CRM screens: stage and outcome names, and how a
   due time reads. Message keys are lower camel, stages and outcomes are not. */

const camel = (value: string): string => value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

export function stageName(t: T, stage: string): string {
  const key = `crm.stage.${camel(stage)}`;
  return Object.hasOwn(en, key) ? t(key as MessageKey) : stage.replace(/_/g, ' ');
}

export function outcomeName(t: T, outcome: string): string {
  const key = `crm.renewals.outcome.${camel(outcome)}`;
  return Object.hasOwn(en, key) ? t(key as MessageKey) : outcome.replace(/_/g, ' ');
}

/** A span of time, coarse enough to read at a glance: minutes, then hours, then days. */
export function spanText(t: T, ms: number): string {
  const minutes = Math.max(0, Math.floor(Math.abs(ms) / 60_000));
  if (minutes < 60) return t('crm.duration.minutes', { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('crm.duration.hours', { hours, minutes: minutes % 60 });
  return t('crm.duration.days', { days: Math.floor(hours / 24), hours: hours % 24 });
}

export function referralStateName(t: T, state: string): string {
  const key = `crm.referrals.state.${camel(state)}`;
  return Object.hasOwn(en, key) ? t(key as MessageKey) : state.replace(/_/g, ' ');
}
