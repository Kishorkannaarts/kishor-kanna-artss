// The standard gold button (class "btn btn-gold": Order Now, Buy This Original, Track Order, the Next / Review Order bar on phones).
//  - The bug: `.btn:hover { background: #000 }` out-ranks `.btn-gold { background: <gold> }`, and `.btn-gold:hover` only set the text
//    colour (dark). So with the mouse over it - or, on a phone, after a tap, because the tapped button keeps its "hover" look - the
//    button turned black while its text stayed dark brown: contrast 6.7:1 became 1.2:1 and the label could not be read.
//  - The fix: the gold button's own hover rule also sets the gold background, and style.css gets a new ?v= number (the server lets
//    phones cache /public for 7 days, so without it they would keep the old file).
// (A real browser check of every button on the customer pages is in ACCEPTANCE_TESTS.md.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Plain-CSS reader: one entry per selector with the @media it sits in ('' when none), in file order.
function parseRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  let i = 0;
  function block(media) {
    while (i < text.length) {
      const open = text.indexOf('{', i);
      const close = text.indexOf('}', i);
      if (close !== -1 && (open === -1 || close < open)) { i = close + 1; return; }
      if (open === -1) { i = text.length; return; }
      const head = text.slice(i, open).trim();
      i = open + 1;
      if (/^@(media|supports)/.test(head)) block(head.replace(/\s+/g, ''));
      else if (head.startsWith('@')) { let depth = 1; while (i < text.length && depth) { const c = text[i++]; if (c === '{') depth++; else if (c === '}') depth--; } }
      else { const end = text.indexOf('}', i); head.split(',').forEach((s) => out.push({ media, selector: s.replace(/\s+/g, ' ').trim(), body: text.slice(i, end) })); i = end + 1; }
    }
  }
  block('');
  return out;
}

// the stylesheets every page loads, in the order the header lists them (a later sheet wins a tie)
const header = read('views/partials/header.ejs');
const sheets = [...header.matchAll(/<link rel="stylesheet" href="\/public\/css\/([\w.-]+\.css)\?v=(\d+)"/g)].map((m) => ({ file: m[1], v: Number(m[2]) }));
const rules = sheets.flatMap((s) => parseRules(read('public/css/' + s.file)));

// What the browser would use for one property on an element that has only these classes (class selectors, with or without :hover).
// Higher specificity wins; on a tie the rule that comes later wins.
function resolved(classes, hover, prop) {
  let best = null;
  rules.forEach((r, order) => {
    if (r.media) return;
    const m = /^((?:\.[\w-]+)+)(:hover)?$/.exec(r.selector);
    if (!m) return;
    if (!m[1].split('.').filter(Boolean).every((c) => classes.includes(c))) return;
    if (m[2] && !hover) return;
    const d = new RegExp('(?:^|[;\\s])' + prop + '\\s*:\\s*([^;]+)', 'i').exec(r.body);
    if (!d) return;
    const spec = m[1].split('.').filter(Boolean).length + (m[2] ? 1 : 0);
    if (!best || spec > best.spec || (spec === best.spec && order > best.order)) best = { spec, order, value: d[1].trim() };
  });
  return best && best.value;
}

test('the header loads the stylesheets this test reads', () => {
  assert.ok(sheets.some((s) => s.file === 'style.css'), 'style.css is linked in the header');
  assert.ok(rules.length > 200, 'the stylesheets were read');
});

test('a gold button keeps its gold background when it is hovered or has just been tapped', () => {
  const cls = ['btn', 'btn-gold'];
  const normal = resolved(cls, false, 'background');
  const hovered = resolved(cls, true, 'background');
  assert.match(normal || '', /linear-gradient/, 'sanity: the normal gold button has the gold gradient');
  assert.match(hovered || '', /linear-gradient/, 'hovered, it is still the gold gradient (it used to be "' + hovered + '", a flat black)');
  assert.ok(!/#000\b|black/i.test(hovered || ''), 'hovered, it is not black');
});

test('its label stays dark on that gold when hovered, so it can be read', () => {
  const cls = ['btn', 'btn-gold'];
  assert.equal(resolved(cls, false, 'color'), '#221a10');
  assert.equal(resolved(cls, true, 'color'), '#221a10', 'dark text on the gold background, in both states');
});

test('the other standard buttons are unchanged: a plain .btn still goes black with white text on hover', () => {
  assert.match(resolved(['btn'], true, 'background') || '', /#000/);
  assert.equal(resolved(['btn'], true, 'color'), '#fff');
});

test('style.css has a new ?v= number, so phones fetch this fixed file instead of the cached one', () => {
  const style = sheets.find((s) => s.file === 'style.css');
  assert.ok(style.v >= 26, 'raise ?v= whenever style.css changes (now ' + style.v + ')');
});
