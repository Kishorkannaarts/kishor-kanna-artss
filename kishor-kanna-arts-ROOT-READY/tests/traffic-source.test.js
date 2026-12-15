// Where did the customer come from? The first clear origin (Instagram, Google, a friend's link, an ad link) is kept in the
// visitor's session and copied onto the order, the price request and the course enrolment. Shown in Admin > Analytics and
// as "via Instagram" on each order. Only a short label is kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call } = H;
const traffic = require('../services/traffic');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const reqOf = (query, referer, extra) => Object.assign({
  method: 'GET', path: '/', query: query || {}, session: {},
  get: (h) => ({ host: 'shop.test', referer: referer || '', 'user-agent': 'Mozilla/5.0 (iPhone)' }[String(h).toLowerCase()])
}, extra || {});
const run = (req) => { let nexted = false; traffic.middleware(req, {}, () => { nexted = true; }); assert.ok(nexted, 'the page always goes on loading'); return req.session.traffic; };

test('a link with ?utm_source names the source the way the owner typed it', () => {
  assert.equal(traffic.detect(reqOf({ utm_source: 'instagram' })).source, 'Instagram');
  assert.equal(traffic.detect(reqOf({ utm_source: 'WhatsApp', utm_medium: 'status', utm_campaign: 'diwali' })).campaign, 'diwali');
  assert.equal(traffic.detect(reqOf({ utm_source: 'my newsletter' })).source, 'My Newsletter');
  assert.equal(traffic.detect(reqOf({ utm_source: 'qr', utm_medium: 'print' })).source, 'QR code');
});

test('ad and friend links are recognised', () => {
  assert.equal(traffic.detect(reqOf({ gclid: 'abc' })).source, 'Google Ads');
  assert.equal(traffic.detect(reqOf({ fbclid: 'abc' })).source, 'Facebook / Instagram');
  const f = traffic.detect(reqOf({ ref: 'anita7' }));
  assert.equal(f.source, 'Friend link');
  assert.equal(f.campaign, 'ANITA7');
});

test('a referring website is named; our own site and an empty referrer say nothing', () => {
  assert.equal(traffic.detect(reqOf({}, 'https://www.google.com/search?q=charcoal+portrait')).source, 'Google search');
  assert.equal(traffic.detect(reqOf({}, 'https://www.google.co.in/')).source, 'Google search');
  assert.equal(traffic.detect(reqOf({}, 'https://l.instagram.com/?u=x')).source, 'Instagram');
  assert.equal(traffic.detect(reqOf({}, 'https://m.facebook.com/')).source, 'Facebook');
  assert.equal(traffic.detect(reqOf({}, 'https://chatgpt.com/')).source, 'AI assistant');
  assert.equal(traffic.detect(reqOf({}, 'https://gemini.google.com/app')).source, 'AI assistant', 'AI assistants are matched before Google');
  assert.equal(traffic.detect(reqOf({}, 'https://someblog.example.org/post')).source, 'someblog.example.org');
  assert.equal(traffic.detect(reqOf({}, 'https://shop.test/portfolio')), null, 'a click inside our own site is not a source');
  assert.equal(traffic.detect(reqOf({}, '')), null, 'a typed address tells us nothing');
  assert.equal(traffic.detect(reqOf({}, 'not a url')), null);
});

test('only a short harmless label is ever kept (no HTML, no long text)', () => {
  const s = traffic.detect(reqOf({ utm_source: '<script>alert(1)</script>instagram"', utm_campaign: 'x'.repeat(500) }));
  assert.ok(!/[<>"]/.test(s.source));
  assert.ok(s.campaign.length <= 60);
  assert.equal(traffic.detect(reqOf({ utm_source: { a: 1 } })), null, 'an object in the query is ignored');
  assert.equal(traffic.detect(reqOf({ utm_source: ['instagram', 'x'] })).source, 'Instagram');
});

test('the first source is kept; a link made on purpose replaces a weaker one; a plain referrer never replaces anything', () => {
  const session = {};
  let t = run(reqOf({}, 'https://www.google.com/', { session }));
  assert.equal(t.source, 'Google search');
  t = run(reqOf({}, 'https://www.facebook.com/', { session }));
  assert.equal(t.source, 'Google search', 'a later plain referrer does not replace the first');
  t = run(reqOf({ utm_source: 'instagram' }, '', { session }));
  assert.equal(t.source, 'Instagram', 'a link the owner made on purpose wins');
  t = run(reqOf({}, '', { session }));
  assert.equal(t.source, 'Instagram', 'a direct visit keeps what we know');
  assert.ok(t.at && t.landing === '/');
});

test('admin pages, other methods, crawlers and visitors without a session never set a source, and never break the page', () => {
  assert.equal(run(reqOf({ utm_source: 'instagram' }, '', { path: '/admin/orders' })), undefined);
  assert.equal(run(reqOf({ utm_source: 'instagram' }, '', { method: 'POST' })), undefined);
  assert.equal(run(reqOf({ utm_source: 'instagram' }, '', { get: (h) => ({ host: 'shop.test', 'user-agent': 'Googlebot/2.1' }[String(h).toLowerCase()]) })), undefined);
  let nexted = false;
  traffic.middleware({ method: 'GET', query: {}, get: () => '' }, {}, () => { nexted = true; });
  assert.ok(nexted, 'no session at all: still fine');
  nexted = false;
  traffic.middleware(null, {}, () => { nexted = true; });
  assert.ok(nexted, 'even a broken request does not stop the page');
});

test('the saved record says "Direct or unknown" when nothing was known', () => {
  assert.equal(traffic.snapshot({ session: {} }).source, 'Direct or unknown');
  assert.equal(traffic.snapshot(null).source, 'Direct or unknown');
  assert.equal(traffic.snapshot({ session: { traffic: { source: 'Instagram', medium: 'link', campaign: 'diwali', landing: '/portfolio' } } }).source, 'Instagram');
});

test('the Analytics summary counts each place, leaves out cancelled orders and counts old orders apart', () => {
  const orders = [
    { traffic_source: { source: 'Instagram' } }, { traffic_source: { source: 'Instagram' } }, { traffic_source: { source: 'Google search' } },
    { traffic_source: { source: 'Instagram' }, status: 'Cancelled' }, { status: 'Delivered' }, {}
  ];
  const s = traffic.summarize(orders);
  assert.deepEqual(s.rows.map((r) => [r.source, r.count, r.percent]), [['Instagram', 2, 67], ['Google search', 1, 33]]);
  assert.equal(s.recorded, 3);
  assert.equal(s.before, 2);
  assert.equal(traffic.summarize([]).rows.length, 0);
  assert.equal(traffic.summarize(null).max, 1);
});

// ---------------------------------------------------------------- the real order route
let seq = 0;
const photo = () => 'data:image/jpeg;base64,' + Buffer.from('photo-' + (++seq) + '-................').toString('base64');
const form = () => ({ name: 'Asha', phone: '9876510' + String(100 + seq), email: 'a' + seq + '@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
  address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'tok-' + seq, compressed_image_data: photo() });
function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 1000, A3: 2000 }, created_at: '2026-01-01' }]);
}

test('an order remembers the Instagram link the customer came in on', async () => {
  reset();
  const r = await call('POST /order', { body: form(), session: { traffic: { source: 'Instagram', medium: 'link', campaign: 'diwali', landing: '/portfolio', at: 'x' } } });
  assert.ok(r.rendered.data.success, 'order placed');
  const o = mongo.all('orders')[0];
  assert.equal(o.traffic_source.source, 'Instagram');
  assert.equal(o.traffic_source.campaign, 'diwali');
  assert.equal(o.traffic_source.landing, '/portfolio');
  assert.ok(!('at' in o.traffic_source), 'only the short label is saved');
});

test('an order from a visitor with no known origin says so', async () => {
  reset();
  await call('POST /order', { body: form() });
  assert.equal(mongo.all('orders')[0].traffic_source.source, 'Direct or unknown');
});

test('a price request (custom size) is saved with its source too', async () => {
  reset();
  const b = form(); b.size = 'Custom';
  const r = await call('POST /order', { body: b, session: { traffic: { source: 'Google search', medium: 'referral' } } });
  const o = mongo.all('orders')[0];
  assert.equal(o.quote_status, 'quote_requested');
  assert.equal(o.traffic_source.source, 'Google search');
  assert.equal(r.rendered.data.lead.type, 'quote_request');
});

test('the success page is told whether it was an order or a price request, so Analytics and Meta get the right event', async () => {
  reset();
  const r = await call('POST /order', { body: form() });
  assert.equal(r.rendered.data.lead.type, 'order');
  assert.equal(r.rendered.data.lead.value, Number(mongo.all('orders')[0].estimated_price), 'the value is what the customer was shown (price plus delivery)');
  assert.ok(r.rendered.data.lead.value >= 1000);
  assert.equal(r.rendered.data.lead.code, r.rendered.data.success);
});

// ---------------------------------------------------------------- pages and wiring
test('the success page fires one lead event, once, with nothing personal in it', () => {
  const v = read('views/order.ejs');
  assert.match(v, /gtag\('event', 'generate_lead'/);
  assert.match(v, /fbq\('track', 'Lead'/);
  assert.match(v, /sessionStorage\.getItem\('kka_lead_'/, 'a reload does not count twice');
  const script = v.slice(v.indexOf("kka_lead_") - 600, v.indexOf("kka_lead_") + 900);
  assert.ok(!/phone|email|name\b/.test(script.replace(/Nothing personal is sent: no name, phone, email or order ID\./, '')), 'no personal field is sent');
});

test('the website remembers sources on every page, and Analytics + the order list show them', () => {
  assert.match(read('server.js'), /app\.use\(traffic\.middleware\)/);
  assert.match(read('routes/orders.js'), /traffic_source: traffic\.snapshot\(req\)/);
  assert.equal((read('routes/academy.js').match(/traffic_source: traffic\.snapshot\(req\)/g) || []).length, 2, 'both enrolment inserts');
  assert.match(read('routes/admin/core.js'), /sources: traffic\.summarize\(allOrders/);
  assert.match(read('views/admin/analytics.ejs'), /Where Orders Come From/);
  assert.match(read('views/admin/orders.ejs'), /via <%= o\.traffic_source\.source %>/);
});
