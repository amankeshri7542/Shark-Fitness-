/**
 * shark/no-literal-copy: user-facing copy must come from the i18n catalogue.
 *
 * Turned on, file by file, for screens whose strings have moved to
 * `src/i18n/en.ts` (eslint.config.js I18N_CONVERTED). In those files it
 * reports English written straight into JSX, so a converted screen cannot
 * quietly grow a hard-coded string again:
 *
 *   <p>Update ready</p>                       → {t('shell.update.ready')}
 *   <nav aria-label="Main">                   → aria-label={t('shell.nav.label')}
 *   {busy ? 'Booking…' : 'Book'}              → {busy ? t('book.busy') : t('book.action')}
 *   {`${count} queued`}                       → {t('shell.status.queued', { count })}
 *
 * "Copy" is two or more letters in a row, in any script. Symbols and
 * placeholders that are not words (`·`, `!`, `⌘K`, `99+`, `··`) are left alone,
 * as are class names, test ids, routes and every other attribute that is not
 * read by a person.
 */

/** Attributes whose value a person reads or hears. Component props that carry copy belong here too. */
const COPY_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'hint',
  'kicker',
  'label',
  'placeholder',
  'title',
]);

const WORD = /\p{L}{2,}/u;

/** Does this expression put a literal word on the screen? Calls (`t(...)`, `cx(...)`) are not looked into. */
function literalCopyIn(node) {
  if (!node) return null;
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string' && WORD.test(node.value) ? node : null;
    case 'TemplateLiteral':
      return node.quasis.some((quasi) => WORD.test(quasi.value.cooked ?? '')) ? node : (node.expressions.map(literalCopyIn).find(Boolean) ?? null);
    case 'ConditionalExpression':
      return literalCopyIn(node.consequent) ?? literalCopyIn(node.alternate);
    case 'LogicalExpression':
      return literalCopyIn(node.left) ?? literalCopyIn(node.right);
    case 'BinaryExpression':
      return node.operator === '+' ? (literalCopyIn(node.left) ?? literalCopyIn(node.right)) : null;
    case 'TSAsExpression':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
      return literalCopyIn(node.expression);
    default:
      return null;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'User-facing copy in a converted file must come from the i18n catalogue' },
    schema: [],
    messages: {
      text: 'Hard-coded copy "{{text}}". Add it to src/i18n/en.ts and render it with t().',
      attribute: 'Hard-coded copy in {{name}}. Add it to src/i18n/en.ts and pass t(...).',
    },
  },
  create(context) {
    const preview = (value) => {
      const text = String(value).replace(/\s+/g, ' ').trim();
      return text.length > 40 ? `${text.slice(0, 39)}…` : text;
    };
    return {
      JSXText(node) {
        if (WORD.test(node.value)) context.report({ node, messageId: 'text', data: { text: preview(node.value) } });
      },
      JSXExpressionContainer(node) {
        // Children only; attributes are handled below, by name.
        if (node.parent.type !== 'JSXElement' && node.parent.type !== 'JSXFragment') return;
        const found = literalCopyIn(node.expression);
        if (found) context.report({ node: found, messageId: 'text', data: { text: preview(context.sourceCode.getText(found)) } });
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXIdentifier' ? node.name.name : null;
        if (!name || !COPY_ATTRIBUTES.has(name) || !node.value) return;
        const found = node.value.type === 'Literal' ? literalCopyIn(node.value) : node.value.type === 'JSXExpressionContainer' ? literalCopyIn(node.value.expression) : null;
        if (found) context.report({ node: found, messageId: 'attribute', data: { name } });
      },
    };
  },
};
