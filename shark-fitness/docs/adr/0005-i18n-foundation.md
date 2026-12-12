# ADR 0005: i18n foundation (`@shark/i18n`, ICU-subset catalogues, Hindi as a scaffold)

Date: 8 Dec 2026 (IST). Status: accepted. Phase: S01.

## Context

PRD-v3 §5 and DECISIONS §8 ask for English and Hindi on every member surface (staff later), with numbers and dates
through `Intl` (`en-IN` / `hi-IN`). Before S01 the product was English-only by an explicit earlier decision: every
string was written in JSX, and the only keyed copy was the member app's tone-of-voice table (`predator` / `plain`).
Phase S08 translates the member app; phases S02–S07 add screens before that. S01 therefore has to put the mechanism in
place so that those phases add strings the right way, without changing what any member sees today.

## Decision

1. **One small package, `packages/i18n` (`@shark/i18n`)**: pure TypeScript, no React, no dependencies.
   - `locales.ts`: the languages (`en` → Intl `en-IN`, `hi` → `hi-IN`), each with a `status`. `ready` languages are
     offered and auto-selected; a `scaffold` language is selected only by an explicit request.
   - `message.ts`: messages are a strict subset of ICU MessageFormat: `{name}`, `{n, number}`,
     `{n, plural, =0 {…} one {…} other {…}}` with `#`, `{x, select, a {…} other {…}}`, ICU apostrophe quoting. Plural
     categories come from `Intl.PluralRules`. Values are inserted as text and are never parsed.
   - `translator.ts`: `createTranslator({ locale, source, messages })` → `t(key, params)`. Lookup is active language →
     English → the key. An English fallback is rendered with English plural rules. Nothing throws in production: a
     wrong key or a missing value renders a visible placeholder and is reported once. In tests (`strict`) it throws.
   - `catalogue.ts`: `checkSourceCatalogue` and `checkCatalogue`: key convention (`area.thing`), no empty text, every
     message parses, a translation reads the same arguments the same way as its source, no stale keys, coverage.
2. **A catalogue per app**: `src/i18n/en.ts` is the source of truth (its keys are the `MessageKey` type, so an unknown
   key is a compile error) and `src/i18n/hi.ts` is a `Partial` of it. `src/lib/i18n.ts` gives `useT()` for components
   and `t` for code outside React.
3. **Where the language comes from (S01):** `?lang=` → the remembered choice → the browser's languages → English. A
   scaffold language chosen with `?lang=` is remembered for that tab only (`sessionStorage`); a ready language on the
   device (`localStorage`). `<html lang>` follows the choice.
4. **Hindi is a scaffold in S01.** The member catalogue has Hindi for the app frame (32 of 66 keys); the console's is
   empty. No member is offered Hindi and no picker is shown. `/app/?lang=hi` previews it. A catalogue test fails if a
   scaffold reaches 100 % without being marked ready, or is marked ready below 100 %.
5. **Voice.** The tone table stays in `@shark/design-tokens`, including the rule for where the predator register may
   appear. Its strings are exposed in the member catalogue as `tone.<key>.<register>`. Only English has a predator
   voice; in any other language the plain register is used whatever the member's preference.
6. **A ratchet, not a big bang.** ESLint rule `shark/no-literal-copy` (`eslint-rules/`) reports hard-coded copy in JSX
   for the files listed in `I18N_CONVERTED` in `eslint.config.js`. S01 converts the member app frame (boot screen,
   header, bottom navigation, More menu, offline and update banners) and the console frame (module rail, status
   strip, support banner). A phase that touches a screen moves its strings and adds the file to the list.
7. **Formatting** stays in `@shark/domain/format` (one module, lint-enforced since S01). It is `en-IN` today; S08 adds
   the locale parameter when Hindi dates and numbers are needed. Plural counts and `{n, number}` in messages already
   follow the message's language, with Latin digits in every language.

## How to add a string

1. Add `'area.thing': 'English text'` to the app's `src/i18n/en.ts`. One sentence is one message; use plural or select
   inside it instead of joining fragments.
2. Render it: `const t = useT();` then `t('area.thing', { count })`.
3. Add the Hindi to `hi.ts` when it has been translated and reviewed. Until then English shows.
4. If the file is not in `I18N_CONVERTED` yet and all its copy is now in the catalogue, add it.

## Alternatives considered

- **i18next / react-i18next, FormatJS (`react-intl`), Lingui.** All would work. They add 13–40 kB (min+gzip) to a
  member bundle whose precache size is budgeted, and FormatJS/Lingui want a build-time extraction step. The subset
  above is about 300 lines with 54 unit tests and uses the platform's `Intl`. Because catalogues are plain ICU, moving
  to `intl-messageformat` later changes one file (`message.ts`) and no call site.
- **Showing Hindi now, with a "beta" label.** A half-translated app reads as a broken one, and the phase asks for
  English content with Hindi scaffolding. Rejected until S08.
- **Storing the language on the server now** (`Viewer.preferences.language`). Needed in S08 so messages the server
  writes (WhatsApp, SMS, push) follow it, but it changes the `Viewer` contract and about a hundred test fixtures for a
  language nobody can choose yet. Deferred to S08; the preferences column is JSON, so no migration is involved.
- **Extracting every string in S01.** About 9,000 lines of member screens and 20 console modules; that is S08's
  work, and doing it before S02–S07 rewrite several of those screens would be wasted.

## Consequences

- Moving the frames onto the catalogue changes no English text (byte-identical), which the existing component and
  end-to-end tests keep proving. (Other S01 changes do alter visible text, e.g. money with paise from P09's format
  module; see `docs/phases/S01/PHASE-NOTES.md`, "Behaviour changes".)
- Every component test now doubles as an i18n test: a wrong key or a missing value throws under test.
- Two apps hold near-identical `lib/i18n.ts` files (about 100 lines each). They differ in storage key, catalogue and
  the voice rule; S08 can lift the shared part into `@shark/i18n` once the server preference changes its shape.
- Hindi strings in the scaffold were drafted by the build, not by a native speaker. They must be reviewed before the
  language is marked ready.

## Open questions for the owner

- Is there a Hindi "predator" voice, or does Hindi use the plain register only?
- Who reviews and signs off Hindi copy before S08 marks it ready?
