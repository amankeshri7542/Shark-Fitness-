import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { ALL_LOCALES } from '@shark/i18n';
import { loadCatalogue } from '../lib/i18n';

// How long `findBy*` and `waitFor` keep looking before they give up. The
// library's 1 s default is a wait ceiling, not an assertion: on a loaded
// build machine (load average 100 during the S01 gate) a lazy screen chunk
// plus its first query can take longer, and a test failed on the wait, not on
// what it checks. Tests that pass a `timeout` of their own keep it.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
});

// The app loads every catalogue but English on demand (K-61). Tests switch
// language synchronously (`useLocale.setState`), so every catalogue is in
// memory before any test runs; src/lib/__tests__/i18n.test.tsx covers the
// on-demand path itself.
await Promise.all(ALL_LOCALES.map((locale) => loadCatalogue(locale)));
