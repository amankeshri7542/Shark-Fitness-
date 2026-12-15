import assert from 'node:assert/strict';
import { test } from 'node:test';
import { overBudget } from './bundle-budgets.mjs';

test('names each measurement over its budget, and only those', () => {
  const measured = { initialKiB: 200, allScriptsKiB: 300, largestLazyKiB: 20, largestLazyFile: 'assets/x.js' };
  assert.deepEqual(overBudget(measured, { initialKiB: 182, allScriptsKiB: 342, largestLazyKiB: 15 }), ['initialKiB 200 KiB > 182 KiB', 'largestLazyKiB 20 KiB > 15 KiB']);
  assert.deepEqual(overBudget(measured, { initialKiB: 200, allScriptsKiB: 300, largestLazyKiB: 20 }), []);
});
