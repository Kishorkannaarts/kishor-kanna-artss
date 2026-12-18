// How many days delivery takes, per country group ("2–4 days"), set in Admin > Delivery & Extra Charges and shown next to the delivery charge on the
// order form, on the Prices page and in the shipping policy.
//  - It is optional: nothing shows until the owner fills it in, and a group without one looks exactly as it always did.
//  - One text maker (pricing.daysText) and one way of finding a country's group (the order form's own calculator), so every page says the same thing.
//  - Only whole numbers from 1 to 90 are accepted. Anything else is ignored, never stored. The days never change a price.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { boot } = require('./route-harness');

const H = boot(['routes/public', 'routes/admin/catalog']);
const { mongo, call, ADMIN } = H;
const fakeDb = require('../db');                       // the harness's stand-in database (the routes use this very object)
const pricing = require('../services/pricing');
const priceGuide = require('../services/price-guide');
const { slugify } = require('../services/helpers');
const { inr } = require('../services/money');
const core = pricing.core;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const countOf = (html, re) => (html.match(re) || []).length;
const DASH = '\u2013';

fakeDb.getArtTypes = async () => ['Graphite Pencil Art'];
fakeDb.getSizes = async () => ['A4'];
fakeDb.getOccasions = async () => [];
fakeDb.getHowItWorks = async () => [];

const ZONES = [
  { name: 'India', charge: 150, countries: ['India'], minDays: '2', maxDays: '4' },
  { name: 'Gulf and Asia', charge: 900, countries: ['Singapore', 'United Arab Emirates'], minDays: '5', maxDays: '8' },
  { name: 'West', charge: 1500, countries: ['United Kingdom', 'United States'] }                       // no time set for this one
];
const REST = { name: 'Rest of the world', charge: 2000, minDays: '10', maxDays: '15' };
const cfgOf = (zones, rest) => pricing.normalizeConfig({ zones, rest: Object.assign({ name: 'Rest of the world', charge: 2000 }, rest || {}) });
const WITH_DAYS = () => cfgOf(ZONES, REST);
const NO_DAYS = () => cfgOf(ZONES.map((z) => ({ name: z.name, charge: z.charge, countries: z.countries })), {});

function reset() {
  mongo.reset(); H.mail.length = 0;
  mongo.seed('__settings', [{ site_name: 'KKA' }]);
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000 }, created_at: '2026-01-01' }]);
}
const save = (body) => call('POST /admin/extra-charges/save', { session: ADMIN, body });
const FORM = (over) => Object.assign({
  frame_enabled: '1', frame_price: '499', subjects_2: '1.35', subjects_3: '1.65', custom_fee: '0', express_fee: '499',
  zone_name: ['India', 'Gulf and Asia', 'West'], zone_charge: ['150', '900', '1500'],
  zone_countries: ['India', 'Singapore, United Arab Emirates', 'United Kingdom, United States'],
  zone_min_days: ['2', '5', ''], zone_max_days: ['4', '8', ''],
  rest_name: 'Rest of the world', rest_charge: '2000', rest_min_days: '10', rest_max_days: '15'
}, over);

// ---------------------------------------------------------------- the words (pricing.daysText)
test('daysText: a range, one number, and "1 day" in the singular; the dash is a proper en dash', () => {
  assert.equal(pricing.daysText(2, 4), '2' + DASH + '4 days');
  assert.equal(pricing.daysText(10, 15), '10' + DASH + '15 days');
  assert.equal(pricing.daysText(3, 3), '3 days');
  assert.equal(pricing.daysText(1, 1), '1 day');
  assert.equal(pricing.daysText(1, 2), '1' + DASH + '2 days');
  assert.equal(pricing.daysText(90, 90), '90 days');
});

test('daysText: nothing to say when the zone has no time', () => {
  assert.equal(pricing.daysText(), '');
  assert.equal(pricing.daysText(undefined, undefined), '');
  assert.equal(pricing.daysText(0, 0), '');
  assert.equal(pricing.daysText(2, undefined), '');
  assert.equal(pricing.daysText(undefined, 4), '');
});

// ---------------------------------------------------------------- what is kept (pricing.normalizeConfig)
const zoneOf = (min, max) => pricing.normalizeConfig({ zones: [{ name: 'Z', charge: 1, countries: ['India'], minDays: min, maxDays: max }] }).zones[0];
const restOf = (min, max) => pricing.normalizeConfig({ rest: { name: 'R', charge: 1, minDays: min, maxDays: max } }).rest;

test('settings: "from" and "to" days are kept for a zone and for the rest of the world (as typed in the form, or as numbers)', () => {
  assert.deepEqual(zoneOf('2', '4'), { name: 'Z', charge: 1, countries: ['India'], minDays: 2, maxDays: 4 });
  assert.deepEqual(zoneOf(' 7 ', '12'), { name: 'Z', charge: 1, countries: ['India'], minDays: 7, maxDays: 12 });
  assert.deepEqual(zoneOf(3, 5), { name: 'Z', charge: 1, countries: ['India'], minDays: 3, maxDays: 5 });
  assert.deepEqual(restOf('10', '15'), { name: 'R', charge: 1, minDays: 10, maxDays: 15 });
  assert.deepEqual(zoneOf('1', '90'), { name: 'Z', charge: 1, countries: ['India'], minDays: 1, maxDays: 90 });
});

test('settings: one number alone means the same for both, and the smaller one always comes first', () => {
  assert.deepEqual(zoneOf('3', ''), { name: 'Z', charge: 1, countries: ['India'], minDays: 3, maxDays: 3 });
  assert.deepEqual(zoneOf('', '6'), { name: 'Z', charge: 1, countries: ['India'], minDays: 6, maxDays: 6 });
  assert.deepEqual(zoneOf('3', 'soon'), { name: 'Z', charge: 1, countries: ['India'], minDays: 3, maxDays: 3 }, 'a usable number is kept, the useless one is not');
  assert.deepEqual(zoneOf('9', '4'), { name: 'Z', charge: 1, countries: ['India'], minDays: 4, maxDays: 9 });
  assert.deepEqual(restOf('15', '10'), { name: 'R', charge: 1, minDays: 10, maxDays: 15 });
  assert.deepEqual(restOf('', '8'), { name: 'R', charge: 1, minDays: 8, maxDays: 8 });
});

test('settings: only whole numbers from 1 to 90 count; everything else is ignored and nothing is stored for it', () => {
  const none = { name: 'Z', charge: 1, countries: ['India'] };
  for (const bad of ['', ' ', '0', '-3', '91', '100', '1000', '2.5', '2,5', 'two', '2 days', '1e1', '\u0663', null, undefined, [], ['2'], {}, true, NaN, 0, -1, 91, 2.5]) {
    assert.deepEqual(zoneOf(bad, bad), none, 'ignored: ' + JSON.stringify(bad));
  }
  assert.deepEqual(restOf('0', '999'), { name: 'R', charge: 1 });
  assert.deepEqual(zoneOf('007', '8'), { name: 'Z', charge: 1, countries: ['India'], minDays: 7, maxDays: 8 }, 'leading zeros are only zeros');
});

test('settings: a zone with no time has no time keys at all, so every older setting and every old test sees exactly what it did before', () => {
  assert.deepEqual(Object.keys(zoneOf(undefined, undefined)).sort(), ['charge', 'countries', 'name']);
  const d = pricing.normalizeConfig({});
  d.zones.forEach((z) => assert.deepEqual(Object.keys(z).sort(), ['charge', 'countries', 'name']));
  assert.deepEqual(Object.keys(d.rest).sort(), ['charge', 'name']);
  assert.deepEqual(pricing.normalizeConfig(JSON.parse(JSON.stringify(d))), d, 'a saved setting reads back the same');
});

test('settings: saving and reading back keeps the days (nothing else changes)', async () => {
  reset();
  await pricing.saveConfig({ zones: ZONES, rest: REST });
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => [z.name, z.charge, z.minDays, z.maxDays]), [['India', 150, 2, 4], ['Gulf and Asia', 900, 5, 8], ['West', 1500, undefined, undefined]]);
  assert.deepEqual([cfg.rest.name, cfg.rest.charge, cfg.rest.minDays, cfg.rest.maxDays], ['Rest of the world', 2000, 10, 15]);
});

// ---------------------------------------------------------------- the copy the browser gets (pricing.publicConfig)
test('browser copy: each country carries its group\'s time in words, only when the group has one', () => {
  const pub = pricing.publicConfig(WITH_DAYS());
  assert.deepEqual(pub.countryMap.india, { zone: 'India', charge: 150, days: '2' + DASH + '4 days' });
  assert.deepEqual(pub.countryMap.singapore, { zone: 'Gulf and Asia', charge: 900, days: '5' + DASH + '8 days' });
  assert.deepEqual(pub.countryMap['united arab emirates'], { zone: 'Gulf and Asia', charge: 900, days: '5' + DASH + '8 days' });
  assert.deepEqual(pub.countryMap['united kingdom'], { zone: 'West', charge: 1500 }, 'no time set, so no key');
  assert.deepEqual(pub.rest, { zone: 'Rest of the world', charge: 2000, days: '10' + DASH + '15 days' });
});

test('browser copy: with no times set it is exactly the copy it always was', () => {
  const pub = pricing.publicConfig(NO_DAYS());
  assert.deepEqual(pub.countryMap.india, { zone: 'India', charge: 150 });
  assert.deepEqual(pub.rest, { zone: 'Rest of the world', charge: 2000 });
  Object.values(pub.countryMap).forEach((e) => assert.deepEqual(Object.keys(e).sort(), ['charge', 'zone']));
});

// ---------------------------------------------------------------- the list for the shipping policy (pricing.deliveryTimes)
test('the list: every group that has a time, in the admin order, the rest of the world last', () => {
  assert.deepEqual(pricing.deliveryTimes(WITH_DAYS()), [
    { name: 'India', days: '2' + DASH + '4 days' }, { name: 'Gulf and Asia', days: '5' + DASH + '8 days' }, { name: 'Rest of the world', days: '10' + DASH + '15 days' }
  ]);
});

test('the list: a group with no time, a group nobody is in, and a rest of the world with no time are left out', () => {
  assert.deepEqual(pricing.deliveryTimes(NO_DAYS()), []);
  const cfg = cfgOf([{ name: 'Empty', charge: 1, countries: [], minDays: '3', maxDays: '4' }, { name: 'India', charge: 150, countries: ['India'], minDays: '1', maxDays: '1' }], {});
  assert.deepEqual(pricing.deliveryTimes(cfg), [{ name: 'India', days: '1 day' }]);
  const onlyRest = cfgOf([], { minDays: '12', maxDays: '20' });
  assert.deepEqual(pricing.deliveryTimes(onlyRest), [{ name: 'Rest of the world', days: '12' + DASH + '20 days' }]);
});

// ---------------------------------------------------------------- the order form's calculator (public/js/pricing-core.js)
test('the calculator: the time of a country is the time of the group the delivery charge comes from, for every country', () => {
  const rows = []; for (let i = 0; i < 12; i += 1) rows.push({ name: 'Group ' + i, charge: 100 + i, countries: pricing.COUNTRIES.filter((c, k) => k % 12 === i), minDays: String(i + 1), maxDays: String(i + 4) });
  const cfg = cfgOf(rows.slice(0, 10), { minDays: '30', maxDays: '45' });             // two groups are not given, so their countries fall to the rest of the world
  const pub = pricing.publicConfig(cfg);
  const want = {}; cfg.zones.forEach((z) => { want[z.name] = pricing.daysText(z.minDays, z.maxDays); }); want['Rest of the world'] = '30' + DASH + '45 days';
  let n = 0;
  pricing.COUNTRIES.concat(['Atlantis', 'Narnia']).forEach((c) => {
    const zone = core.shippingFor(pub, c).zone;
    assert.equal(core.deliveryDays(pub, c), want[zone], c + ' (' + zone + ')');
    n += 1;
  });
  assert.ok(n > 190, 'every country was checked');
});

test('the calculator: capitals and spaces do not matter, no country gives no time, an unknown country gets the rest of the world\'s time', () => {
  const pub = pricing.publicConfig(WITH_DAYS());
  assert.equal(core.deliveryDays(pub, 'India'), '2' + DASH + '4 days');
  assert.equal(core.deliveryDays(pub, '  INDIA '), '2' + DASH + '4 days');
  assert.equal(core.deliveryDays(pub, 'singapore'), '5' + DASH + '8 days');
  assert.equal(core.deliveryDays(pub, 'United Kingdom'), '', 'that group has no time');
  assert.equal(core.deliveryDays(pub, 'Atlantis'), '10' + DASH + '15 days');
  for (const none of ['', '   ', null, undefined]) assert.equal(core.deliveryDays(pub, none), '');
});

test('the calculator: with no times set, or an old copy with no rest of the world, the answer is simply nothing', () => {
  const pub = pricing.publicConfig(NO_DAYS());
  ['India', 'Singapore', 'Atlantis'].forEach((c) => assert.equal(core.deliveryDays(pub, c), ''));
  assert.equal(core.deliveryDays({ countryMap: { india: { zone: 'India', charge: 150 } } }, 'India'), '');
  assert.equal(core.deliveryDays({ countryMap: { india: { zone: 'India', charge: 150 } } }, 'Peru'), '');
  assert.equal(core.deliveryDays({}, 'India'), '');
});

test('the calculator: the days never change a price or a zone', () => {
  const a = pricing.publicConfig(WITH_DAYS()), b = pricing.publicConfig(cfgOf(ZONES.map((z) => ({ name: z.name, charge: z.charge, countries: z.countries })), { charge: 2000 }));
  ['India', 'Singapore', 'United Kingdom', 'Atlantis'].forEach((c) => {
    const input = { basePrice: 1000, subjects: '2', frame: 'With Frame', express: true, country: c, discountPercent: 10 };
    assert.deepEqual(core.calculate(input, a), core.calculate(input, b), c);
    assert.deepEqual(core.shippingFor(a, c), core.shippingFor(b, c), c);
  });
});

// ---------------------------------------------------------------- Admin > Delivery & Extra Charges
test('admin save: the days of every zone and of the rest of the world are stored with their own zone', async () => {
  reset();
  const r = await save(FORM());
  assert.equal(r.redirected, '/admin/extra-charges?saved=1');
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => [z.name, z.charge, z.minDays, z.maxDays]), [['India', 150, 2, 4], ['Gulf and Asia', 900, 5, 8], ['West', 1500, undefined, undefined]]);
  assert.deepEqual(cfg.zones.map((z) => z.countries.length), [1, 2, 2]);
  assert.deepEqual([cfg.rest.minDays, cfg.rest.maxDays], [10, 15]);
  assert.equal(cfg.frame.price, 499);
  assert.equal(cfg.expressFee, 499);
});

test('admin save: a zone left without a name is dropped together with its own days, and the zones after it keep theirs', async () => {
  reset();
  await save(FORM({
    zone_name: ['India', '', 'Europe'], zone_charge: ['150', '1', '1500'], zone_countries: ['India', 'Peru', 'Germany, France'],
    zone_min_days: ['2', '9', '7'], zone_max_days: ['4', '9', '12']
  }));
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => [z.name, z.minDays, z.maxDays]), [['India', 2, 4], ['Europe', 7, 12]]);
});

test('admin save: one zone sent on its own (not as a list) works the same', async () => {
  reset();
  await save(FORM({ zone_name: 'India', zone_charge: '150', zone_countries: 'India', zone_min_days: '3', zone_max_days: '5' }));
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => [z.name, z.minDays, z.maxDays]), [['India', 3, 5]]);
});

test('admin save: empty boxes mean no time, and a time that was set can be taken away again', async () => {
  reset();
  await save(FORM());
  assert.equal((await pricing.getConfig()).zones[0].minDays, 2);
  await save(FORM({ zone_min_days: ['', '', ''], zone_max_days: ['', '', ''], rest_min_days: '', rest_max_days: '' }));
  const cfg = await pricing.getConfig();
  cfg.zones.forEach((z) => assert.deepEqual(Object.keys(z).sort(), ['charge', 'countries', 'name']));
  assert.deepEqual(Object.keys(cfg.rest).sort(), ['charge', 'name']);
  assert.deepEqual(pricing.deliveryTimes(cfg), []);
});

test('admin save: words, zero, decimals and huge numbers are ignored, one number alone is used for both, and a reversed pair is put right', async () => {
  reset();
  await save(FORM({ zone_min_days: ['abc', '0', '9'], zone_max_days: ['4', '999', '4'], rest_min_days: '2.5', rest_max_days: '' }));
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => [z.minDays, z.maxDays]), [[4, 4], [undefined, undefined], [4, 9]]);
  assert.deepEqual([cfg.rest.minDays, cfg.rest.maxDays], [undefined, undefined]);
});

test('admin save: an old form that has no days boxes at all still saves everything else', async () => {
  reset();
  const body = FORM(); ['zone_min_days', 'zone_max_days', 'rest_min_days', 'rest_max_days'].forEach((k) => { delete body[k]; });
  const r = await save(body);
  assert.equal(r.redirected, '/admin/extra-charges?saved=1');
  const cfg = await pricing.getConfig();
  assert.deepEqual(cfg.zones.map((z) => z.name), ['India', 'Gulf and Asia', 'West']);
  assert.deepEqual(pricing.deliveryTimes(cfg), []);
});

test('admin page: it hands its view the saved days', async () => {
  reset();
  await save(FORM());
  const r = await call('GET /admin/extra-charges', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/extra-charges');
  assert.deepEqual(r.rendered.data.cfg.zones.map((z) => [z.minDays, z.maxDays]), [[2, 4], [5, 8], [undefined, undefined]]);
  assert.deepEqual([r.rendered.data.cfg.rest.minDays, r.rendered.data.cfg.rest.maxDays], [10, 15]);
});

// ---------------------------------------------------------------- the pages themselves (the real templates, rendered)
// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %>, <%# comment %>, and include() that reads the real partial files.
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
const STUBBED = /^partials\/(?:header|footer|breadcrumbs|sidebar|page-help)$/;
function renderView(view, locals) {
  const all = Object.assign({ pageTitle: '', pageDescription: '', crumbs: null, active: '', inr, safeJson: (v) => JSON.stringify(v) }, locals);
  all.locals = all;
  all.include = (name, data) => (STUBBED.test(name) ? '<!--' + name + '-->' : renderEjs(read('views/' + name + '.ejs'), Object.assign({}, all, data || {})));
  return renderEjs(read('views/' + view + '.ejs'), all);
}

const SERVICES = [{ title: 'Graphite Pencil Art', prices: { A4: '1500' }, created_at: new Date('2026-01-01') }];
const guideOf = (cfg) => priceGuide.build({ artTypes: ['Graphite Pencil Art'], services: SERVICES, sizes: ['A4'], cfg }, slugify);
const pricesPage = (cfg) => renderView('prices', { settings: { site_name: 'KKA' }, guide: guideOf(cfg) });
const policyPage = (deliveryTimes) => renderView('shipping-policy', Object.assign({}, deliveryTimes === undefined ? {} : { deliveryTimes }));
const DELIVERY_CARD = (html) => (html.match(/<h2 class="pg-h2">Delivery<\/h2>[\s\S]*?<\/ul>/) || [''])[0];
const NOTE = (html) => (html.match(/<p class="pg-note">Your delivery charge[\s\S]*?<\/p>/) || [''])[0];

test('Prices page, guide: a delivery row gets its time only when it has one', () => {
  const g = guideOf(WITH_DAYS());
  assert.deepEqual(g.delivery.map((z) => z.days), ['2' + DASH + '4 days', '5' + DASH + '8 days', undefined]);
  assert.equal(g.rest.days, '10' + DASH + '15 days');
  const none = guideOf(NO_DAYS());
  none.delivery.forEach((z) => assert.deepEqual(Object.keys(z).sort(), ['charge', 'countries', 'name']));
  assert.deepEqual(Object.keys(none.rest).sort(), ['charge', 'name']);
});

test('Prices page: the time sits in small print under the group name, beside the charge, and the note says what it counts from', () => {
  const html = pricesPage(WITH_DAYS());
  const card = DELIVERY_CARD(html);
  assert.match(card, new RegExp('<li><span>India<small class="pg-days">2' + DASH + '4 days</small></span><b>\u20B9150</b></li>'));
  assert.match(card, new RegExp('<li><span>Gulf and Asia<small class="pg-days">5' + DASH + '8 days</small></span><b>\u20B9900</b></li>'));
  assert.match(card, /<li><span>West<\/span><b>\u20B91,500<\/b><\/li>/, 'a group without a time looks as it always did');
  assert.match(card, new RegExp('<li><span>Rest of the world<small class="pg-days">10' + DASH + '15 days</small></span><b>\u20B92,000</b></li>'));
  assert.equal(countOf(html, /<small class="pg-days">/g), 3);
  assert.equal(NOTE(html), '<p class="pg-note">Your delivery charge is shown on the order form before you pay. Delivery time counts from the day your portrait ships. See our <a href="/shipping-policy">shipping policy</a>.</p>');
});

test('Prices page: a time for only the rest of the world is shown, and the note appears with it', () => {
  const html = pricesPage(cfgOf(ZONES.map((z) => ({ name: z.name, charge: z.charge, countries: z.countries })), { minDays: '12', maxDays: '20' }));
  assert.equal(countOf(html, /<small class="pg-days">/g), 1);
  assert.match(DELIVERY_CARD(html), new RegExp('Rest of the world<small class="pg-days">12' + DASH + '20 days</small>'));
  assert.match(NOTE(html), /Delivery time counts from the day your portrait ships\./);
});

test('Prices page: a time for the zones only is shown, and the note appears with it', () => {
  const html = pricesPage(cfgOf(ZONES, {}));
  assert.equal(countOf(html, /<small class="pg-days">/g), 2);
  assert.match(DELIVERY_CARD(html), /<li><span>Rest of the world<\/span><b>\u20B92,000<\/b><\/li>/, 'the rest of the world has none');
  assert.match(NOTE(html), /Delivery time counts from the day your portrait ships\./);
});

test('Prices page: with no time set anywhere the card and its note are exactly what they were', () => {
  const html = pricesPage(NO_DAYS());
  assert.equal(countOf(html, /<small class="pg-days">/g), 0);
  assert.doesNotMatch(html, /counts from the day/);
  assert.match(DELIVERY_CARD(html), /<li><span>India<\/span><b>\u20B9150<\/b><\/li>\s*<li><span>Gulf and Asia<\/span><b>\u20B9900<\/b><\/li>\s*<li><span>West<\/span><b>\u20B91,500<\/b><\/li>\s*<li><span>Rest of the world<\/span><b>\u20B92,000<\/b><\/li>/);
  assert.equal(NOTE(html), '<p class="pg-note">Your delivery charge is shown on the order form before you pay. See our <a href="/shipping-policy">shipping policy</a>.</p>');
});

test('Prices page: a time is only ever shown as text (never as code)', () => {
  const g = guideOf(WITH_DAYS()); g.delivery[0].days = '<img src=x onerror=alert(1)>'; g.rest.days = '"><script>alert(2)</script>';
  const html = renderView('prices', { settings: { site_name: 'KKA' }, guide: g });
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>alert(2)'));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('Prices page: the small print uses only the site\'s colours, so it reads well in light and dark', () => {
  const rule = (read('views/prices.ejs').match(/\.pg-days \{[^}]*\}/) || [''])[0];
  assert.ok(rule, 'pg-days has a style');
  assert.match(rule, /display: block/);
  assert.match(rule, /color: var\(--text-secondary\)/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rule) && !/:\s*(white|black)\b/.test(rule));
});

test('Prices page, route: the times set in Admin are on the page and they are the same ones the order form gets', async () => {
  reset();
  await save(FORM());
  const page = (await call('GET /prices')).rendered.data;
  assert.deepEqual(page.guide.delivery.map((z) => z.days), ['2' + DASH + '4 days', '5' + DASH + '8 days', undefined]);
  assert.equal(page.guide.rest.days, '10' + DASH + '15 days');
  const pub = pricing.publicConfig(await pricing.getConfig());
  page.guide.delivery.forEach((z) => z.countries.forEach((c) => assert.equal(core.deliveryDays(pub, c) || undefined, z.days, c)));
  assert.equal(core.deliveryDays(pub, 'Atlantis'), page.guide.rest.days);
});

test('the three places agree: order form, Prices page and shipping policy give the same time for the same country', async () => {
  reset();
  await save(FORM({ zone_min_days: ['1', '6', '9'], zone_max_days: ['1', '6', '14'], rest_min_days: '21', rest_max_days: '30' }));
  const cfg = await pricing.getConfig();
  const pub = pricing.publicConfig(cfg);
  const guide = (await call('GET /prices')).rendered.data.guide;
  const policy = (await call('GET /shipping-policy')).rendered.data.deliveryTimes;
  const byName = {}; policy.forEach((t) => { byName[t.name] = t.days; });
  guide.delivery.forEach((z) => { assert.equal(byName[z.name], z.days, z.name); z.countries.forEach((c) => assert.equal(core.deliveryDays(pub, c), z.days, c)); });
  assert.equal(byName[guide.rest.name], guide.rest.days);
  assert.equal(core.deliveryDays(pub, 'Atlantis'), guide.rest.days);
  assert.deepEqual(policy.map((t) => t.days), ['1 day', '6 days', '9' + DASH + '14 days', '21' + DASH + '30 days']);
});

// ---------------------------------------------------------------- the shipping policy
test('shipping policy, route: it hands its view the times of the groups that have one', async () => {
  reset();
  await save(FORM());
  const r = await call('GET /shipping-policy');
  assert.equal(r.rendered.view, 'shipping-policy');
  assert.deepEqual(r.rendered.data.deliveryTimes, [{ name: 'India', days: '2' + DASH + '4 days' }, { name: 'Gulf and Asia', days: '5' + DASH + '8 days' }, { name: 'Rest of the world', days: '10' + DASH + '15 days' }]);
});

test('shipping policy, route: with nothing set the list is empty; a price list that cannot be read never stops the policy from opening', async () => {
  reset();
  assert.deepEqual((await call('GET /shipping-policy')).rendered.data.deliveryTimes, []);
  const get = fakeDb.getAllSettings;
  fakeDb.getAllSettings = async () => { throw new Error('db down'); };
  try {
    const r = await call('GET /shipping-policy');
    assert.equal(r.rendered.view, 'shipping-policy');
    assert.deepEqual(r.rendered.data.deliveryTimes, []);
  } finally { fakeDb.getAllSettings = get; }
});

test('shipping policy, page: the list comes after the paragraph about delivery times and before the one about duties, with the plain notes', () => {
  const html = policyPage(pricing.deliveryTimes(WITH_DAYS()));
  assert.match(html, new RegExp('<ul[^>]*>\\s*<li><strong>India:</strong> 2' + DASH + '4 days</li><li><strong>Gulf and Asia:</strong> 5' + DASH + '8 days</li><li><strong>Rest of the world:</strong> 10' + DASH + '15 days</li>\\s*</ul>'));
  assert.match(html, /<p>Usual delivery time, counted from the day your artwork ships:<\/p>/);
  assert.match(html, /<p>These are estimates, not guarantees\. You can see which countries are in each group on our <a href="\/prices">Prices page<\/a>\.<\/p>/);
  const a = html.indexOf('We deliver worldwide.'), b = html.indexOf('Usual delivery time'), c = html.indexOf('import duties');
  assert.ok(a > 0 && a < b && b < c);
  assert.equal(countOf(html, /<ul/g), 1);
});

test('shipping policy, page: with no times (none set, or no list at all) it is exactly the fixed policy', () => {
  const plain = policyPage([]);
  assert.equal(policyPage(undefined), plain, 'a page rendered without the list is the same');
  assert.doesNotMatch(plain, /Usual delivery time|<ul|estimates, not guarantees\. You can see/);
  assert.match(plain, /Delivery times depend on your location and the courier partner's timelines, and are estimates rather than guarantees/);
  ['Every artwork is hand-made to order', 'For international orders, import duties', 'Please double-check your delivery address', 'Track Order'].forEach((t) => assert.ok(plain.includes(t), t));
  assert.equal(countOf(plain, /<h1/g), 1);
});

test('shipping policy, page: a group name is only ever shown as text (never as code)', () => {
  const html = policyPage([{ name: '<script>alert(1)</script>', days: '2' + DASH + '4 days' }]);
  assert.ok(!html.includes('<script>alert(1)'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

// ---------------------------------------------------------------- the admin page
const adminPage = (cfg) => renderView('admin/extra-charges', { cfg, saved: false, unassignedCount: 150, unpriced: [] });
test('admin page: every zone and the rest of the world has a "from" and a "to" box showing what is saved, empty when nothing is set', () => {
  const html = adminPage(WITH_DAYS());
  const cards = html.split('<div class="zone-card"').slice(1);
  assert.equal(cards.length, 4, 'three zones and the rest of the world');
  const val = (card, name) => (card.match(new RegExp('name="' + name + '" min="1" max="90" step="1" value="([^"]*)"')) || [])[1];
  assert.deepEqual(cards.slice(0, 3).map((c) => [val(c, 'zone_min_days'), val(c, 'zone_max_days')]), [['2', '4'], ['5', '8'], ['', '']]);
  assert.deepEqual([val(cards[3], 'rest_min_days'), val(cards[3], 'rest_max_days')], ['10', '15']);
  const bare = adminPage(NO_DAYS()).split('<div class="zone-card"').slice(1);
  assert.deepEqual(bare.map((c) => [val(c, c.includes('rest_min_days') ? 'rest_min_days' : 'zone_min_days'), val(c, c.includes('rest_max_days') ? 'rest_max_days' : 'zone_max_days')]), [['', ''], ['', ''], ['', ''], ['', '']]);
  assert.match(html, /Delivery takes, from \(days\)/);
  assert.match(html, /Optional: say how many days delivery takes in each zone, counted from the day your parcel ships/);
});

test('admin page: the "add a zone" button builds a card with the same two boxes (so a new zone can have a time too)', () => {
  const src = read('views/admin/extra-charges.ejs');
  const tpl = (src.match(/d\.innerHTML = [\s\S]*?;\n/) || [''])[0];
  assert.ok(tpl.includes('name="zone_min_days"') && tpl.includes('name="zone_max_days"'));
  assert.ok(tpl.indexOf('zone_charge') < tpl.indexOf('zone_min_days') && tpl.indexOf('zone_max_days') < tpl.indexOf('zone_countries'), 'in the same place as on the saved cards');
  const names = [...src.matchAll(/name="(zone_\w+|rest_\w+)"/g)].map((m) => m[1]);
  ['zone_name', 'zone_charge', 'zone_min_days', 'zone_max_days', 'zone_countries'].forEach((n) => assert.equal(names.filter((x) => x === n).length, 2, n + ' on the saved cards and in the new-zone template'));
  ['rest_name', 'rest_charge', 'rest_min_days', 'rest_max_days'].forEach((n) => assert.equal(names.filter((x) => x === n).length, 1, n));
});

test('admin page: help says where the times show', () => {
  assert.match(read('views/admin/partials/page-help.ejs'), /'extra-charges': \{[^\n]*how many days delivery takes in each zone\. It shows next to the delivery charge on the order form, the Prices page and the shipping policy, and nothing shows until you fill it in\./);
});

// ---------------------------------------------------------------- the order form (its own lines, run against the real calculator)
// The page script is not run by the tests, so the lines that build the two new texts are cut out of the page and run here with the real calculator.
const ORDER = read('views/order.ejs');
const cut = (re) => { const m = ORDER.match(re); assert.ok(m, 'found in order.ejs: ' + re); return m[0]; };
const STEP3 = cut(/const shipDays = [^\n]*\n\s*if \(shipChargeLabel\) shipChargeLabel\.textContent = [^\n]*\n/);
const REVIEW = cut(/const pvDays = [^\n]*\n\s*show\('pv_days_row'[^\n]*\n\s*if \(pvDays\) set\('pv_days'[^\n]*\n/);
function step3Text(cfg, country) {
  const pub = pricing.publicConfig(cfg);
  const r = core.calculate({ basePrice: 1000, subjects: '1', frame: 'No Frame', country }, pub);
  const label = {};
  new Function('KKAPricing', 'PRICING_CFG', 'countrySelect', 'shipChargeLabel', 'r', 'rupee', STEP3)(core, pub, { value: country }, label, r, (n) => '\u20B9' + n);
  return label.textContent;
}
function reviewRow(cfg, country) {
  const pub = pricing.publicConfig(cfg); const shown = {}; const texts = {};
  new Function('KKAPricing', 'PRICING_CFG', 'countrySelect', 'show', 'set', REVIEW)(core, pub, { value: country }, (id, on) => { shown[id] = on; }, (id, t) => { texts[id] = t; });
  return { shown: shown.pv_days_row, text: texts.pv_days };
}

test('order form, delivery step: the line says the charge, the group and, when set, about how long after it ships', () => {
  const c = WITH_DAYS();
  assert.equal(step3Text(c, 'India'), 'delivery \u20B9150 (India), about 2' + DASH + '4 days after it ships');
  assert.equal(step3Text(c, 'Singapore'), 'delivery \u20B9900 (Gulf and Asia), about 5' + DASH + '8 days after it ships');
  assert.equal(step3Text(c, 'Peru'), 'delivery \u20B92000 (Rest of the world), about 10' + DASH + '15 days after it ships');
  assert.equal(step3Text(cfgOf([{ name: 'India', charge: 0, countries: ['India'], minDays: '1', maxDays: '1' }], {}), 'India'), 'delivery free (India), about 1 day after it ships');
});

test('order form, delivery step: a group with no time gets the line it always had', () => {
  assert.equal(step3Text(WITH_DAYS(), 'United Kingdom'), 'delivery \u20B91500 (West)');
  assert.equal(step3Text(NO_DAYS(), 'India'), 'delivery \u20B9150 (India)');
  assert.equal(step3Text(NO_DAYS(), 'Peru'), 'delivery \u20B92000 (Rest of the world)');
});

test('order form, review step: a "Delivery time" row appears only when the country\'s group has a time', () => {
  assert.deepEqual(reviewRow(WITH_DAYS(), 'India'), { shown: true, text: 'About 2' + DASH + '4 days after it ships.' });
  assert.deepEqual(reviewRow(WITH_DAYS(), 'Peru'), { shown: true, text: 'About 10' + DASH + '15 days after it ships.' });
  assert.deepEqual(reviewRow(WITH_DAYS(), 'United Kingdom'), { shown: false, text: undefined });
  assert.deepEqual(reviewRow(NO_DAYS(), 'India'), { shown: false, text: undefined });
  assert.match(ORDER, /<div class="rv-row" id="pv_days_row" style="display:none;"><dt>Delivery time<\/dt><dd id="pv_days"><\/dd><\/div>/);
  const rows = ORDER.match(/<div class="rv-row"[^>]*id="pv_[a-z_]+"/g) || [];
  assert.ok(ORDER.indexOf('id="pv_ready_row"') < ORDER.indexOf('id="pv_days_row"'), 'right after "Ready to ship"');
  assert.ok(rows.length >= 3);
});

test('order form: the calculator file is asked for under a new version, because browsers keep the old copy for a week and it has no delivery time', () => {
  const m = ORDER.match(/<script src="\/public\/js\/pricing-core\.js\?v=(\d+)"><\/script>/);
  assert.ok(m, 'the order form loads the calculator');
  assert.ok(Number(m[1]) >= 2, 'version ' + m[1]);
  assert.match(read('public/js/pricing-core.js'), /deliveryDays: deliveryDays/);
});

test('order form: the page asks the calculator and nowhere else (no second way of finding the group)', () => {
  assert.equal(countOf(ORDER, /KKAPricing\.deliveryDays\(PRICING_CFG, countrySelect\.value\)/g), 2);
  assert.equal(countOf(ORDER, /countryMap\[/g), 0);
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
  ['views/prices.ejs', 'views/shipping-policy.ejs', 'views/admin/extra-charges.ejs', 'views/order.ejs', 'views/admin/partials/page-help.ejs'].forEach((f) => assert.deepEqual(ejsProblems(read(f)), [], f));
});

test('the route file reads the times through the shared helper, for the policy page', () => {
  const src = read('routes/public.js');
  assert.equal(countOf(src, /app\.get\('\/shipping-policy'/g), 1);
  assert.match(src, /deliveryTimes = pricing\.deliveryTimes\(await pricing\.getConfig\(\)\)/);
  assert.match(src, /res\.render\('shipping-policy', \{ deliveryTimes \}\)/);
  assert.ok(!/app\.(post|put|delete|patch)\('\/shipping-policy/.test(src));
});
