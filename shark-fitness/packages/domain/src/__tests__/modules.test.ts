import { describe, expect, it } from 'vitest';
import {
  ADMIN_MOUNT_MODULES,
  ADMIN_NAV,
  CORE_ADMIN_MOUNTS,
  MODULES,
  MODULE_KEYS,
  NAV_MODULES,
  checkLimit,
  licenceState,
  licensedModules,
  missingDependencies,
  moduleForAdminPath,
  moduleForMemberPath,
  moduleForMemberRoute,
  type LicenceRecord,
} from '../index.js';

const NOW = Date.UTC(2026, 11, 14, 6, 30);
const DAY = 86_400_000;
const live = (module: LicenceRecord['module']): LicenceRecord => ({ module, status: 'active', trialEndsAt: null, expiresAt: null });

describe('licenceState', () => {
  it('reads a missing licence as none', () => {
    expect(licenceState(undefined, NOW)).toBe('none');
  });

  it('keeps an open-ended paid licence active', () => {
    expect(licenceState(live('billing'), NOW)).toBe('active');
  });

  it('expires a paid licence at its expiry instant, not a millisecond later', () => {
    const record: LicenceRecord = { module: 'billing', status: 'active', trialEndsAt: null, expiresAt: NOW };
    expect(licenceState(record, NOW - 1)).toBe('active');
    expect(licenceState(record, NOW)).toBe('expired');
  });

  it('ends a trial at its end instant', () => {
    const record: LicenceRecord = { module: 'crm', status: 'trial', trialEndsAt: NOW + DAY, expiresAt: null };
    expect(licenceState(record, NOW)).toBe('trial');
    expect(licenceState(record, NOW + DAY)).toBe('expired');
  });

  it('refuses a trial that has no end instead of granting it forever', () => {
    expect(licenceState({ module: 'crm', status: 'trial', trialEndsAt: null, expiresAt: null }, NOW)).toBe('expired');
  });

  it('keeps a suspended licence suspended whatever its dates say', () => {
    expect(licenceState({ module: 'crm', status: 'suspended', trialEndsAt: NOW + DAY, expiresAt: null }, NOW)).toBe('suspended');
  });
});

describe('licensedModules', () => {
  it('always includes core, even with no licences', () => {
    expect(licensedModules([], NOW)).toEqual(['core']);
  });

  it('drops a module whose dependency is not licensed', () => {
    expect(licensedModules([live('store')], NOW)).toEqual(['core']);
    expect(licensedModules([live('store'), live('billing')], NOW)).toEqual(['core', 'billing', 'store']);
  });

  it('follows a chain of dependencies: an expired crm also takes the website', () => {
    const expiredCrm: LicenceRecord = { module: 'crm', status: 'active', trialEndsAt: null, expiresAt: NOW - 1 };
    expect(licensedModules([expiredCrm, live('website')], NOW)).toEqual(['core']);
  });

  it('counts a live trial and returns modules in catalogue order', () => {
    const trial: LicenceRecord = { module: 'classes', status: 'trial', trialEndsAt: NOW + DAY, expiresAt: null };
    expect(licensedModules([live('pt'), trial, live('messaging')], NOW)).toEqual(['core', 'classes', 'pt', 'messaging']);
  });

  it('grants everything when every module is licensed', () => {
    expect(licensedModules(MODULE_KEYS.map(live), NOW)).toEqual([...MODULE_KEYS]);
  });
});

describe('missingDependencies', () => {
  it('lists what a chosen module still needs, transitively', () => {
    expect(missingDependencies(['website'])).toEqual(['crm']);
    expect(missingDependencies(['pt', 'store'])).toEqual(['billing', 'classes']);
    expect(missingDependencies(['pt', 'classes'])).toEqual([]);
  });
});

describe('the catalogue', () => {
  it('has no dependency cycles and only known dependencies', () => {
    for (const key of MODULE_KEYS) {
      const seen = new Set<string>();
      const walk = (k: (typeof MODULE_KEYS)[number]) => {
        expect(seen.has(k), `cycle through ${k}`).toBe(false);
        seen.add(k);
        for (const dep of MODULES[k].dependsOn) {
          expect(MODULE_KEYS).toContain(dep);
          walk(dep);
        }
        seen.delete(k);
      };
      walk(key);
    }
  });

  it('never maps a staff mount to two places at once', () => {
    for (const mount of CORE_ADMIN_MOUNTS) expect(ADMIN_MOUNT_MODULES[mount]).toBeUndefined();
  });

  it('maps only rail keys that exist', () => {
    const keys = ADMIN_NAV.map((item) => item.key);
    for (const key of Object.keys(NAV_MODULES)) expect(keys).toContain(key);
  });
});

describe('path lookups', () => {
  it('picks the longest staff prefix: commission is pt, the rest of staff is core', () => {
    expect(moduleForAdminPath('/staff/commission/rules')).toBe('pt');
    expect(moduleForAdminPath('/staff/stf_1')).toBe('core');
    expect(moduleForAdminPath('/billing')).toBe('billing');
    expect(moduleForAdminPath('/billingsomething')).toBe('core');
  });

  it('maps member API and member app paths', () => {
    expect(moduleForMemberPath('/schedule/sessions')).toBe('classes');
    expect(moduleForMemberPath('/home')).toBe('core');
    expect(moduleForMemberRoute('/messages/conv_1')).toBe('messaging');
    expect(moduleForMemberRoute('/profile')).toBe('member_app');
    expect(moduleForMemberRoute('/pt')).toBe('pt');
    expect(NAV_MODULES.pt).toBe('pt');
  });
});

describe('checkLimit', () => {
  it('treats an absent or zero limit as no limit', () => {
    expect(checkLimit(500, undefined)).toEqual({ allowed: true, used: 500, limit: null });
    expect(checkLimit(500, 0)).toEqual({ allowed: true, used: 500, limit: null });
  });

  it('allows up to the limit and refuses one past it', () => {
    expect(checkLimit(2, 3).allowed).toBe(true);
    expect(checkLimit(3, 3).allowed).toBe(false);
    expect(checkLimit(1, 3, 3).allowed).toBe(false);
  });
});
