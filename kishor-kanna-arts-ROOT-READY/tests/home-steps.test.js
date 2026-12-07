// The home page row "From Your Photo to a Masterpiece" (the 5 order steps) on phones and tablets.
//  - The bug: the row was centred AND scrolled sideways. A scrolling row that is wider than the screen and centred is split
//    evenly onto both sides, and the part pushed off the left edge can never be scrolled to, so steps 1 and 2 were missing.
//    The row must start at step 1, and no other sideways-scrolling row may repeat the mistake.
//  - style.css has a new ?v= number, otherwise phones keep the old file (the server lets them cache /public for 7 days).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// Plain-CSS reader: one entry per selector with the @media it sits in ('' when none). Enough for this project's flat stylesheets.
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
      if (/^@(media|supports)/.test(head)) {
        block(head.replace(/\s+/g, ''));
      } else if (head.startsWith('@')) { // @keyframes, @font-face: skip the whole block
        let depth = 1;
        while (i < text.length && depth) { const c = text[i++]; if (c === '{') depth++; else if (c === '}') depth--; }
      } else {
        const end = text.indexOf('}', i);
        head.split(',').forEach((s) => out.push({ media, selector: s.replace(/\s+/g, ' ').trim(), body: text.slice(i, end) }));
        i = end + 1;
      }
    }
  }
  block('');
  return out;
}

const viewFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => e.isDirectory() ? (e.name === 'node_modules' ? [] : viewFiles(path.join(dir, e.name))) : e.name.endsWith('.ejs') ? [path.join(dir, e.name)] : []);

// every style rule the pages can get: the css files and the <style> blocks written inside page templates
function allRules() {
  const rules = [];
  fs.readdirSync(path.join(ROOT, 'public/css')).filter((f) => f.endsWith('.css'))
    .forEach((f) => parseRules(read('public/css/' + f)).forEach((r) => rules.push({ file: 'public/css/' + f, ...r })));
  viewFiles(path.join(ROOT, 'views')).forEach((f) => {
    (fs.readFileSync(f, 'utf8').match(/<style[^>]*>[\s\S]*?<\/style>/g) || [])
      .forEach((b) => parseRules(b.replace(/<\/?style[^>]*>/g, '')).forEach((r) => rules.push({ file: path.relative(ROOT, f), ...r })));
  });
  return rules;
}

const SCROLLS_SIDEWAYS = /overflow(-x)?\s*:\s*(auto|scroll)/;
const CENTRED = /justify-content\s*:\s*(center|space-around|space-evenly)\b/;
const STARTS_AT_LEFT = /justify-content\s*:\s*(flex-start|start|normal|left|safe center|unset|initial)\b/;

// Selectors that scroll sideways (in some @media) but are centred in another rule, without saying how to line up while scrolling
function centredScrollers(rules) {
  const bad = [];
  rules.filter((r) => SCROLLS_SIDEWAYS.test(r.body)).forEach((r) => {
    const centredElsewhere = rules.some((o) => o.selector === r.selector && CENTRED.test(o.body));
    const lineUpSaid = rules.some((o) => o.selector === r.selector && o.media === r.media && STARTS_AT_LEFT.test(o.body));
    if (centredElsewhere && !lineUpSaid) bad.push(`${r.file} [${r.media || 'always'}] ${r.selector}`);
  });
  return bad;
}

test('the 5-step row starts at step 1 on phones and tablets (left-aligned while it scrolls sideways)', () => {
  const rules = parseRules(read('public/css/style.css')).filter((r) => r.selector === '.timeline' && /max-width:900px/.test(r.media));
  assert.ok(rules.length >= 1, 'the phone/tablet rule for .timeline is missing');
  const scrolling = rules.filter((r) => SCROLLS_SIDEWAYS.test(r.body));
  assert.ok(scrolling.length === 1, 'the step row should scroll sideways on phones and tablets');
  assert.match(scrolling[0].body, STARTS_AT_LEFT, 'justify-content: flex-start is needed, or steps 1 and 2 are pushed off the left edge');
  assert.doesNotMatch(scrolling[0].body, CENTRED);
});

test('no sideways-scrolling row anywhere is centred without saying how to line up while it scrolls', () => {
  assert.deepEqual(centredScrollers(allRules()), []);
});

test('the guard really catches the old mistake (centred row + scroll rule without an alignment)', () => {
  const oldCss = '.timeline { display:flex; justify-content:center; }\n@media (max-width: 900px) { .timeline { overflow-x:auto; gap:14px; } }';
  const found = centredScrollers(parseRules(oldCss).map((r) => ({ file: 'old.css', ...r })));
  assert.equal(found.length, 1);
  const fixedCss = oldCss.replace('overflow-x:auto;', 'overflow-x:auto; justify-content:flex-start;');
  assert.deepEqual(centredScrollers(parseRules(fixedCss).map((r) => ({ file: 'fixed.css', ...r }))), []);
  // a scroll rule in another file does not need to repeat it when the same breakpoint already sets the alignment
  const split = oldCss.replace('overflow-x:auto;', 'justify-content:flex-start;') + '\n@media(max-width:900px){ .timeline{ overflow-x:auto } }';
  assert.deepEqual(centredScrollers(parseRules(split).map((r) => ({ file: 'split.css', ...r }))), []);
});

test('style.css has a new ?v= number so phones fetch the fixed file instead of the cached one', () => {
  const v = /\/public\/css\/style\.css\?v=(\d+)/.exec(read('views/partials/header.ejs'));
  assert.ok(v, 'style.css link not found in the header');
  assert.ok(Number(v[1]) >= 25, 'raise ?v= whenever style.css changes (now ' + v[1] + ')');
});

test('the home page steps still come from the same markup (a .timeline with one .timeline-step per step)', () => {
  const how = read('views/partials/home/how.ejs');
  assert.match(how, /<div class="timeline">/);
  assert.match(how, /class="timeline-step reveal"/);
  assert.match(how, /howItWorks\.forEach/);
});
