// Delivery time on each artwork page.
//   * with delivery days typed (Admin > Delivery & Extra Charges), the line under the size and frame says how long each group takes AFTER the parcel ships
//   * with none typed the page says exactly what it always said; the page never fails because of this line
//   * at most four groups are listed (the line stays short on a phone), the rest are one link away
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

const H = boot(['routes/public']);
const { mongo, call } = H;
const pricing = require('../services/pricing');
const fakeDb = require('../db');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
fakeDb.getArtTypes = async () => ['Graphite Pencil Art', 'Charcoal Art'];
fakeDb.getSizes = async () => ['A5', 'A4', 'A3'];
fakeDb.getHowItWorks = async () => [1, 2, 3, 4].map((i) => ({ title: 'Step ' + i, text: 'Text ' + i }));

const DASH = '\u2013';
const ART = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const CFG = pricing.normalizeConfig({
  zones: [
    { name: 'India', charge: 150, countries: ['India'], minDays: 2, maxDays: 4 },
    { name: 'Neighbours', charge: 900, countries: ['Nepal', 'Bhutan'], minDays: 5, maxDays: 8 },
    { name: 'No time here', charge: 1800, countries: ['Japan'] }
  ],
  rest: { name: 'Rest of the world', charge: 2000, minDays: 10, maxDays: 15 }
});
const LINE = path.join(__dirname, '..', 'views', 'partials', 'delivery-line.ejs');
const line = (locals) => render(LINE, locals || {}).trim();

// ---------------------------------------------------------------- the line, really rendered
test('with delivery days the line lists each group and says the time counts from the day it ships', () => {
  const html = line({ deliveryTimes: pricing.deliveryTimes(CFG), isOriginal: false });
  assert.ok(html.includes('🌍 Delivered worldwide. <strong>After it ships:</strong> India 2' + DASH + '4 days · Neighbours 5' + DASH + '8 days · Rest of the world 10' + DASH + '15 days. The delivery charge for your country is shown at checkout'), html);
  assert.ok(html.includes("you'll choose your photo on the next step.") || html.includes('you&#39;ll choose your photo on the next step.'));
  assert.ok(!html.includes('No time here'), 'a group with no days typed is not listed');
  assert.ok(!html.includes('all countries'), 'nothing is hidden, so no extra link');
  assert.ok(html.startsWith('<p class="sub pd-delivery"') && html.endsWith('</p>'));
});

test('a ready-made original says it is shipped securely, a commission says the photo comes next', () => {
  const t = pricing.deliveryTimes(CFG);
  assert.ok(line({ deliveryTimes: t, isOriginal: true }).includes('ready-made original, shipped securely.'));
  assert.ok(!line({ deliveryTimes: t, isOriginal: true }).includes('choose your photo'));
  const commission = line({ deliveryTimes: t, isOriginal: false });
  assert.ok(commission.includes('choose your photo') && !commission.includes('ready-made original'));
  assert.ok(line({ deliveryTimes: t }).includes('choose your photo'), 'no answer means a commission');
  assert.ok(line({ deliveryTimes: t, isOriginal: 'yes' }).includes('choose your photo'), 'only a real true counts as an original');
});

test('with no days typed the line says what it always said', () => {
  const was = '🌍 Delivered worldwide — the delivery charge for your country is shown at checkout · you&#39;ll choose your photo on the next step.';
  for (const locals of [{ deliveryTimes: [] }, {}, { deliveryTimes: null }, { deliveryTimes: 'x' }, { deliveryTimes: { length: 3 } }, { deliveryTimes: pricing.deliveryTimes(pricing.normalizeConfig({})) }]) {
    const html = line(locals);
    assert.ok(html.includes('🌍 Delivered worldwide — the delivery charge for your country is shown at checkout · you'), JSON.stringify(locals) + ' ' + html);
    assert.ok(!html.includes('After it ships'), JSON.stringify(locals));
  }
  assert.ok(line({ deliveryTimes: [], isOriginal: true }).includes('shown at checkout · ready-made original, shipped securely.'));
  assert.equal(line({}).includes(was) || line({}).includes(was.replace('&#39;', "'")), true);
});

test('only four groups are listed, then a link to the rest', () => {
  const five = ['A', 'B', 'C', 'D', 'E'].map((n, i) => ({ name: 'Group ' + n, days: (i + 1) + ' days' }));
  const html = line({ deliveryTimes: five });
  assert.ok(html.includes('Group A 1 days · Group B 2 days · Group C 3 days · Group D 4 days'));
  assert.ok(!html.includes('Group E'));
  assert.ok(html.includes('· <a href="/shipping-policy">all countries</a>.'), html);
  const four = line({ deliveryTimes: five.slice(0, 4) });
  assert.ok(!four.includes('all countries') && four.includes('Group D 4 days'));
  const one = line({ deliveryTimes: five.slice(0, 1) });
  assert.ok(one.includes('Group A 1 days. The delivery charge') && !one.includes(' · Group'));
});

test('names and days from the settings are shown safely', () => {
  const html = line({ deliveryTimes: [{ name: '<img src=x onerror=1>', days: '"2" & <3>' }] });
  assert.ok(!html.includes('<img') && html.includes('&lt;img src=x onerror=1&gt;') && /(&#34;|&quot;)2(&#34;|&quot;) &amp; &lt;3&gt;/.test(html), html);
});

// ---------------------------------------------------------------- the real page
function seed() {
  mongo.reset();
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', description: 'Soft, detailed pencil portraits.', prices: { A5: '1500', A4: '2500', A3: '4000' }, created_at: new Date() }]);
  mongo.seed('artworks', [{ _id: ART, title: 'Asha', category: 'Graphite Pencil Art', size: 'A4', image: 'https://img.example/a.jpg', description: 'x', created_at: new Date('2026-01-02') }]);
}

test('the artwork page gets the list of delivery times from the settings', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: ART }, locals: { pricingCfg: CFG } });
  assert.equal(r.rendered.view, 'artwork-detail');
  assert.deepEqual(r.rendered.data.deliveryTimes, [{ name: 'India', days: '2' + DASH + '4 days' }, { name: 'Neighbours', days: '5' + DASH + '8 days' }, { name: 'Rest of the world', days: '10' + DASH + '15 days' }]);
  const none = await call('GET /portfolio/:id', { params: { id: ART }, locals: { pricingCfg: pricing.normalizeConfig({}) } });
  assert.deepEqual(none.rendered.data.deliveryTimes, []);
});

test('a problem with the settings never stops the artwork page', async () => {
  seed();
  const r = await call('GET /portfolio/:id', { params: { id: ART }, locals: { pricingCfg: { zones: 'broken', rest: null } } });
  assert.equal(r.rendered.view, 'artwork-detail', 'the page still opens');
  assert.deepEqual(r.rendered.data.deliveryTimes, []);
  const missing = await call('GET /portfolio/:id', { params: { id: ART }, locals: { pricingCfg: undefined } });
  assert.equal(missing.rendered.view, 'artwork-detail');
});

test('the artwork page uses the line once, in the place of the old sentence', () => {
  const v = read('views/artwork-detail.ejs');
  assert.equal((v.match(/include\('partials\/delivery-line'/g) || []).length, 1);
  assert.ok(!v.includes('🌍 Delivered worldwide'), 'the old sentence is gone from the page itself');
  assert.ok(/include\('partials\/delivery-line', \{ deliveryTimes: \(typeof deliveryTimes !== 'undefined' \? deliveryTimes : \[\]\), isOriginal: isOriginal \}\)/.test(v), 'the page passes what the line needs (an included view cannot see the page\'s own variables)');
  assert.ok(v.indexOf("partials/delivery-line") > v.indexOf("pdFrameOptions") && v.indexOf("partials/delivery-line") < v.indexOf('Real dimensions in cm'), 'under the size and frame choices, as before');
});

test('the line has no inline handlers, no raw output, and its tags are balanced', () => {
  const src = read('views/partials/delivery-line.ejs');
  assert.ok(!/\son[a-z]+\s*=/.test(src) && !/<%-/.test(src) && !/<script/i.test(src));
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g; let m, open = false, bad = 0;
  while ((m = re.exec(src))) { const t = m[0]; if (/^<%[=\-_#]?$/.test(t)) { if (open) bad += 1; open = true; } else { if (!open) bad += 1; open = false; } }
  assert.equal(bad, 0); assert.equal(open, false);
});

test('the shipping policy and this line agree: both read the same list', () => {
  const policy = read('views/shipping-policy.ejs');
  assert.ok(/deliveryTimes\.forEach/.test(policy));
  const src = read('routes/public.js');
  assert.ok(src.includes("deliveryTimes = pricing.deliveryTimes(await pricing.getConfig())") && src.includes('deliveryTimes = pricing.deliveryTimes(res.locals.pricingCfg)'));
});
