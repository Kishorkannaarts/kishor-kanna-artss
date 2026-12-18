// "Ready to ship by about <date>" on the Prices page and on every art style page (it was only on the order form before).
//  - It is the order form's own date (services/ready-by.js forForm), so the three pages can never give different dates.
//    Express is only mentioned when Express really is sooner.
//  - Only the dates leave the service, never how many portraits are waiting.
//  - Switched off in Admin > Calendar (or a style with no price yet): no line at all, and no gap where it would be.
//  - A date that cannot be worked out never stops a page from opening.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/orders', 'routes/admin/core']);
const { mongo, call, ADMIN } = H;
const rb = require('../services/ready-by');
const fakeDb = require('../db');                       // the harness's stand-in database (the routes use this very object)
const pricing = require('../services/pricing');
const priceGuide = require('../services/price-guide');
const { slugify } = require('../services/helpers');
const { inr } = require('../services/money');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const countOf = (html, re) => (html.match(re) || []).length;

fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Blood Art'];
fakeDb.getSizes = async () => ['A4', 'Custom'];
fakeDb.getOccasions = async () => [];
fakeDb.getHowItWorks = async () => [];

// ---------------------------------------------------------------- the shop's numbers
const order = (extra) => Object.assign({ advance_paid: true, status: 'In Progress', order_type: 'commission', production_stage: 'Painting' }, extra);
const queue = (n) => { const rows = []; for (let i = 0; i < n; i += 1) rows.push(order({})); return rows; };
function reset(settings, orders, blocked) {
  mongo.reset(); H.mail.length = 0; rb.clearCache();
  mongo.seed('__settings', [Object.assign({ site_name: 'KKA' }, settings || {})]);
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: '2026-01-01' }]);   // Blood Art has no price yet
  if (orders) mongo.seed('orders', orders.map((o, i) => Object.assign({ _id: 'o' + i }, o)));
  if (blocked) mongo.seed('blocked_dates', blocked.map((d) => ({ date: d, reason: '' })));
}
const T0 = Date.UTC(2026, 11, 16, 6, 0);              // Wed 16 Dec 2026, morning in India
const todayIst = () => rb.istToday(Date.now());
const plus = (n) => rb.addDays(todayIst(), n);
const labelPlus = (n) => rb.label(plus(n));
const pricesData = async () => (await call('GET /prices')).rendered.data;
const styleData = async (slug) => (await call('GET /art/:slug', { params: { slug: slug || 'graphite-pencil-art' } })).rendered.data;

// ---------------------------------------------------------------- what a page may say (services/ready-by.js forPage)
test('forPage: the ordinary date, and no Express date when Express is no sooner (an empty shop)', async () => {
  reset({}, []);
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Fri 18 Dec', expressLabel: '' });
});

test('forPage: a busy week moves the ordinary date a week later and Express shows the sooner date', async () => {
  reset({}, queue(10));
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Fri 25 Dec', expressLabel: 'Fri 18 Dec' });
  reset({}, queue(25));
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Fri 1 Jan', expressLabel: 'Fri 18 Dec' }, '25 waiting with 10 a week is two full weeks');
});

test('forPage: the owner\'s numbers and blocked days are used, as on the order form', async () => {
  reset({ ready_by_lead_days: '5' }, []);
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Mon 21 Dec', expressLabel: '' });
  reset({}, [], ['2026-12-18']);
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Sat 19 Dec', expressLabel: '' }, 'a blocked day does not count as a working day');
  reset({ ready_by_lead_days: '4', ready_by_weekly_capacity: '3' }, queue(3), ['2026-12-18']);
  assert.deepEqual(await rb.forPage(fakeDb, T0), { label: 'Mon 28 Dec', expressLabel: 'Mon 21 Dec' });
});

test('forPage: always the order form\'s own dates (same source, many shop states)', async () => {
  const states = [
    [{}, []], [{}, queue(10)], [{}, queue(37)], [{ ready_by_lead_days: '9' }, queue(4)],
    [{ ready_by_weekly_capacity: '2' }, queue(5), ['2026-12-20', '2026-12-30']], [{}, [], ['2026-12-17', '2026-12-18', '2026-12-19']]
  ];
  for (const [settings, orders, blocked] of states) {
    reset(settings, orders, blocked);
    const full = await rb.forForm(fakeDb, T0);
    rb.clearCache();
    const page = await rb.forPage(fakeDb, T0);
    assert.equal(page.label, full.normal.label, JSON.stringify([settings, orders.length, blocked]));
    assert.equal(page.expressLabel, full.express.date < full.normal.date ? full.express.label : '', JSON.stringify([settings, orders.length, blocked]));
  }
});

test('forPage: only the two dates leave the service, never how many portraits are waiting or how many the artist finishes in a week', async () => {
  reset({ ready_by_weekly_capacity: '7' }, queue(23));
  const page = await rb.forPage(fakeDb, T0);
  assert.deepEqual(Object.keys(page).sort(), ['expressLabel', 'label']);
  assert.ok(!/23|"7"|active|capacity|busy/.test(JSON.stringify(page)));
});

test('forPage: switched off gives nothing; a database that fails gives nothing and never throws', async () => {
  reset({ ready_by_enabled: '0' }, queue(3));
  assert.equal(await rb.forPage(fakeDb, T0), null);
  const log = console.error; console.error = () => {};
  try { assert.equal(await rb.forPage({ getAllSettings: async () => { throw new Error('db down'); } }, T0), null); } finally { console.error = log; }
});

// ---------------------------------------------------------------- the two routes
test('GET /prices and the style page hand their view the date: the ordinary date, and no Express date in an empty shop', async () => {
  reset({}, []);
  assert.deepEqual((await pricesData()).readyNote, { label: labelPlus(2), expressLabel: '' });
  assert.deepEqual((await styleData()).readyNote, { label: labelPlus(2), expressLabel: '' });
});

test('every style page gets the date, not only one of them', async () => {
  reset({}, queue(10));
  const want = { label: labelPlus(9), expressLabel: labelPlus(2) };
  assert.deepEqual((await styleData('graphite-pencil-art')).readyNote, want);
  assert.deepEqual((await styleData('blood-art')).readyNote, want, 'a style with no price still gets the note; its page decides to leave the line out');
});

test('the order form, the Prices page and the style pages give the same date in a quiet week, a busy week and with blocked days', async () => {
  const shops = [[{}, []], [{}, queue(10)], [{}, queue(31)], [{ ready_by_lead_days: '6' }, queue(2), [plus(3), plus(4)]], [{ ready_by_weekly_capacity: '1' }, queue(3)]];
  for (const [settings, orders, blocked] of shops) {
    reset(settings, orders, blocked);
    const f = (await call('GET /order')).res.locals.readyBy;
    const want = { label: f.normal.label, expressLabel: f.express.date < f.normal.date ? f.express.label : '' };
    assert.deepEqual((await pricesData()).readyNote, want, JSON.stringify([settings, orders.length, blocked]));
    assert.deepEqual((await styleData()).readyNote, want, JSON.stringify([settings, orders.length, blocked]));
  }
});

test('switched off in Admin > Calendar: both pages still open, with no date at all', async () => {
  reset({ ready_by_enabled: '0' }, queue(5));
  const p = await call('GET /prices');
  assert.equal(p.rendered.view, 'prices');
  assert.equal(p.rendered.data.readyNote, null);
  const s = await call('GET /art/:slug', { params: { slug: 'graphite-pencil-art' } });
  assert.equal(s.rendered.view, 'art-style');
  assert.equal(s.rendered.data.readyNote, null);
});

test('a date that cannot be worked out never stops a page from opening', async () => {
  reset({}, queue(2));
  const getDB = fakeDb.getDB, log = console.error;
  fakeDb.getDB = async () => { throw new Error('count failed'); }; console.error = () => {};
  try {
    const p = await call('GET /prices');
    assert.equal(p.rendered.view, 'prices');
    assert.equal(p.rendered.data.readyNote, null);
    assert.ok(p.rendered.data.guide.styles.length >= 1, 'the prices are still there');
    const s = await call('GET /art/:slug', { params: { slug: 'graphite-pencil-art' } });
    assert.equal(s.rendered.view, 'art-style');
    assert.equal(s.rendered.data.readyNote, null);
    assert.equal(s.rendered.data.fromPrice, 1000, 'the style page itself is untouched');
  } finally { fakeDb.getDB = getDB; console.error = log; }
});

test('a change in Admin > Calendar shows on both pages straight away', async () => {
  reset({}, []);
  assert.equal((await pricesData()).readyNote.label, labelPlus(2));
  const r = await call('POST /admin/calendar/lead-time', { session: ADMIN, body: { enabled: '1', lead_days: '6', weekly_capacity: '10' } });
  assert.match(r.redirected, /^\/admin\/calendar\?msg=Saved/);
  assert.equal((await pricesData()).readyNote.label, labelPlus(6));
  assert.equal((await styleData()).readyNote.label, labelPlus(6));
  await call('POST /admin/calendar/lead-time', { session: ADMIN, body: { enabled: '0', lead_days: '6', weekly_capacity: '10' } });
  assert.equal((await pricesData()).readyNote, null);
  assert.equal((await styleData()).readyNote, null);
});

test('the route file asks for the date in both pages, from the shared helper (no second way of working it out)', () => {
  const src = read('routes/public.js');
  assert.equal(countOf(src, /readyBy\.forPage\(db\)/g), 2);
  assert.equal(countOf(src, /readyBy\.estimate|readyBy\.forForm/g), 0);
  assert.match(src, /res\.render\('prices', \{ guide: [^\n]*, readyNote \}\)/);
  assert.match(src, /priced, fromPrice, readyNote,/);
});

// ---------------------------------------------------------------- the pages themselves (the real templates, rendered)
// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %>, <%# comment %>, and include() that reads the real partial files.
// The site header, footer, breadcrumbs and the big partials are replaced by a marker comment.
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderEjs(src, locals) {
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
const STUBBED = /^partials\/(?:header|footer|breadcrumbs|size-visual|portfolio-grid|learn-card)$/;
function renderView(view, locals) {
  const all = Object.assign({ pageTitle: '', pageDescription: '', pageImage: '', crumbs: null, active: '', inr, cld: (u) => u, safeJson: (v) => JSON.stringify(v) }, locals);
  all.locals = all;
  all.include = (name, data) => (STUBBED.test(name) ? '<!--' + name + '-->' : renderEjs(read('views/' + name + '.ejs'), Object.assign({}, all, data || {})));
  return renderEjs(read('views/' + view + '.ejs'), all);
}

const SETTINGS = { site_name: 'KKA' };
const STYLE = { name: 'Graphite Pencil Art', slug: 'graphite-pencil-art', description: 'Fine lines.', image: '' };
const PRICED = [{ size: 'A4', price: 1000 }, { size: 'A3', price: 2000 }];
const styleLocals = (over) => Object.assign({ settings: SETTINGS, style: STYLE, priced: PRICED, fromPrice: 1000, cards: [], totalCards: 0, others: [], steps: [], orderHref: '/order?art_type=Graphite%20Pencil%20Art', faqs: [], giftLinks: [] }, over);
const stylePage = (over) => renderView('art-style', styleLocals(over));
const guide = () => priceGuide.build({ artTypes: ['Graphite Pencil Art'], services: [{ title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: new Date('2026-01-01') }], sizes: ['A4'], cfg: pricing.normalizeConfig({}) }, slugify);
const pricesPage = (over) => renderView('prices', Object.assign({ settings: SETTINGS, guide: guide() }, over));
const ORDINARY = { label: 'Tue 23 Dec', expressLabel: '' };
const WITH_EXPRESS = { label: 'Tue 30 Dec', expressLabel: 'Sun 21 Dec' };
const STYLE_LINE = (p) => (p.match(/<p class="as-ready">[\s\S]*?<\/p>/) || [''])[0];
const PRICES_LINE = (p) => (p.match(/<p class="pg-ready">[\s\S]*?<\/p>/) || [''])[0];

test('style page: the line sits under "Prices start at" in the top of the page, in plain words with the date in bold', () => {
  const html = stylePage({ readyNote: ORDINARY });
  assert.equal(STYLE_LINE(html), '<p class="as-ready">Order today and it is ready to ship by about <b>Tue 23 Dec</b>.</p>');
  assert.ok(html.indexOf('<p class="as-from">') < html.indexOf('<p class="as-ready">'), 'after the from price');
  assert.ok(html.indexOf('<p class="as-ready">') < html.indexOf('<div class="as-actions">'), 'before the Order button, so it is seen without scrolling');
  assert.ok(html.indexOf('<p class="as-ready">') < html.indexOf('Sizes and prices'), 'in the top part, not under the prices');
  assert.equal(countOf(html, /<p class="as-ready"/g), 1);
});

test('style page: the Express date is added only when there is one', () => {
  assert.equal(STYLE_LINE(stylePage({ readyNote: WITH_EXPRESS })),
    '<p class="as-ready">Order today and it is ready to ship by about <b>Tue 30 Dec</b>. With Express priority: <b>Sun 21 Dec</b>.</p>');
  assert.doesNotMatch(STYLE_LINE(stylePage({ readyNote: ORDINARY })), /Express/);
});

test('style page: no date (switched off, or not given) means no line and nothing else changes', () => {
  const plain = stylePage({});
  for (const note of [null, undefined]) {
    const html = stylePage({ readyNote: note });
    assert.equal(countOf(html, /<p class="as-ready"/g), 0);
    assert.doesNotMatch(html, /ready to ship/);
    assert.equal(html, plain, 'the page is the same as one that was never given a date');
  }
  const withDate = stylePage({ readyNote: ORDINARY });
  const flat = (h) => h.replace(/\s+/g, ' ');
  assert.equal(flat(withDate).replace(flat(STYLE_LINE(withDate)) + ' ', ''), flat(plain), 'the line is the only difference');
});

test('style page: a style with no price yet gets no date (its order is quoted, so the date comes with the price)', () => {
  const html = stylePage({ readyNote: ORDINARY, priced: [], fromPrice: 0 });
  assert.equal(countOf(html, /<p class="as-ready"/g), 0);
  assert.doesNotMatch(html, /ready to ship/);
  assert.equal(countOf(html, /<p class="as-from"/g), 0);
});

test('Prices page: the line sits under the one about what the prices are for, above the table', () => {
  const html = pricesPage({ readyNote: ORDINARY });
  assert.equal(PRICES_LINE(html), '<p class="pg-ready">Order today and it is ready to ship by about <b>Tue 23 Dec</b>.</p>');
  assert.ok(html.indexOf('<p class="pg-lead">') < html.indexOf('<p class="pg-ready">') && html.indexOf('<p class="pg-ready">') < html.indexOf('<table'));
  assert.equal(countOf(html, /<p class="pg-ready"/g), 1);
  assert.equal(PRICES_LINE(pricesPage({ readyNote: WITH_EXPRESS })),
    '<p class="pg-ready">Order today and it is ready to ship by about <b>Tue 30 Dec</b>. With Express priority: <b>Sun 21 Dec</b>.</p>');
});

test('Prices page: no date means no line; and with no prices at all there is no date either (nothing to be ready)', () => {
  const plain = pricesPage({});
  for (const note of [null, undefined]) {
    const html = pricesPage({ readyNote: note });
    assert.equal(countOf(html, /<p class="pg-ready"/g), 0);
    assert.equal(html, plain);
  }
  const empty = pricesPage({ readyNote: ORDINARY, guide: priceGuide.build({ artTypes: ['Graphite Pencil Art'], services: [], sizes: ['A4'], cfg: pricing.normalizeConfig({}) }, slugify) });
  assert.equal(countOf(empty, /<p class="pg-ready"/g), 0);
  assert.match(empty, /Our price list is being updated/);
});

test('both pages: a date is only ever shown as text (never as code)', () => {
  const bad = { label: '<script>alert(1)</script>', expressLabel: '"><img src=x onerror=alert(2)>' };
  for (const html of [stylePage({ readyNote: bad }), pricesPage({ readyNote: bad })]) {
    assert.ok(!html.includes('<script>alert(1)'));
    assert.ok(!html.includes('<img src=x'));
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  }
});

test('both pages: the new line only uses the site\'s colours, so it reads well in light and dark', () => {
  for (const [file, cls] of [['views/art-style.ejs', 'as-ready'], ['views/prices.ejs', 'pg-ready']]) {
    const rule = (read(file).match(new RegExp('\\.' + cls + ' \\{[^}]*\\}')) || [''])[0];
    assert.ok(rule, cls + ' has a style');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rule), cls + ' has no fixed colour');
    assert.ok(!/:\s*(white|black)\b/.test(rule), cls + ' has no named colour');
    assert.ok(!/(^|[^-])\bcolor:(?!\s*var\()/.test(rule), cls + ' colour comes from a site variable');
  }
});

test('both pages: a date is never split over two lines ("Mon" at the end of one line and "4 Jan" at the start of the next)', () => {
  assert.match(read('views/art-style.ejs'), /\.as-ready b \{ white-space: nowrap; \}/);
  assert.match(read('views/prices.ejs'), /\.pg-ready b \{ white-space: nowrap; \}/);
});

// EJS silently drops a stray "%>" in plain text, so tags must strictly alternate.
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
test('the changed templates are well formed', () => {
  ['views/art-style.ejs', 'views/prices.ejs', 'views/admin/calendar.ejs', 'views/admin/partials/page-help.ejs'].forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
});

// ---------------------------------------------------------------- the owner is told
test('Admin > Calendar and its help say where the date shows', () => {
  assert.match(read('views/admin/calendar.ejs'), /The same date is shown on your Prices page and on each art style page\./);
  assert.match(read('views/admin/partials/page-help.ejs'), /already being made\. The same date is shown on your Prices page and on each art style page\./);
});

test('the order form still words its own date the same way (it is the pattern the new line follows)', () => {
  assert.match(read('views/order.ejs'), /Ready to ship by about <%= _rb\.normal\.label %>\./);
});
