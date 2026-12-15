/**
 * The Zod-free part of the contracts that the apps need on their first paint:
 * realtime channel names, the browser error reporter and the privacy correction fields. Importing a value
 * from the `@shark/contracts` index pulls in every schema it re-exports (a Zod
 * schema is a call, so the bundler cannot drop it), which put Zod and about
 * 80 KiB of schemas into the member app's entry chunk. Types still come from
 * `@shark/contracts` with `import type` (S12, K-73).
 */
export { channels } from './client/channels.js';
export * from './client/error-reporter.js';
export * from './client/privacy-fields.js';
