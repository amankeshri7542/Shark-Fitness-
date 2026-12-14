import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import rule from './no-literal-copy.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } }, ecmaVersion: 2023, sourceType: 'module' },
});

const text = (shown) => ({ messageId: 'text', data: { text: shown } });
const attribute = (name) => ({ messageId: 'attribute', data: { name } });

tester.run('no-literal-copy', rule, {
  valid: [
    // Copy from the catalogue, in every position.
    `const a = <p>{t('shell.update.ready')}</p>;`,
    `const a = <nav aria-label={t('shell.nav.label')} />;`,
    `const a = <p>{busy ? t('book.busy') : t('book.action')}</p>;`,
    `const a = <p>{unread > 99 ? t('shell.notifications.overflow') : unread}</p>;`,
    `const a = <LinkRow to="/billing" title={t('more.billing.title')} hint={t('more.billing.hint')} />;`,
    // Not words: symbols, separators, single letters, numbers.
    `const a = <span aria-hidden="true">!</span>;`,
    `const a = <span>{viewer?.initials ?? '··'}</span>;`,
    `const a = <span>›</span>;`,
    `const a = <span>{count} · {total}</span>;`,
    `const a = <span>{'99+'}</span>;`,
    // Not read by a person: classes, ids, routes, styles, types.
    `const a = <div className="flex min-h-11 items-center" data-testid="update-bar" role="status" />;`,
    `const a = <Link to="/profile" className={cx('grid', active && 'bg-sonar')} />;`,
    `const a = <button type="button" onClick={() => go('/pass')} />;`,
    `const a = <span style={{ background: 'repeating-linear-gradient(90deg, var(--sf-sonar) 0 2px, transparent 2px 6px)' }} />;`,
    // Values that come from data are not this rule's business.
    `const a = <span>{branchName}</span>;`,
    `const a = <span aria-label={label}>{status.label}</span>;`,
    // Strings outside JSX are not rendered here.
    `const key = 'shell.nav.pass'; const a = <span>{t(key)}</span>;`,
    // A list of keys mapped to catalogue text, and callbacks that return data, markup or catalogue text.
    `const a = <nav>{(['home', 'train'] as const).map((key) => <Tab key={key} label={copy(key)} />)}</nav>;`,
    `const a = <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>;`,
    `const a = <ul>{items.map((item) => { const kind = 'row'; return <Row key={item.id} kind={kind} />; })}</ul>;`,
    `const a = <p>{items.map((item) => t('book.slot', { time: item.time }))}</p>;`,
    `const a = <p>{items.filter((item) => item.kind === 'class').length}</p>;`,
    `const a = <p>{[count, '·', total]}</p>;`,
    // A symbol with a variation selector is not a word.
    `const a = <span aria-hidden="true">❤️</span>;`,
  ],
  invalid: [
    { code: `const a = <p>Update ready</p>;`, errors: [text('Update ready')] },
    { code: `const a = <nav aria-label="Main" />;`, errors: [attribute('aria-label')] },
    { code: `const a = <input placeholder={'Member ID'} />;`, errors: [attribute('placeholder')] },
    { code: `const a = <img alt={broken ? 'Broken' : caption} />;`, errors: [attribute('alt')] },
    { code: `const a = <p>{busy ? 'Booking…' : t('book.action')}</p>;`, errors: [text("'Booking…'")] },
    { code: 'const a = <p>{`${count} queued`}</p>;', errors: [text('`${count} queued`')] },
    { code: `const a = <p>{queued > 0 && 'Queued'}</p>;`, errors: [text("'Queued'")] },
    { code: `const a = <p>{'Hello ' + name}</p>;`, errors: [text("'Hello '")] },
    { code: `const a = <p>{('Sign out' as string)}</p>;`, errors: [text("'Sign out'")] },
    { code: `const a = <LinkRow title="Billing" hint="Membership, invoices and receipts" />;`, errors: [attribute('title'), attribute('hint')] },
    // Any script is copy, not just Latin.
    { code: `const a = <p>सूचनाएँ</p>;`, errors: [text('सूचनाएँ')] },
    // A Hindi word can be one letter and its vowel signs: हाँ (yes), है (is), में (in).
    { code: `const a = <button>हाँ</button>;`, errors: [text('हाँ')] },
    { code: `const a = <p>है</p>;`, errors: [text('है')] },
    { code: `const a = <img alt="में" />;`, errors: [attribute('alt')] },
    // Copy a .map callback returns is rendered just the same, and so is an array literal.
    { code: `const a = <ul>{items.map(() => 'Hello')}</ul>;`, errors: [text("'Hello'")] },
    { code: `const a = <ul>{items.map((item) => (item.done ? 'Done' : t('a.open')))}</ul>;`, errors: [text("'Done'")] },
    { code: `const a = <ul>{items.flatMap(function (item) { if (item.hidden) return []; return \`\${item.n} sets\`; })}</ul>;`, errors: [text('`${item.n} sets`')] },
    { code: `const a = <p>{['Hello', name]}</p>;`, errors: [text("'Hello'")] },
    { code: `const a = <Tabs label={items.map((i) => 'Tab ' + i)} />;`, errors: [attribute('label')] },
    // Text beside an expression still counts.
    { code: `const a = <p>My tasks {open}</p>;`, errors: [text('My tasks')] },
    { code: `const a = <><b>{n}</b> to act on</>;`, errors: [text('to act on')] },
    // A long string is reported with a short preview.
    { code: `const a = <p>Use your browser's menu and choose Install app or Add to Home screen.</p>;`, errors: [text("Use your browser's menu and choose Inst…")] },
  ],
});
