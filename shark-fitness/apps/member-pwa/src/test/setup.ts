import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// How long `findBy*` and `waitFor` keep looking before they give up. The
// library's 1 s default is a wait ceiling, not an assertion: on a loaded
// build machine (load average 100 during the S01 gate) a lazy screen chunk
// plus its first query can take longer, and a test failed on the wait, not on
// what it checks. Tests that pass a `timeout` of their own keep it.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
});
