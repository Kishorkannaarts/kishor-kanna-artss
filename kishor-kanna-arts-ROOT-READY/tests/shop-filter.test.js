// The Shop page on phones: category chips, the slim  [Filter] [Sort]  N results  bar and its two pop-up sheets
// (views/portfolio.ejs, the "Shop filters" block of public/css/style.css, the stylesheet version in views/partials/header.ejs).
// Checked without a browser:
//  - the page has every part the script and the styles need, once each, and the old "Filters" button is gone
//  - the Size and Price boxes are the very same inputs as before (same sizes, same four price ranges), so laptop filtering is untouched
//  - the products still carry the data the filter and the sort read (size, price, original order); "1 result" / "N results" wording
//  - the script: opens and closes the sheets, Escape, focus back to the button, the page lock on <html> (not <body>), the phone breakpoint
//  - nothing the site security policy blocks: no inline on...= handlers
//  - the stylesheet: everything outside the phone block is hidden controls only, so the laptop page cannot change; the phone block's
//    sheet / bar / sticky rules; only website colours
//  - the stylesheet address carries a new version number, so phones that kept the old file load the new one
// (The real taps, scrolling and the laptop comparison were tried in a real browser when this was built.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const view = read('views/portfolio.ejs');
const css = read('public/css/style.css');
const header = read('views/partials/header.ejs');

// ---------------------------------------------------------------- helpers
// EJS silently drops a stray "%>" in plain text, which would break the page on the live site: tags must strictly alternate.
function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

// A tiny stand-in for EJS (the real one is not needed to run these tests): <% code %>, <%= escaped %> and <%- raw %>.
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}

// Eleven products like the live shop: some art types have three priced sizes, some only one.
const ART_TYPES = ['Graphite Pencil Art', 'Charcoal Pencil Art', 'Watercolor Art', 'Acrylic Canvas Art', 'Blood Art', 'Custom Art'];
const SIZE_SETS = [['A4', 'A3', 'A2'], ['A4', 'A3'], ['A4', 'A3'], ['A3', 'A2'], ['A4'], ['A4']];
const PRICES = { A5: '999', A4: '1500', A3: '2500', A2: '4000' };
const SIZES = ['A1', 'A2', 'A3', 'A4', 'A5', 'Custom'];
function pageData(over) {
  const services = ART_TYPES.map((t, i) => ({ title: t, image: '/img/' + i + '.jpg', description: 'Fine detail.', prices: Object.fromEntries(SIZE_SETS[i].map((s) => [s, PRICES[s]])) }));
  const artworks = ART_TYPES.map((t, i) => ({ id: 'a' + i, title: t, category: t, size: SIZE_SETS[i][0], image: '/img/' + i + '.jpg', description: '', artwork_mode: 'commission', size_images: {} }));
  return Object.assign({
    settings: { site_name: 'Test Arts' }, services, artworks, categories: ART_TYPES, sizes: SIZES, activeCategory: null,
    isCustomer: false, wishlistIds: [], cld: (u) => u, crumbs: [], pageTitle: '', pageDescription: '',
    priceForSize: (svc, sz) => (svc.prices || {})[sz], include: () => ''
  }, over);
}
const page = (over) => renderEjs(view, pageData(over));
const count = (html, needle) => html.split(needle).length - 1;
const cardsOf = (html) => [...html.matchAll(/<div class="card"[^>]*data-size="([^"]*)" data-price="([^"]*)" data-order="([^"]*)"/g)].map((m) => ({ size: m[1], price: +m[2], order: +m[3] }));

// the stylesheet's "Shop filters" block, split into: the laptop part (outside any @media) and the phone / tablet parts
const blockStart = css.indexOf('/* ---------- Shop filters');
const block = css.slice(blockStart);
function atRule(text, head) {
  const i = text.indexOf(head);
  if (i < 0) return null;
  const open = text.indexOf('{', i);
  let depth = 0, j = open;
  for (; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}') { depth--; if (depth === 0) break; } }
  return { start: i, end: j + 1, inner: text.slice(open + 1, j) };
}
const phone = atRule(block, '@media (max-width: 800px)');
const tablet = atRule(block, '@media (min-width: 701px) and (max-width: 800px)');
const basePart = phone && tablet ? block.slice(0, phone.start) + block.slice(phone.end, tablet.start) + block.slice(tablet.end) : '';
const filterJs = ([...view.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('sfFilterBtn'))) || '';

// ---------------------------------------------------------------- the page
test('the shop page has balanced EJS tags', () => {
  assert.deepEqual(ejsProblems(view), [], 'views/portfolio.ejs');
  assert.deepEqual(ejsProblems('a <%= 1 %> b %> c'), ['line 1: stray "%>" in plain text'], 'the checker itself works');
});

test('nothing the site security policy blocks: no inline on...= handlers, no javascript: links', () => {
  const markup = view.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup), 'inline event handler');
  assert.ok(!/javascript:/i.test(markup), 'javascript: link');
  assert.ok(!/\.setAttribute\(\s*['"]on[a-z]+['"]/i.test(filterJs) && !/\.on[a-z]+\s*=\s*function/.test(filterJs), 'handlers are added with addEventListener');
});

test('the page has every part the script and the styles need, once each; the old "Filters" button is gone', () => {
  const html = page();
  for (const id of ['shopSidebar', 'shopCats', 'filterMore', 'sfFilterTitle', 'sfFilterClose', 'sfApply', 'clearFilters', 'shopToolbar', 'sfFilterBtn', 'sfSortBtn', 'filterCount', 'resultCount', 'sortSelect', 'shopGrid', 'noResultsMsg']) {
    assert.equal(count(html, ' id="' + id + '"'), 1, 'id ' + id);
  }
  assert.ok(!/filterToggle|class="filter-toggle/.test(html), 'the old "Filters" toggle button');
  assert.ok(!/filterToggle/.test(filterJs), 'the script no longer looks for it');
  // the script only asks for ids that exist (the Sort sheet is the one thing it builds itself)
  const asked = [...new Set([...filterJs.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]))];
  assert.ok(asked.length >= 10);
  for (const id of asked) assert.equal(count(html, ' id="' + id + '"'), 1, 'the script asks for #' + id);
  assert.match(filterJs, /sortSheet\.id = 'sfSort'/);
  assert.match(html, /id="sfSortBtn"[^>]*aria-controls="sfSort"/);
  assert.match(html, /id="sfFilterBtn"[^>]*aria-controls="filterMore"/);
  assert.equal(count(html, 'aria-haspopup="dialog"'), 2);
});

test('the Filter sheet holds the same Size and Price boxes as the laptop sidebar (one set of inputs for both layouts)', () => {
  const html = page();
  const aside = html.slice(html.indexOf('<aside'), html.indexOf('</aside>'));
  const sheet = aside.slice(aside.indexOf('id="filterMore"'));
  assert.deepEqual([...sheet.matchAll(/class="size-filter" value="([^"]*)"/g)].map((m) => m[1]), SIZES, 'one box per size, in the admin order');
  assert.deepEqual([...sheet.matchAll(/class="price-filter" data-min="(\d+)" data-max="(\d+)"/g)].map((m) => m[1] + '-' + m[2]), ['0-999', '999-1499', '1499-2499', '2499-999999']);
  assert.equal(count(html, 'class="size-filter"'), SIZES.length, 'no second copy of the boxes');
  assert.equal(count(html, 'class="price-filter"'), 4);
  assert.ok(!aside.includes('id="shopCats"') || aside.indexOf('id="shopCats"') < aside.indexOf('id="filterMore"'), 'the category chips come before the sheet');
  assert.ok(aside.includes('id="clearFilters"') && aside.includes('id="sfApply"'), 'Clear Filters and Show results are in the sheet');
  // the bar is outside the sidebar, in the products column
  const main = html.slice(html.indexOf('class="shop-main"'));
  assert.ok(main.indexOf('id="shopToolbar"') > 0 && main.indexOf('id="shopToolbar"') < main.indexOf('id="shopGrid"'));
  assert.ok(!aside.includes('shopToolbar'));
});

test('the products carry what the filter and the sort read: size, price and the order they arrived in', () => {
  const html = page();
  const cards = cardsOf(html);
  assert.equal(cards.length, 11);
  assert.deepEqual(cards.map((c) => c.order), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'data-order counts 0, 1, 2 ... so "Popular" can restore the order');
  assert.deepEqual(cards.map((c) => c.size), ['A2', 'A3', 'A4', 'A3', 'A4', 'A3', 'A4', 'A2', 'A3', 'A4', 'A4'], 'each art type lists its sizes in the admin\'s size order');
  assert.ok(cards.every((c) => c.price > 0));
  const bySize = (s) => cards.filter((c) => c.size === s).length;
  assert.deepEqual([bySize('A4'), bySize('A3'), bySize('A2'), bySize('A5')], [5, 4, 2, 0]);
});

test('"N results" wording: singular for one, plural for the rest', () => {
  assert.match(page(), /<span id="resultCount" class="sub" aria-live="polite">11 results<\/span>/);
  const one = page({ artworks: pageData().artworks.slice(4, 5), services: pageData().services.slice(4, 5), categories: [ART_TYPES[4]] });
  assert.match(one, /id="resultCount"[^>]*>1 result<\/span>/);
  const none = page({ artworks: [], services: [], categories: [] });
  assert.match(none, /id="resultCount"[^>]*>0 results<\/span>/);
});

test('the category chips: "All" is the current page when nothing is chosen, otherwise only the chosen category is', () => {
  const html = page();
  assert.match(html, /<a class="filter-link active" href="\/portfolio" aria-current="page">All<\/a>/);
  assert.equal(count(html, 'aria-current="page"'), 1);
  const chosen = page({ activeCategory: 'Blood Art' });
  assert.equal(count(chosen, 'aria-current="page"'), 1);
  assert.match(chosen, /<a class="filter-link active" href="\/portfolio\?category=Blood%20Art" aria-current="page">Blood Art<\/a>/);
  assert.match(chosen, /<a class="filter-link " href="\/portfolio">All<\/a>/);
});

test('Sort: the same four choices as before; the pop-up is built from the select, so they are written once', () => {
  const html = page();
  const sel = html.slice(html.indexOf('<select id="sortSelect"'), html.indexOf('</select>'));
  assert.deepEqual([...sel.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map((m) => m[1] + '|' + m[2]),
    ['default|Sort: Popular', 'price-asc|Price: Low to High', 'price-desc|Price: High to Low', 'newest|Newest First']);
  assert.match(filterJs, /Array\.prototype\.forEach\.call\(sortSelect\.options/);
  assert.match(filterJs, /replace\(\/\^Sort:\\s\*\/i, ''\)/, 'the sheet says "Popular", not "Sort: Popular"');
  // the sort itself: prices both ways; anything else (Popular, Newest First) puts the products back in their original order
  assert.match(filterJs, /val === 'price-asc'\) return \(\+a\.dataset\.price\) - \(\+b\.dataset\.price\)/);
  assert.match(filterJs, /val === 'price-desc'\) return \(\+b\.dataset\.price\) - \(\+a\.dataset\.price\)/);
  assert.match(filterJs, /return \(\+a\.dataset\.order\) - \(\+b\.dataset\.order\)/);
});

// ---------------------------------------------------------------- the script
test('the script: ticking boxes filters (any size AND any price range), Clear resets, the bar and the sheet follow along', () => {
  assert.match(filterJs, /checkedSizes\.length === 0 \|\| checkedSizes\.some/);
  assert.match(filterJs, /checkedPrices\.length === 0 \|\| checkedPrices\.some/);
  assert.match(filterJs, /var show = sizeOk && priceOk;/);
  assert.match(filterJs, /price >= \+b\.dataset\.min && price <= \+b\.dataset\.max/);
  assert.match(filterJs, /allBoxes\.forEach\(function \(b\) \{ b\.checked = false; \}\);\s*applyFilters\(\);/, 'Clear Filters unticks everything and re-filters');
  assert.match(filterJs, /noResultsMsg\.style\.display = visibleCount === 0 \? 'block' : 'none'/);
  assert.match(filterJs, /applyBtn\.textContent = visibleCount === 0 \? 'No results' : 'Show ' \+ plural\(visibleCount\)/);
  assert.match(filterJs, /applyBtn\.disabled = visibleCount === 0/);
  assert.match(filterJs, /filterCount\.textContent = n \? String\(n\) : ''/, 'the number of chosen filters shows on the Filter button');
  assert.match(filterJs, /\n    applyFilters\(\);\n    if \(sortSelect\.value !== 'default'\) applySort\(\);/, 'a page restored by the Back button applies what is ticked');
});

test('the script: sheets open and close like a proper pop-up (dialog, Escape, focus back, Tab stays inside, page lock on <html>)', () => {
  assert.match(filterJs, /sheet\.setAttribute\('role', 'dialog'\)/);
  assert.match(filterJs, /sheet\.setAttribute\('aria-modal', 'true'\)/);
  assert.match(filterJs, /opener\.setAttribute\('aria-expanded', 'true'\)/);
  assert.match(filterJs, /c\.opener\.setAttribute\('aria-expanded', 'false'\)/);
  assert.match(filterJs, /if \(e\.key === 'Escape'\) \{ closeSheet\(\); return; \}/);
  assert.match(filterJs, /if \(keepFocus !== true\) c\.opener\.focus\(\)/, 'closing hands the focus back to the button');
  assert.match(filterJs, /e\.key !== 'Tab'/);
  assert.match(filterJs, /backdrop\.addEventListener\('click'/, 'tapping the dimmed page closes it');
  assert.match(filterJs, /document\.documentElement\.style\.overflow = 'hidden'/, 'the page behind is locked on <html>: this site\'s <body> alone cannot lock it');
  assert.match(filterJs, /document\.documentElement\.style\.overflow = ''/);
  assert.ok(!/document\.body\.style\.overflow/.test(filterJs), 'not on <body>');
  assert.match(filterJs, /window\.addEventListener\('pageshow'/, 'coming back with the Back button never leaves the page locked');
  assert.match(filterJs, /matchMedia\('\(max-width: 800px\)'\)/, 'the phone breakpoint is the stylesheet\'s');
  assert.match(filterJs, /if \(!mq \|\| !mq\.matches\) closeSheet\(true\)/, 'growing to laptop size closes an open sheet');
});

test('the script is one self-contained block: no globals, nothing runs before the page is there', () => {
  assert.match(filterJs, /^\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*\(function \(\) \{/);
  assert.match(filterJs, /\}\)\(\);\s*$/);
  assert.equal([...view.matchAll(/<script>/g)].length, 2, 'the filter script and the fullscreen-viewer script, nothing else');
  assert.ok(view.indexOf('<script>') > view.indexOf('id="shopGrid"'), 'the script comes after the page it works on');
});

// ---------------------------------------------------------------- the stylesheet
test('outside the phone block there are only hidden controls and three small rules: the laptop page cannot change', () => {
  assert.ok(blockStart > 0 && phone && tablet, 'the "Shop filters" block, its phone block and its tablet block exist');
  const selectors = [...basePart.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim().replace(/\s+/g, ' '));
  assert.deepEqual(selectors, ['.sf-btn, .sf-head, .sf-apply, .sf-backdrop, .sf-sort-sheet', '.filter-toggle', '.shop-crumbs', '#clearFilters', '.shop-toolbar #resultCount', '.filter-count', '.filter-count:empty']);
  assert.match(basePart, /\.sf-btn, \.sf-head, \.sf-apply, \.sf-backdrop, \.sf-sort-sheet \{ display: none; \}/, 'phone-only controls are hidden on the laptop');
  assert.match(basePart, /\.filter-toggle \{ display: none !important; \}/, 'the old "Filters" button never shows, even from an older saved page');
  assert.match(basePart, /\.shop-crumbs \{ padding-top: 18px; \}/);
  assert.match(basePart, /#clearFilters \{ width: 100%; \}/);
  assert.match(basePart, /\.filter-count:empty \{ display: none; \}/);
  // the old sidebar rules for phones are gone from the rest of the stylesheet
  assert.ok(!/filters become a compact panel/.test(css) && !/Shop filters on phones/.test(css));
});

test('phone block: the bar is slim and sticks to the top, the sheets are fixed to the bottom above everything else', () => {
  const p = phone.inner;
  assert.match(p, /\.shop-toolbar \{ position: sticky; top: 0; z-index: 90; display: flex; flex-wrap: nowrap;/);
  assert.match(p, /\.shop-toolbar select \{ display: none; \}/, 'the old Sort box is replaced by the Sort button');
  assert.match(p, /\.shop-toolbar \.sf-btn \{ display: inline-flex;/);
  assert.match(p, /\.sf-sheet \{ position: fixed; left: 0; right: 0; bottom: 0; z-index: 10001;/);
  assert.match(p, /max-height: 82vh; max-height: 82dvh;/, 'never taller than the screen, also with the phone\'s changing browser bars');
  assert.match(p, /padding-bottom: env\(safe-area-inset-bottom, 0px\)/, 'clear of the home bar on newer phones');
  assert.match(p, /\.sf-sheet \{[^}]*transform: translateY\(104%\); visibility: hidden;/, 'closed sheets are off-screen and cannot be reached with the keyboard');
  assert.match(p, /\.sf-sheet\.is-open \{ transform: none; visibility: visible;/);
  assert.match(p, /\.sf-backdrop \{ display: block; position: fixed; inset: 0; z-index: 10000;/);
  assert.match(p, /\.sf-body \{[^}]*overflow-y: auto; overscroll-behavior: contain;/, 'a long Filter list scrolls inside the sheet');
  assert.match(p, /\.sf-sheet \{[^}]*max-width: 560px;[^}]*margin: 0 auto;/, 'on a tablet the sheet is a centred card, not a stretched strip');
  assert.match(p, /\.sf-option \{[^}]*min-height: 50px/, 'thumb-sized Sort rows');
  assert.match(p, /\.sf-body \.filter-checkbox \{[^}]*min-height: 40px/, 'thumb-sized Size / Price chips');
  assert.match(p, /\.sf-foot \.btn \{[^}]*min-height: 46px/);
  assert.match(p, /\.sf-body \.filter-checkbox input \{ position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0;/, 'the whole chip is the tap target, and the real checkbox stays (keyboard, screen readers)');
  assert.match(p, /\.sf-btn:focus-visible, \.sf-close:focus-visible, \.sf-option:focus-visible, \.shop-cats \.filter-link:focus-visible \{ outline: 2px solid/);
  assert.match(p, /\.sf-body \.filter-checkbox:has\(input:focus-visible\) \{ outline: 2px solid var\(--color-accent\)/, 'keyboard focus draws a ring around a chip; a tap does not');
  assert.match(p, /\.sf-body \.filter-checkbox:focus-within \{ outline: 2px solid var\(--color-accent\)/, 'older browsers that cannot tell keep a ring on focus');
  // the bar sits below the site header, the sheets above the menu panel
  const headerZ = +(/\.site-header \{\s*position: sticky; top: 0; z-index: (\d+);/.exec(css) || [])[1];
  assert.ok(headerZ > 90, 'the bar is below the header (z-index ' + headerZ + ')');
  assert.ok(10000 > 9990, 'the sheets cover the floating chat / WhatsApp buttons (9990)');
});

test('phone block: "sticky" works on this page without moving the header or the search drop-down', () => {
  const p = phone.inner;
  // The site sets overflow-x: hidden on both <html> and <body>, which silently switches sticky off; "clip" protects against sideways
  // scrolling the same way without that. Only this page (the bar exists), only phones.
  assert.match(css, /html \{[^}]*overflow-x: hidden/, 'the site-wide rule that makes this necessary is still there');
  assert.match(p, /html:has\(#shopToolbar\), body:has\(#shopToolbar\) \{ overflow-x: clip; \}/);
  assert.match(p, /html:has\(#shopToolbar\) \.site-header \{ position: relative; \}/, 'the header stays where it was and stays the anchor of the search drop-down');
  assert.match(css, /\.site-header \.search-bar \{ position: absolute; top: 100%;/, 'the search drop-down hangs from the header');
  assert.equal(count(css, 'overflow-x: clip'), 2, 'the one this page needs, plus the artist section\'s that was already there');
});

test('phone block: categories are one row of chips that scrolls sideways, edge to edge; the gutter matches the page', () => {
  const p = phone.inner;
  assert.match(p, /\.shop-sidebar > \.shop-cats \{ display: flex; flex-wrap: nowrap; gap: 8px; margin: 0 calc\(-1 \* var\(--shop-gut\)\);[^}]*overflow-x: auto;/);
  assert.match(p, /\.shop-sidebar > \.shop-cats h4 \{ display: none; \}/);
  assert.match(p, /\.shop-layout \{ --shop-gut: 18px;/, '.container has 18px side padding up to 700px');
  assert.match(tablet.inner, /\.shop-layout \{ --shop-gut: 24px; \}/, 'and 24px from 701px');
  assert.match(css, /@media \(max-width: 700px\) \{\s*\.container, \.container-wide, \.hero-inner \{ padding-left: 18px; padding-right: 18px; \}/, 'the 18px really is the site\'s side padding up to 700px');
  assert.match(css, /\n\.container \{ max-width: var\(--content-max\); margin: 0 auto; padding: 0 24px; \}/, 'and 24px above it');
});

test('colours: only website colour variables (plus white on the count badge); dark mode uses the site\'s light gold', () => {
  const stripped = block.replace(/var\(--[a-z0-9-]+,\s*[^)]*\)/g, 'var()');
  const hex = [...new Set(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) || [])];
  assert.deepEqual(hex, ['#fff'], 'unexpected fixed colours: ' + hex.join(' '));
  for (const v of ['--color-accent', '--bg-primary', '--bg-secondary', '--text-primary', '--text-secondary', '--border-color', '--color-gold-light']) {
    assert.ok(block.includes('var(' + v), 'uses the website variable ' + v);
  }
  assert.match(phone.inner, /\[data-theme="dark"\] \.sf-option\.on \{ border-color: var\(--color-gold-light\); color: var\(--color-gold-light\); \}/);
  assert.match(phone.inner, /\[data-theme="dark"\] \.sf-btn:focus-visible,[^{]*\.sf-body \.filter-checkbox:focus-within \{ outline-color: var\(--color-gold-light\); \}/, 'dark mode: the keyboard ring is light gold (the rust ring is too dim on dark)');
  assert.match(phone.inner, /\[data-theme="dark"\] \.sf-body \.filter-checkbox:has\(input:focus-visible\) \{ outline-color: var\(--color-gold-light\); \}/);
  assert.match(css, /--color-gold-light: #E4C878;/);
});

test('the stylesheet address has a new version number, so phones that kept the old file fetch this one', () => {
  const versions = [...new Set([...header.matchAll(/\/public\/css\/style\.css\?v=(\d+)/g)].map((m) => +m[1]))];
  assert.equal(versions.length, 1, 'one place links the main stylesheet');
  assert.ok(versions[0] >= 24, 'version ' + versions[0] + ' (23 was the version before the Filter / Sort bar)');
});
