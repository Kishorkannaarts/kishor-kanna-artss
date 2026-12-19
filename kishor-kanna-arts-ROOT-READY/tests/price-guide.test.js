// The Prices page (/prices): every art style and size in one table, and what a frame, more people, express priority and delivery add.
//  - Nothing on the page is typed in or worked out a second way. The art prices are read with the order form's own functions and the add-ons
//    and delivery come out of the order form's own calculator (services/price-guide.js), so the page can never show a number the order form does not.
//  - A style or size with no price is left out. With no prices at all the page says so. It never fails for lack of prices.
//  - It opens from the "More" menu (added on its own until the admin saves the menu in Site Layout), the footer, the art style pages,
//    the How It Works page and the sitemap.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/admin/core', 'routes/admin/content']);
const { mongo, call, ADMIN } = H;
const fakeDb = require('../db');                       // the harness's stand-in database (the routes use this very object)
const pricing = require('../services/pricing');
const guideSvc = require('../services/price-guide');
const { slugify } = require('../services/helpers');
const { inr } = require('../services/money');
const lc = require('../layout-config');
const core = pricing.core;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const countOf = (html, re) => (html.match(re) || []).length;

const ARTS = ['Graphite Pencil Art', 'Charcoal Art', 'Blood Art', 'Watercolour Art'];
const SIZES = ['A5', 'A4', 'A3', 'A2', 'Custom'];
fakeDb.getArtTypes = async () => ARTS;
fakeDb.getSizes = async () => SIZES;

let sv = 0;
// A saved price list entry (the shape getAllServices() hands out).
const service = (title, prices, extra) => Object.assign({ _id: 'cccccccccccccccccccc' + String(1000 + (++sv)), title, prices, created_at: new Date(Date.UTC(2026, 0, 1, 0, sv)) }, extra || {});
const DEFAULT_CFG = pricing.normalizeConfig({});
const build = (over) => guideSvc.build(Object.assign({ artTypes: ARTS, services: [], sizes: SIZES, cfg: DEFAULT_CFG }, over), slugify);
const pricesPage = async () => (await call('GET /prices')).rendered;
const PRICE_LIST = () => [
  { _id: 's1', title: 'Graphite Pencil Art', prices: { A5: '1500', A4: '2500', A3: '4000' }, created_at: new Date('2026-01-01') },
  { _id: 's2', title: 'charcoal art ', prices: { A4: '3000', A2: '5200' }, created_at: new Date('2026-01-02') }       // another way of writing the style's name: the same style
];

// ---------------------------------------------------------------- the table (services/price-guide.js)
test('the table: a row for each style that has a price, a column for each size that has a price, in the order of the admin lists (0 = no price for that size)', () => {
  const g = build({ services: [service('Graphite Pencil Art', { A5: '1500', A4: '2500', A3: '4000' }), service('Charcoal Art', { A4: '3000' }), service('Watercolour Art', {})] });
  assert.deepEqual(g.sizes, ['A5', 'A4', 'A3'], 'nobody has an A2 price, and Custom never has one');
  assert.deepEqual(g.styles.map((s) => s.name), ['Graphite Pencil Art', 'Charcoal Art'], 'Blood Art has no price list entry and Watercolour Art has no prices');
  assert.deepEqual(g.styles.map((s) => s.prices), [[1500, 2500, 4000], [0, 3000, 0]]);
  assert.deepEqual(g.styles.map((s) => s.slug), ['graphite-pencil-art', 'charcoal-art'], 'the address of each style page');
  assert.equal(g.fromPrice, 1500);
});

test('the table: styles and sizes come in the order set in Admin (not alphabetical, not by price)', () => {
  const services = [service('Charcoal Art', { A4: '3000', A3: '1000' }), service('Graphite Pencil Art', { A3: '500', A5: '100' })];
  const g = build({ services, artTypes: ['Graphite Pencil Art', 'Charcoal Art'], sizes: ['A3', 'A5', 'A4'] });
  assert.deepEqual(g.sizes, ['A3', 'A5', 'A4']);
  assert.deepEqual(g.styles.map((s) => s.name), ['Graphite Pencil Art', 'Charcoal Art']);
  assert.deepEqual(g.styles.map((s) => s.prices), [[500, 100, 0], [1000, 0, 3000]]);
  const flipped = build({ services, artTypes: ['Charcoal Art', 'Graphite Pencil Art'], sizes: ['A4', 'A5', 'A3'] });
  assert.deepEqual(flipped.sizes, ['A4', 'A5', 'A3']);
  assert.deepEqual(flipped.styles.map((s) => s.name), ['Charcoal Art', 'Graphite Pencil Art']);
});

test('the table: every price is exactly what the order form charges for that style and size (1 person, no frame), however the price was saved', () => {
  const services = [
    service('Graphite Pencil Art', { A5: '1,500', A4: 2500, A3: '₹ 4,000' }),             // typed with commas, a number, typed with the rupee sign
    service('Charcoal Art', { a4: '3000', A2: '1299.5' }),                                // a size written in another case; a price with paise (rounded as the order form rounds it)
    Object.assign(service('Blood Art', {}), { price_a4: '1800', price_a2: 2600 }),        // saved the old way: one field per size
    service('Watercolour Art', { A4: '0', A3: '', A2: 'ask us' })                         // not prices
  ];
  const g = build({ services });
  ARTS.forEach((art) => SIZES.forEach((size) => {
    const q = pricing.quote({ services, artType: art, size, subjects: '1', frame: 'No Frame', country: '' }, DEFAULT_CFG);
    const row = g.styles.find((s) => s.name === art);
    const col = g.sizes.indexOf(size);
    assert.equal(row && col !== -1 ? row.prices[col] : 0, q.priceKnown ? q.basePrice : 0, art + ' ' + size);
  }));
  assert.deepEqual(g.sizes, ['A5', 'A4', 'A3', 'A2']);
  assert.deepEqual(g.styles.map((s) => [s.name, s.prices]), [['Graphite Pencil Art', [1500, 2500, 4000, 0]], ['Charcoal Art', [0, 3000, 0, 1300]], ['Blood Art', [0, 1800, 0, 2600]]]);
});

test('the table: a price of 0, a blank or words is not a price, so a style with only those has no row', () => {
  const g = build({ services: [service('Watercolour Art', { A4: '0', A3: '', A2: 'ask us', A5: '   ' }), service('Charcoal Art', { A4: 'free' })] });
  assert.deepEqual(g.styles, []);
  assert.deepEqual(g.sizes, []);
  assert.equal(g.fromPrice, 0);
});

test('the table: the cheapest price is the "from" price, wherever it is', () => {
  const g = build({ services: [service('Graphite Pencil Art', { A4: '2500', A3: '4000' }), service('Charcoal Art', { A4: '900', A3: '3000' }), service('Blood Art', { A5: '1200' })] });
  assert.equal(g.fromPrice, 900);
});

test('the table: a style or size written twice (capitals, spaces) is one row or column; empty and odd entries in the lists are ignored; nothing throws', () => {
  const services = [service('Charcoal Art', { A4: '3000', A3: '2000' })];
  const g = build({ services, artTypes: ['Charcoal Art', ' charcoal art ', 'CHARCOAL ART', '', '   ', null, undefined, 5, {}, ['Charcoal Art']], sizes: ['A4', 'a4 ', ' A4', 'A3', '', null, 7, {}] });
  assert.deepEqual(g.styles.map((s) => s.name), ['Charcoal Art'], 'the first spelling is kept');
  assert.deepEqual(g.sizes, ['A4', 'A3']);
  assert.deepEqual(g.styles[0].prices, [3000, 2000]);
  [undefined, null, 'text', 5, {}, true].forEach((x) => {
    const none = build({ artTypes: x, sizes: x, services: x });
    assert.deepEqual(none.styles, [], 'for ' + JSON.stringify(x));
    assert.deepEqual(none.sizes, []);
    assert.equal(none.fromPrice, 0);
    assert.deepEqual(build({ services: x }).styles, [], 'a price list that is not a list gives no prices');
  });
});

test('the table: the first spelling in the lists is what shows (and is what the order link carries), even when the price list spells the name differently', () => {
  const g = build({ services: [service('charcoal ART', { A4: '3000' })], artTypes: [' Charcoal Art'], sizes: ['A4'] });
  assert.deepEqual(g.styles.map((s) => s.name), [' Charcoal Art']);
  assert.deepEqual(g.styles[0].prices, [3000]);
});

// ---------------------------------------------------------------- the add-ons and delivery (the order form's own calculator)
test('add-ons: the standard settings are a frame at +499, 2 people +35%, 3+ people +65%, express +499 and no custom fee, the same numbers the calculator adds', () => {
  const g = build();
  assert.deepEqual(g.frame, { price: 499 });
  assert.deepEqual(g.people, [{ label: '2 people / couple', more: 35 }, { label: '3+ people / family', more: 65 }]);
  assert.equal(g.customFee, 0);
  assert.equal(g.expressFee, 499);
  const pub = pricing.publicConfig(DEFAULT_CFG);
  const calc = (o) => core.calculate(Object.assign({ basePrice: 2000, subjects: '1', frame: 'No Frame', country: 'India' }, o), pub);
  assert.equal(calc({ frame: 'With Frame' }).framePrice, g.frame.price);
  assert.equal(calc({ subjects: '2' }).subjectsExtra, 2000 * g.people[0].more / 100);
  assert.equal(calc({ subjects: '3' }).subjectsExtra, 2000 * g.people[1].more / 100);
  assert.equal(calc({ express: true }).expressFee, g.expressFee);
  assert.equal(calc({ customRequirements: true }).customFee, g.customFee);
});

test('add-ons: they follow the admin settings (a frame switched off is not offered, a free frame or express is 0, people at the same price are 0%, a custom fee shows when set)', () => {
  const cfg = pricing.normalizeConfig({ frame: { enabled: false, price: 700 }, subjects: { '2': 1, '3': 1.5 }, customFee: 150, expressFee: 0 });
  const g = build({ cfg });
  assert.equal(g.frame, null);
  assert.deepEqual(g.people.map((p) => p.more), [0, 50]);
  assert.equal(g.customFee, 150);
  assert.equal(g.expressFee, 0);
  assert.deepEqual(build({ cfg: pricing.normalizeConfig({ frame: { enabled: true, price: 0 } }) }).frame, { price: 0 });
  const other = build({ cfg: pricing.normalizeConfig({ frame: { enabled: true, price: 1250 }, subjects: { '2': 1.2, '3': 2 }, customFee: 99, expressFee: 1000 }) });
  assert.deepEqual(other.frame, { price: 1250 });
  assert.deepEqual(other.people.map((p) => p.more), [20, 100]);
  assert.equal(other.customFee, 99);
  assert.equal(other.expressFee, 1000);
});

test('add-ons: the people labels are the order form\'s own words, and only 2 and 3+ people are listed (1 person is the price in the table)', () => {
  const m = /\[\['1','1 person'\],\['2','([^']+)'\],\['3','([^']+)'\],\['4','4 people'\]\]/.exec(read('views/order.ejs'));
  assert.ok(m, 'the order form list was found');
  assert.deepEqual(guideSvc.PEOPLE.map((p) => p[1]), [m[1], m[2]]);
  assert.deepEqual(guideSvc.PEOPLE.map((p) => p[0]), ['2', '3']);
});

test('delivery: each group of countries with its charge in the admin\'s order, then the rest of the world; a group with no countries is not shown; every charge is what the calculator gives', () => {
  const cfg = pricing.normalizeConfig({
    zones: [{ name: 'India', charge: 150, countries: ['India'] }, { name: 'Nobody here', charge: 5, countries: [] }, { name: 'Gulf', charge: 900, countries: ['United Arab Emirates', 'Qatar'] }, { name: 'Close by', charge: 0, countries: ['Nepal'] }],
    rest: { name: 'Everywhere else', charge: 2000 }
  });
  const g = build({ cfg });
  assert.deepEqual(g.delivery.map((z) => [z.name, z.charge]), [['India', 150], ['Gulf', 900], ['Close by', 0]]);
  assert.deepEqual(g.delivery[1].countries, ['United Arab Emirates', 'Qatar']);
  assert.deepEqual(g.rest, { name: 'Everywhere else', charge: 2000 });
  const pub = pricing.publicConfig(cfg);
  g.delivery.forEach((z) => z.countries.forEach((c) => { assert.equal(core.shippingFor(pub, c).charge, z.charge, c); assert.equal(core.shippingFor(pub, c).zone, z.name, c); }));
  assert.equal(core.shippingFor(pub, 'Japan').charge, g.rest.charge);
  assert.equal(core.shippingFor(pub, 'Japan').zone, g.rest.name);
  const standard = build();
  assert.deepEqual(standard.delivery.map((z) => [z.name, z.charge]), DEFAULT_CFG.zones.map((z) => [z.name, z.charge]));
  assert.deepEqual(standard.rest, { name: 'Rest of the world', charge: 2000 });
});

test('delivery: the countries handed back are a copy, so changing them cannot change the settings', () => {
  const cfg = pricing.normalizeConfig({});
  const g = build({ cfg });
  const before = cfg.zones[0].countries.slice();
  g.delivery[0].countries.push('Nowhere');
  g.delivery[0].countries.length = 0;
  assert.deepEqual(cfg.zones[0].countries, before);
});

// ---------------------------------------------------------------- the route
test('/prices: the table is built from the price list in Admin (the same list the style pages and the order form use)', async () => {
  mongo.reset();
  mongo.seed('services', PRICE_LIST());
  const r = await pricesPage();
  assert.equal(r.view, 'prices');
  const g = r.data.guide;
  assert.deepEqual(g.sizes, ['A5', 'A4', 'A3', 'A2']);
  assert.deepEqual(g.styles.map((s) => [s.name, s.slug, s.prices]), [['Graphite Pencil Art', 'graphite-pencil-art', [1500, 2500, 4000, 0]], ['Charcoal Art', 'charcoal-art', [0, 3000, 0, 5200]]]);
  assert.equal(g.fromPrice, 1500);
});

test('/prices and each style page show the same prices (nothing is stored on the side)', async () => {
  mongo.reset();
  mongo.seed('services', PRICE_LIST());
  const g = (await pricesPage()).data.guide;
  assert.equal(g.styles.length, 2);
  for (const st of g.styles) {
    const page = (await call('GET /art/:slug', { params: { slug: st.slug } })).rendered.data;
    const fromTable = st.prices.map((p, i) => [g.sizes[i], p]).filter(([, p]) => p > 0);
    assert.deepEqual(page.priced.map((p) => [p.size, p.price]), fromTable, st.name);
    assert.equal(page.fromPrice, Math.min.apply(null, fromTable.map(([, p]) => p)), st.name);
  }
});

test('/prices: a changed price, a new price and a changed frame price show straight away', async () => {
  mongo.reset();
  mongo.seed('services', PRICE_LIST());
  assert.deepEqual((await pricesPage()).data.guide.styles[0].prices, [1500, 2500, 4000, 0]);
  mongo.reset();
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A5: '1600', A4: '2500', A3: '4000', A2: '6500' }, created_at: new Date('2026-01-01') }]);
  await mongo.db.setSetting('pricing_config', JSON.stringify({ frame: { enabled: true, price: 650 }, expressFee: 700 }));
  const g = (await pricesPage()).data.guide;
  assert.deepEqual(g.styles.map((s) => s.prices), [[1600, 2500, 4000, 6500]]);
  assert.equal(g.fromPrice, 1600);
  assert.deepEqual(g.frame, { price: 650 });
  assert.equal(g.expressFee, 700);
  await mongo.db.setSetting('pricing_config', JSON.stringify({ frame: { enabled: false } }));
  assert.equal((await pricesPage()).data.guide.frame, null);
});

test('/prices: with no prices set it still opens (no table), and the add-ons and delivery are still there', async () => {
  mongo.reset();
  const r = await pricesPage();
  assert.equal(r.view, 'prices');
  const g = r.data.guide;
  assert.deepEqual(g.styles, []);
  assert.deepEqual(g.sizes, []);
  assert.equal(g.fromPrice, 0);
  assert.deepEqual(g.frame, { price: 499 });
  assert.equal(g.delivery.length, 3);
});

test('the sitemap lists the Prices page', async () => {
  const xml = (await call('GET /sitemap.xml')).sent;
  assert.match(xml, /<url><loc>https:\/\/shop\.test\/prices<\/loc><lastmod>\d{4}-\d\d-\d\d<\/lastmod><changefreq>weekly<\/changefreq><priority>0\.7<\/priority><\/url>/);
});

test('the route file has one /prices page, read only (nothing can be sent to it)', () => {
  const src = read('routes/public.js');
  assert.equal(countOf(src, /app\.get\('\/prices'/g), 1);
  assert.ok(!/app\.(post|put|delete|patch)\('\/prices/.test(src));
});

// ---------------------------------------------------------------- the page itself (the real template, rendered)
// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %>, <%# comment %>, and include() that reads the real partial files.
// The site header, footer and breadcrumbs need the whole site around them, so those are replaced by a marker comment.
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
const STUBBED = /^partials\/(?:header|footer|breadcrumbs)$/;
function renderView(view, locals) {
  const all = Object.assign({ pageTitle: '', pageDescription: '', crumbs: null, active: '', inr, safeJson: (v) => JSON.stringify(v) }, locals);
  all.locals = all;
  all.include = (name, data) => (STUBBED.test(name) ? '<!--' + name + '-->' : renderEjs(read('views/' + name + '.ejs'), Object.assign({}, all, data || {})));
  return { html: renderEjs(read('views/' + view + '.ejs'), all), vars: all };
}
const draw = (guide, settings) => renderView('prices', { guide, settings: Object.assign({ site_name: 'KKA' }, settings || {}) });
const STANDARD = () => build({ services: [service('Graphite Pencil Art', { A5: '1500', A4: '2500', A3: '125000' }), service('Charcoal Art', { A4: '3000' })] });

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

test('the page: the title and description (with the from price), which can be changed in Admin > SEO', () => {
  const { vars } = draw(STANDARD());
  assert.equal(vars.pageTitle, 'Prices');
  assert.equal(vars.pageDescription, 'Prices for every art style and size at KKA, from ₹1,500, plus what a frame, extra people and delivery cost.');
  const own = draw(STANDARD(), { seo_prices_title: 'Portrait prices', seo_prices_description: 'Own words.' }).vars;
  assert.equal(own.pageTitle, 'Portrait prices');
  assert.equal(own.pageDescription, 'Own words.');
  const none = draw(build()).vars;
  assert.equal(none.pageDescription, 'Prices for every art style and size at KKA, plus what a frame, extra people and delivery cost.', 'no "from" when there is no price');
});

test('the page: the header and breadcrumbs come first and the footer last, with the title and the plain line about what the prices are for', () => {
  const { html, vars } = draw(STANDARD());
  assert.ok(html.indexOf('<!--partials/header-->') < html.indexOf('<h1') && html.indexOf('<h1') < html.indexOf('<!--partials/footer-->'));
  assert.ok(html.indexOf('<!--partials/breadcrumbs-->') < html.indexOf('<h1'));
  assert.deepEqual(vars.crumbs, [{ name: 'Home', url: '/' }, { name: 'Prices' }]);
  assert.match(html, /<h1 class="section-title"[^>]*>Prices<\/h1>\s*<p class="pg-lead">Prices are for 1 person, without a frame, before delivery\. Choose a price to start your order with that style and size picked\.<\/p>/);
  assert.equal(countOf(html, /<h1/g), 1);
});

test('the page: a column for each size and a row for each style; the style name opens its page and each price opens the order form with that style and size picked', () => {
  const { html } = draw(STANDARD());
  assert.match(html, /<thead>\s*<tr>\s*<th scope="col">Art style<\/th>\s*<th scope="col">A5<\/th><th scope="col">A4<\/th><th scope="col">A3<\/th>\s*<\/tr>\s*<\/thead>/);
  assert.match(html, /<caption class="pg-sr">Price of each art style and size, for 1 person, without a frame, before delivery<\/caption>/);
  const rows = html.match(/<tr>\s*<th scope="row">[\s\S]*?<\/tr>/g);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /<th scope="row"><a href="\/art\/graphite-pencil-art">Graphite Pencil Art<\/a><\/th>/);
  assert.match(rows[0], /<td data-label="A5"><a href="\/order\?art_type=Graphite%20Pencil%20Art&amp;size=A5" aria-label="Order Graphite Pencil Art, size A5, ₹1,500">₹1,500<\/a><\/td>/);
  assert.match(rows[0], /<td data-label="A3"><a href="\/order\?art_type=Graphite%20Pencil%20Art&amp;size=A3" aria-label="Order Graphite Pencil Art, size A3, ₹1,25,000">₹1,25,000<\/a><\/td>/, 'Indian digit grouping, as on the order form');
  assert.match(rows[1], /<th scope="row"><a href="\/art\/charcoal-art">Charcoal Art<\/a><\/th>/);
  assert.match(rows[1], /<td class="pg-na" data-label="A5"><span aria-hidden="true">&mdash;<\/span><span class="pg-sr">Not available<\/span><\/td>/);
  assert.match(rows[1], /<td data-label="A4"><a href="\/order\?art_type=Charcoal%20Art&amp;size=A4" aria-label="Order Charcoal Art, size A4, ₹3,000">₹3,000<\/a><\/td>/);
  assert.equal(countOf(html, /<td data-label=/g), 4);
  assert.equal(countOf(html, /<td class="pg-na"/g), 2);
  rows.forEach((r) => assert.equal(countOf(r, /<td /g), 3, 'a cell for every size in every row'));
});

test('the page: even the smallest price (1 rupee) shows as a price, and a price of 0 does not', () => {
  const html = draw(build({ artTypes: ['Charcoal Art', 'Blood Art'], sizes: ['A4', 'A3'], services: [service('Charcoal Art', { A4: '1', A3: '0' }), service('Blood Art', { A4: '2', A3: '5' })] })).html;
  assert.match(html, /<td data-label="A4"><a href="\/order\?art_type=Charcoal%20Art&amp;size=A4" aria-label="Order Charcoal Art, size A4, ₹1">₹1<\/a><\/td>/);
  assert.match(html, /<td class="pg-na" data-label="A3">/);
});

test('the page: the table says how many size boxes fit in a row on a phone (the number of sizes, at most 4)', () => {
  const many = ['A6', 'A5', 'A4', 'A3', 'A2', 'A1'];
  const prices = {}; many.forEach((s) => { prices[s] = '100'; });
  [[1, 'pg-n1'], [2, 'pg-n2'], [3, 'pg-n3'], [4, 'pg-n4'], [5, 'pg-n4'], [6, 'pg-n4']].forEach(([n, cls]) => {
    const g = build({ services: [service('Charcoal Art', prices)], artTypes: ['Charcoal Art'], sizes: many.slice(0, n) });
    assert.ok(draw(g).html.includes('<table class="pg-table ' + cls + '">'), n + ' sizes');
  });
});

test('the page: names are plain text (a style called <b>X</b> & "Y" shows as written, in the words, the link text and the address)', () => {
  const art = '<b>X</b> & "Y"';
  const g = build({ artTypes: [art], sizes: ['A4'], services: [service(art, { A4: '1200' })] });
  const { html } = draw(g);
  assert.ok(!html.includes('<b>X</b>'));
  assert.ok(html.includes('&lt;b&gt;X&lt;/b&gt; &amp; &quot;Y&quot;</a></th>'));
  assert.ok(html.includes('aria-label="Order &lt;b&gt;X&lt;/b&gt; &amp; &quot;Y&quot;, size A4, ₹1,200"'));
  assert.ok(html.includes('art_type=%3Cb%3EX%3C%2Fb%3E%20%26%20%22Y%22&amp;size=A4'));
  assert.match(html, /<a href="\/art\/[a-z0-9-]*">/);
  const size = '<i>A4</i>';
  const g2 = build({ artTypes: ['Charcoal Art'], sizes: [size], services: [service('Charcoal Art', { [size]: '100' })] });
  const h2 = draw(g2).html;
  assert.ok(!h2.includes('<i>A4</i>'));
  assert.ok(h2.includes('<th scope="col">&lt;i&gt;A4&lt;/i&gt;</th>'));
  assert.ok(h2.includes('size=%3Ci%3EA4%3C%2Fi%3E"'));
});

test('the page: add-ons list the frame, 2 people, 3+ people and express priority, and custom requirements only when there is a fee', () => {
  const html = draw(STANDARD()).html;
  assert.match(html, /<h2 class="pg-h2">Add-ons<\/h2>\s*<ul class="pg-list">\s*<li><span>Frame<\/span><b>\+₹499<\/b><\/li>\s*<li><span>2 people \/ couple<\/span><b>\+35%<\/b><\/li>\s*<li><span>3\+ people \/ family<\/span><b>\+65%<\/b><\/li>\s*<li><span>Express priority<\/span><b>\+₹499<\/b><\/li>\s*<\/ul>/);
  assert.match(html, /<p class="pg-note">Added to the price of your style and size\. You always see your full total before you pay\.<\/p>/);
  assert.ok(!html.includes('Custom requirements'));
  const withFee = draw(build({ cfg: pricing.normalizeConfig({ customFee: 1250 }) })).html;
  assert.match(withFee, /<li><span>3\+ people \/ family<\/span><b>\+65%<\/b><\/li>\s*<li><span>Custom requirements<\/span><b>\+₹1,250<\/b><\/li>\s*<li><span>Express priority<\/span>/);
});

test('the page: a free frame or free express reads "No extra charge", people at the same price read "Same price", and a frame that is switched off is not listed', () => {
  const free = draw(build({ cfg: pricing.normalizeConfig({ frame: { enabled: true, price: 0 }, subjects: { '2': 1, '3': 1 }, expressFee: 0 }) })).html;
  assert.ok(free.includes('<li><span>Frame</span><b>No extra charge</b></li>'));
  assert.ok(free.includes('<li><span>2 people / couple</span><b>Same price</b></li>'));
  assert.ok(free.includes('<li><span>3+ people / family</span><b>Same price</b></li>'));
  assert.ok(free.includes('<li><span>Express priority</span><b>No extra charge</b></li>'));
  const off = draw(build({ cfg: pricing.normalizeConfig({ frame: { enabled: false } }) })).html;
  assert.ok(!off.includes('<li><span>Frame</span>'));
  assert.ok(off.includes('<li><span>2 people / couple</span>'));
});

test('the page: delivery lists each group with its charge, then the rest of the world; a charge of 0 reads Free; the countries open under "Which countries are in each group?"', () => {
  const cfg = pricing.normalizeConfig({ zones: [{ name: 'India', charge: 150, countries: ['India'] }, { name: 'Close by', charge: 0, countries: ['Nepal', 'Bhutan'] }], rest: { name: 'Everywhere else', charge: 2000 } });
  const html = draw(build({ cfg })).html;
  assert.match(html, /<h2 class="pg-h2">Delivery<\/h2>\s*<ul class="pg-list">\s*<li><span>India<\/span><b>₹150<\/b><\/li>\s*<li><span>Close by<\/span><b>Free<\/b><\/li>\s*<li><span>Everywhere else<\/span><b>₹2,000<\/b><\/li>\s*<\/ul>/);
  assert.match(html, /<details class="pg-more">\s*<summary>Which countries are in each group\?<\/summary>\s*<dl>\s*<dt>India<\/dt><dd>India<\/dd><dt>Close by<\/dt><dd>Nepal, Bhutan<\/dd>\s*<dt>Everywhere else<\/dt><dd>Every other country<\/dd>\s*<\/dl>\s*<\/details>/);
  assert.match(html, /<p class="pg-note">Your delivery charge is shown on the order form before you pay\. See our <a href="\/shipping-policy">shipping policy<\/a>\.<\/p>/);
  const bare = draw(build({ cfg: pricing.normalizeConfig({ zones: [], rest: { name: 'Rest of the world', charge: 0 } }) })).html;
  assert.ok(bare.includes('<li><span>Rest of the world</span><b>Free</b></li>'));
  assert.ok(!bare.includes('<details'), 'no list of countries when there are no groups');
});

test('the page: with no prices there is no table, only a friendly line; the add-ons, delivery and buttons are still there', () => {
  const { html } = draw(build());
  assert.ok(!html.includes('<table'));
  assert.ok(html.includes('<p class="pg-lead">Our price list is being updated. Tell us what you would like and we will send you a price.</p>'));
  assert.ok(!html.includes('Prices are for 1 person'));
  assert.ok(html.includes('<h2 class="pg-h2">Add-ons</h2>') && html.includes('<h2 class="pg-h2">Delivery</h2>'));
  assert.match(html, /<a class="btn btn-primary" href="\/order">Start your order<\/a>/);
});

test('the page: two buttons at the end: start an order, or ask for a custom size', () => {
  const { html } = draw(STANDARD());
  assert.match(html, /<p class="pg-cta">\s*<a class="btn btn-primary" href="\/order">Start your order<\/a>\s*<a class="btn btn-outline" href="\/custom-artwork">Ask for a custom size<\/a>\s*<\/p>/);
  assert.ok(html.indexOf('class="pg-extra"') < html.indexOf('class="pg-cta"'));
  assert.ok(html.indexOf('<table') < html.indexOf('class="pg-extra"'), 'the table comes first, then the add-ons and delivery');
});

test('the page style: a phone gets short cards (no sideways scroll) and dark mode works (no fixed colours)', () => {
  const src = read('views/prices.ejs');
  const css = src.slice(src.indexOf('<style>'), src.indexOf('</style>'));
  assert.match(css, /@media \(max-width: 719px\)/);
  assert.match(css, /\.pg-table td\.pg-na \{ display: none; \}/, 'a size with no price is not shown on a phone');
  assert.match(css, /\.pg-table thead \{ position: absolute;/, 'the header row stays for screen readers');
  assert.ok(!/\.pg-table thead \{[^}]*display: none/.test(css));
  assert.match(css, /\.pg-n1 tr \{[^}]*\}\s*\.pg-n2 tr \{[^}]*\}\s*\.pg-n3 tr \{/);
  assert.match(css, /@media \(min-width: 720px\) \{ \.pg-extra \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  const plain = css.replace(/var\([^)]*\)/g, '');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(plain), 'no fixed colours outside var(...) fallbacks');
  assert.ok(!/:\s*(?:white|black)\b/i.test(plain), 'no colour names either');
  assert.ok(!/<script|onclick=|onload=|onerror=/i.test(src), 'no scripts and no inline event handlers (the site blocks them)');
});

test('the templates are well formed (EJS tags open and close in turn)', () => {
  ['views/prices.ejs', 'views/admin/seo.ejs', 'views/art-style.ejs', 'views/how-it-works.ejs', 'views/partials/footer.ejs'].forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
});

// ---------------------------------------------------------------- the More menu
const labels = (list) => list.map((c) => c.label);
const more = (nav) => nav.find((i) => i.type === 'dropdown' && /^more$/i.test(String(i.label).trim()));
const PRICES = { label: 'Prices', url: '/prices' };
const isPrices = (u) => /^(?:https?:\/\/[^/]+)?\/prices\/?(?:[?#].*)?$/i.test(String(u || '').trim());
const countPrices = (nav) => nav.filter((i) => isPrices(i.url)).length + nav.reduce((n, i) => n + (i.children || []).filter((c) => isPrices(c.url)).length, 0);
// A menu the admin saved before the page existed (the Portfolio and How It Works links are settled, so only the Prices link is being tested).
const saved = (items, extra) => Object.assign({ nav_items_json: JSON.stringify(items), nav_portfolio_decided: '1', nav_how_decided: '1' }, extra || {});

test('menu: the standard menu has Prices right after How It Works in More, and it is the same every time', () => {
  const nav = lc.getNav({});
  assert.deepEqual(labels(more(nav).children), ['How It Works', 'Prices', 'About Us', 'Blog', 'Refer & Earn', 'Track Order', 'Contact']);
  assert.deepEqual(more(nav).children[1], PRICES);
  assert.equal(countPrices(nav), 1);
  assert.deepEqual(lc.getNav({}), nav);
  assert.deepEqual(more(lc.defaultNav()).children[1], PRICES);
  assert.deepEqual(more(lc.recommendedNav()).children[1], PRICES);
  assert.equal(countPrices(lc.getNav({ nav_prices_decided: '1', nav_items_json: JSON.stringify(lc.recommendedNav()) })), 1);
  assert.equal(countPrices(lc.getNav({ nav_items_json: JSON.stringify(lc.recommendedNav()) })), 1, 'the recommended menu already has it: not added twice');
});

test('menu: a menu saved before the page existed gets the link right after How It Works, or at the top of More when there is no such link; the rest is untouched', () => {
  const withHow = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'About Us', url: '/about' }, { label: 'The steps', url: '/how-it-works' }, { label: 'Contact', url: '/contact' }] }];
  let nav = lc.getNav(saved(withHow));
  assert.deepEqual(labels(more(nav).children), ['About Us', 'The steps', 'Prices', 'Contact']);
  assert.deepEqual(more(nav).children[2], PRICES);
  assert.deepEqual(labels(nav), ['Home', 'More']);
  const noHow = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'About Us', url: '/about' }, { label: 'Contact', url: '/contact' }] }];
  nav = lc.getNav(saved(noHow));
  assert.deepEqual(labels(more(nav).children), ['Prices', 'About Us', 'Contact']);
  assert.equal(countPrices(lc.getNav(saved(noHow))), 1, 'asking twice never adds a second link');
  const elsewhere = [{ type: 'dropdown', label: 'Learn', children: [{ label: 'Steps', url: '/how-it-works' }] }, { type: 'dropdown', label: 'More', children: [{ label: 'Blog', url: '/blog' }] }];
  nav = lc.getNav(saved(elsewhere));
  assert.deepEqual(labels(nav[0].children), ['Steps'], 'other dropdowns are not touched');
  assert.deepEqual(labels(nav[1].children), ['Prices', 'Blog'], 'a How It Works link in another dropdown is not in More: the top');
  const noKids = lc.getNav(saved([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: ' MORE ' }]));
  assert.deepEqual(labels(more(noKids).children), ['Prices'], 'a More menu with nothing inside gets the link, and the label is matched without caring about capitals or spaces');
});

test('menu: never a second link when the menu already has one (any label, top level or in any dropdown, relative or full address)', () => {
  const base = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }];
  const cases = [
    base.concat([{ type: 'link', label: 'Cost', url: '/prices' }]),
    [base[0], { type: 'dropdown', label: 'More', children: [{ label: 'What it costs', url: '/prices/' }, { label: 'Contact', url: '/contact' }] }],
    [base[0], { type: 'dropdown', label: 'Learn', children: [{ label: 'Cost', url: '/prices?x=1' }] }, base[1]],
    base.concat([{ type: 'link', label: 'Cost', url: 'https://kishor-kanna-artss.onrender.com/prices#top' }]),
    base.concat([{ type: 'link', label: 'Cost', url: ' /PRICES ' }])
  ];
  cases.forEach((c, i) => {
    const nav = lc.getNav(saved(c));
    assert.equal(countPrices(nav), 1, 'case ' + i);
    assert.equal(nav.length, c.length, 'case ' + i);
  });
  const near = [base[0], { type: 'dropdown', label: 'More', children: [{ label: 'Other', url: '/prices-list' }, { label: 'Other 2', url: '/blog/prices' }] }];
  const nav = lc.getNav(saved(near));
  assert.deepEqual(labels(more(nav).children), ['Prices', 'Other', 'Other 2'], 'other addresses that only look similar do not count');
});

test('menu: once the admin has saved the menu it is used exactly as saved (the link can be removed for good); only the saved value 1 counts', () => {
  const menu = [{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }];
  assert.deepEqual(labels(more(lc.getNav(saved(menu, { nav_prices_decided: '1' }))).children), ['Contact']);
  assert.equal(countPrices(lc.getNav({ nav_prices_decided: '1', nav_how_decided: '1', nav_portfolio_decided: '1' })), 1, 'the standard menu already has it');
  assert.deepEqual(labels(more(lc.getNav(saved(menu, { nav_prices_decided: '0' }))).children), ['Prices', 'Contact']);
  assert.deepEqual(labels(more(lc.getNav(saved(menu, { nav_prices_decided: '' }))).children), ['Prices', 'Contact']);
});

test('menu: a menu with no "More" dropdown is left alone (the page is still linked from the footer, the style pages and How It Works)', () => {
  const run = (items) => lc.getNav(saved(items));
  assert.equal(countPrices(run([{ type: 'link', label: 'Home', url: '/' }, { type: 'link', label: 'More', url: '/blog' }])), 0, 'a plain link called More is not a dropdown');
  assert.equal(countPrices(run([{ type: 'link', label: 'Home', url: '/' }])), 0);
  const learn = run([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'Learn', children: [{ label: 'Courses', url: '/courses' }] }]);
  assert.equal(countPrices(learn), 0, 'other dropdowns are not touched');
  assert.deepEqual(labels(learn[1].children), ['Courses']);
  const near = run([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'Learn more', children: [{ label: 'Courses', url: '/courses' }] }, { type: 'dropdown', label: 'More info', children: [] }]);
  assert.equal(countPrices(near), 0, 'only a dropdown called More (and nothing longer) gets the link');
});

test('admin Site Layout: saving the menu marks it as the admin\'s own (a removed Prices link stays removed); reset puts the automatic link back', async () => {
  mongo.reset();
  const navJson = JSON.stringify([{ type: 'link', label: 'Home', url: '/' }, { type: 'dropdown', label: 'More', children: [{ label: 'Contact', url: '/contact' }] }]);
  let o = await call('POST /admin/site-layout/save', { session: ADMIN, body: { nav_json: navJson, stats_json: '[]', promises_json: '[]', footer_json: '{}' } });
  assert.equal(o.redirected, '/admin/site-layout?saved=1');
  assert.equal(await mongo.db.getSetting('nav_prices_decided'), '1');
  const settings = { nav_items_json: await mongo.db.getSetting('nav_items_json'), nav_how_decided: await mongo.db.getSetting('nav_how_decided'), nav_prices_decided: await mongo.db.getSetting('nav_prices_decided'), nav_portfolio_decided: await mongo.db.getSetting('nav_portfolio_decided') };
  assert.deepEqual(labels(more(lc.getNav(settings)).children), ['Contact']);
  o = await call('POST /admin/site-layout/reset', { session: ADMIN });
  assert.equal(o.redirected, '/admin/site-layout?reset=1');
  assert.equal(await mongo.db.getSetting('nav_prices_decided'), '');
  assert.equal(await mongo.db.getSetting('nav_items_json'), '');
});

// ---------------------------------------------------------------- links to the page, and the admin side
test('the footer, the art style pages and the How It Works page link to the Prices page', () => {
  assert.match(read('views/partials/footer.ejs'), /<a href="\/how-it-works">How It Works<\/a><a href="\/prices">Prices<\/a><a href="\/about">About<\/a>/);
  assert.match(read('views/art-style.ejs'), /Delivery to your country is shown there too\. <a href="\/prices">See what they cost<\/a>\.<\/p>/);
  assert.match(read('views/how-it-works.ejs'), /<a class="btn btn-outline" href="\/our-portfolio">See our portfolio<\/a>\s*<a class="btn btn-outline" href="\/prices">See prices<\/a>/);
});

test('Admin > SEO can set the Prices page title and description, and they are saved', async () => {
  mongo.reset();
  const o = await call('POST /admin/seo/save', { session: ADMIN, body: { seo_prices_title: 'Portrait prices', seo_prices_description: 'What portraits cost.' } });
  assert.equal(o.redirected, '/admin/seo');
  assert.equal(await mongo.db.getSetting('seo_prices_title'), 'Portrait prices');
  assert.equal(await mongo.db.getSetting('seo_prices_description'), 'What portraits cost.');
  const view = read('views/admin/seo.ejs');
  assert.match(view, /<h3 style="margin-top:24px;">Prices Page<\/h3>/);
  assert.match(view, /name="seo_prices_title" value="<%= settings\.seo_prices_title %>"/);
  assert.match(view, /name="seo_prices_description"[^>]*><%= settings\.seo_prices_description %><\/textarea>/);
});

test('the admin help for the price list and the extra charges says those prices are also listed on the Prices page', () => {
  const help = read('views/admin/partials/page-help.ejs');
  assert.match(help, /'services': \{[^\n]*The same prices are listed on your Prices page\./);
  assert.match(help, /'extra-charges': \{[^\n]*They are also listed on your Prices page\./);
});
