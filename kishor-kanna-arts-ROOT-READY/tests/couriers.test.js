// A "Track on <courier>" button made automatically.
//   * when the owner types only the courier name and the tracking number (no link), a customer still gets a button to the courier's own page
//   * a link the owner typed is ALWAYS used instead
//   * a courier that is not on the list gets nothing (exactly as before)
//   * it shows on the Track Order page and in the shipped email, and fills {{tracking_url}} in the owner's own tracking email
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/admin/orders', 'routes/orders']);
const { mongo, call, mail, ADMIN } = H;
const couriers = require('../services/couriers');
const { buildJourney } = require('../services/journey');
const { buildMessage } = require('../services/messages');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { trackingLink, linkFor, cleanNumber } = couriers;

// ---------------------------------------------------------------- the courier names
test('every courier on the list is found by its everyday name', () => {
  const cases = [
    ['Delhivery', 'delhivery.com'], ['delhivery express', 'delhivery.com'], ['DELHIVERY', 'delhivery.com'],
    ['Blue Dart', 'bluedart.com'], ['BlueDart', 'bluedart.com'], ['blue-dart express', 'bluedart.com'], ['Bluedart Express', 'bluedart.com'],
    ['DTDC', 'dtdc.com'], ['dtdc express', 'dtdc.com'], ['D.T.D.C', 'dtdc.com'],
    ['India Post', 'indiapost.gov.in'], ['Speed Post', 'indiapost.gov.in'], ['speedpost', 'indiapost.gov.in'], ['India Speed Post', 'indiapost.gov.in'],
    ['Shiprocket', 'shiprocket.in'],
    ['FedEx', 'fedex.com'], ['Fedex Express', 'fedex.com'], ['FEDEX', 'fedex.com'],
    ['UPS', 'ups.com'], ['U.P.S', 'ups.com'], ['UPS Express', 'ups.com'],
    ['DHL', 'dhl.com'], ['DHL Express', 'dhl.com'], ['dhl express india', 'dhl.com']
  ];
  for (const [name, host] of cases) {
    const r = trackingLink(name, 'AB123456789');
    assert.ok(r, name + ' should be found');
    assert.ok(new URL(r.url).hostname.endsWith(host), name + ' -> ' + r.url);
    assert.equal(new URL(r.url).protocol, 'https:');
  }
});

test('the courier word is found even with other words around it', () => {
  const cases = [['Via DTDC', 'DTDC'], ['Courier - Delhivery', 'Delhivery'], ['Sent by Blue Dart', 'Blue Dart'], ['Shipped with FedEx', 'FedEx'], ['Order via Shiprocket', 'Shiprocket'],
    ['Registered India Post', 'India Post'], ['Local Speed Post office', 'India Post'], ['My DTDC agent', 'DTDC']];
  for (const [typed, shown] of cases) assert.equal(trackingLink(typed, 'AB123456789').name, shown, typed);
});

test('digits and extra marks inside a name are not ignored', () => {
  assert.equal(trackingLink('DT2DC', 'AB123456789'), null);
  assert.equal(trackingLink('Blue2Dart', 'AB123456789'), null);
  assert.equal(trackingLink('D.T.D.C.', 'AB123456789').name, 'DTDC');
  assert.equal(trackingLink('Blue-Dart', 'AB123456789').name, 'Blue Dart');
});

test('the button says the courier name the customer knows', () => {
  const names = { Delhivery: 'Delhivery', bluedart: 'Blue Dart', dtdc: 'DTDC', 'speed post': 'India Post', shiprocket: 'Shiprocket', fedex: 'FedEx', ups: 'UPS', dhl: 'DHL' };
  for (const [typed, shown] of Object.entries(names)) assert.equal(trackingLink(typed, 'AB123456789').name, shown, typed);
});

test('a courier that is not on the list, or a name that only looks similar, gets nothing', () => {
  for (const name of ['Local Courier', 'Professional Couriers', 'Anjani', 'Gati', 'ST Courier', 'Hand delivery', 'By hand', 'Upstairs Couriers', 'Upsilon', 'Dhlx', 'My DHL', 'Mail', '', '   ', null, undefined, 0, {}, [], ['DTDC']]) {
    assert.equal(trackingLink(name, 'AB123456789'), null, JSON.stringify(name));
  }
});

test('the short names UPS and DHL must start the name, so ordinary words are not mistaken for them', () => {
  for (const name of ['Groups Express', 'Pickups', 'Setups Courier', 'Via UPS', 'Via DHL', 'Handhl', 'Cups and mugs', 'Gadhl']) assert.equal(trackingLink(name, 'AB123456789'), null, name);
  assert.equal(trackingLink('UPS', 'AB123456789').name, 'UPS');
});

test('a name that only starts like a courier word is not mistaken for it', () => {
  assert.equal(trackingLink('Upsetters', 'AB123456789'), null);
  assert.equal(trackingLink('UPSC Couriers', 'AB123456789'), null);
  assert.equal(trackingLink('Fedex Ground', 'AB123456789').name, 'FedEx', 'extra words after the courier name are fine');
  assert.equal(trackingLink('DHL eCommerce', 'AB123456789').name, 'DHL');
});

// ---------------------------------------------------------------- the tracking number
test('no usable tracking number means no button', () => {
  for (const n of ['', '   ', null, undefined, 'ab', 'a b', '12', '<script>', 'AB12 !', 'AB/123', 'x'.repeat(41), {}, [], ['AB123456'], () => 1, 1.5e300 && NaN]) {
    assert.equal(trackingLink('DTDC', n), null, JSON.stringify(n));
  }
});

test('a number typed with spaces or dashes is cleaned, a number of any other sort is refused', () => {
  assert.equal(cleanNumber(' 1234 5678 90 '), '1234567890');
  assert.equal(cleanNumber('D-123-456'), 'D-123-456');
  assert.equal(cleanNumber('abcd'), 'abcd');
  assert.equal(cleanNumber('abc'), '');
  assert.equal(cleanNumber('x'.repeat(40)), 'x'.repeat(40));
  assert.equal(cleanNumber('x'.repeat(41)), '');
  assert.equal(cleanNumber(123456789), '123456789');
  assert.equal(cleanNumber('12345 \n 6789'), '123456789');
  assert.equal(cleanNumber('12345.6789'), '');
  assert.equal(cleanNumber('12345;6789'), '');
});

// ---------------------------------------------------------------- where the link goes
test('FedEx, UPS and DHL links carry the number, so the customer lands on the answer', () => {
  assert.equal(trackingLink('FedEx', '794644790138').url, 'https://www.fedex.com/apps/fedextrack/?action=track&tracknumbers=794644790138');
  assert.equal(trackingLink('UPS', '1Z999AA10123456784').url, 'https://www.ups.com/track?tracknum=1Z999AA10123456784');
  assert.equal(trackingLink('DHL', '1234567890').url, 'https://www.dhl.com/global-en/home/tracking.html?tracking-id=1234567890');
  for (const n of ['794644790138', '1Z999AA10123456784']) assert.equal(trackingLink('FedEx', n).direct, true);
});

test('the other couriers open their own tracking page', () => {
  const r = {
    delhivery: 'https://www.delhivery.com/tracking', bluedart: 'https://www.bluedart.com/tracking', dtdc: 'https://www.dtdc.com/track-your-shipment/',
    'india post': 'https://www.indiapost.gov.in/', shiprocket: 'https://www.shiprocket.in/shipment-tracking/'
  };
  for (const [name, url] of Object.entries(r)) {
    const got = trackingLink(name, 'AB123456789');
    assert.equal(got.url, url, name);
    assert.equal(got.direct, false, name);
  }
});

test('the number cannot break out of the link', () => {
  // only letters, digits and dashes are allowed through, so there is nothing to escape; this proves it for the three links that carry the number
  for (const name of ['FedEx', 'UPS', 'DHL']) {
    for (const bad of ['1234&evil=1', '1234#x', '1234?x=1', '1234/../x', '12 34;x', 'a%20b', 'ab"cd', "ab'cd"]) {
      const r = trackingLink(name, bad);
      assert.equal(r, null, name + ' ' + bad);
    }
    const ok = trackingLink(name, 'AB-123-456').url;
    assert.ok(/[?&](tracknumbers|tracknum|tracking-id)=AB-123-456$/.test(ok), ok);
  }
});

test('every link made is a plain https web address with nothing extra', () => {
  for (const name of ['Delhivery', 'Blue Dart', 'DTDC', 'India Post', 'Shiprocket', 'FedEx', 'UPS', 'DHL']) {
    const u = trackingLink(name, 'AB123456789').url;
    assert.ok(/^https:\/\/[a-z.]+\/\S*$/.test(u), u);
    assert.ok(!/\s|<|>|"|'/.test(u), u);
  }
});

// ---------------------------------------------------------------- the owner's own link wins
test('a link the owner typed is always used, whatever the courier', () => {
  for (const name of ['DTDC', 'FedEx', 'Local Courier', '']) {
    const r = linkFor('https://track.example.com/abc', name, 'AB123456789');
    assert.deepEqual(r, { url: 'https://track.example.com/abc', name: '' }, name);
  }
  assert.deepEqual(linkFor('  http://t.example.com/x  ', 'DTDC', 'AB123456789'), { url: 'http://t.example.com/x', name: '' });
});

test('with no link typed, the courier page is used, and an unusable typed link is ignored', () => {
  assert.deepEqual(linkFor('', 'DTDC', 'AB123456789'), { url: 'https://www.dtdc.com/track-your-shipment/', name: 'DTDC' });
  assert.deepEqual(linkFor(undefined, 'DTDC', 'AB123456789'), { url: 'https://www.dtdc.com/track-your-shipment/', name: 'DTDC' });
  assert.deepEqual(linkFor(null, 'DTDC', 'AB123456789'), { url: 'https://www.dtdc.com/track-your-shipment/', name: 'DTDC' });
  // not a web address (could be a script or a phone number typed by mistake): ignored, the courier page is used instead
  for (const bad of ['javascript:alert(1)', 'ftp://x.example.com/a', 'D1234567', 'www.example.com/track', 'https://', 'https:// x', 'data:text/html,hi', 5, {}, ['https://x.example.com'],
    'https://example.com/a b', 'https://example.com/a\nb', 'https://example.com/a\tb', 'see https://example.com/a']) {
    assert.deepEqual(linkFor(bad, 'DTDC', 'AB123456789'), { url: 'https://www.dtdc.com/track-your-shipment/', name: 'DTDC' }, JSON.stringify(bad));
  }
});

test('nothing to link to gives null', () => {
  assert.equal(linkFor('', 'Local Courier', 'AB123456789'), null);
  assert.equal(linkFor('', 'DTDC', ''), null);
  assert.equal(linkFor('', '', ''), null);
  assert.equal(linkFor(undefined, undefined, undefined), null);
});

// ---------------------------------------------------------------- the Track Order page
const NOW = Date.parse('2026-12-18T10:00:00+05:30');
const at = (d) => '2026-12-' + d + 'T10:00:00+05:30';
const shipped = (over) => Object.assign({
  order_code: 'KKA-123456-AB3DE', flow_status: 'Shipped', status: 'Shipped', size: 'A3', art_type: 'Pencil Art', created_at: at('01'), dispatched_at: at('15'),
  flow_history: [{ from: 'Packing', to: 'Shipped', at: at('15'), by: 'admin', note: '' }]
}, over || {});
const stepOf = (j, key) => j.steps.find((s) => s.key === key);

test('Track Order: a known courier with no link gets a "Track on ..." button', () => {
  const j = buildJourney(shipped({ courier_name: 'DTDC', tracking_number: 'D1234567', tracking_url: '' }), { now: NOW });
  assert.deepEqual(stepOf(j, 'shipped').action, { label: 'Track on DTDC', href: 'https://www.dtdc.com/track-your-shipment/', external: true });
  const f = buildJourney(shipped({ courier_name: 'FedEx', tracking_number: '794644790138' }), { now: NOW });
  assert.deepEqual(stepOf(f, 'shipped').action, { label: 'Track on FedEx', href: 'https://www.fedex.com/apps/fedextrack/?action=track&tracknumbers=794644790138', external: true });
});

test('Track Order: a typed link is used as before', () => {
  const j = buildJourney(shipped({ courier_name: 'DTDC', tracking_number: 'D1234567', tracking_url: 'https://track.example.com/abc' }), { now: NOW });
  assert.deepEqual(stepOf(j, 'shipped').action, { label: 'Track your parcel', href: 'https://track.example.com/abc', external: true });
});

test('Track Order: a courier that is not on the list, or no number, gets no button', () => {
  assert.ok(!stepOf(buildJourney(shipped({ courier_name: 'Local Courier', tracking_number: 'D1234567' }), { now: NOW }), 'shipped').action);
  assert.ok(!stepOf(buildJourney(shipped({ courier_name: 'DTDC', tracking_number: '' }), { now: NOW }), 'shipped').action);
  assert.ok(!stepOf(buildJourney(shipped({}), { now: NOW }), 'shipped').action);
});

test('Track Order: only a typed link that is a real web address is used as the owner typed it', () => {
  const j = buildJourney(shipped({ courier_name: 'DTDC', tracking_number: 'D1234567', tracking_url: 'javascript:alert(1)' }), { now: NOW });
  const a = stepOf(j, 'shipped').action;
  assert.ok(!a || /^https:\/\//.test(a.href), JSON.stringify(a));
});

test('Track Order: no button before it ships or after it is delivered unless the order has a link, as before', () => {
  const early = buildJourney({ order_code: 'KKA-123456-AB3DE', flow_status: 'Packing', status: 'Packing', size: 'A3', art_type: 'Pencil Art', created_at: at('01'), courier_name: 'DTDC', tracking_number: 'D1234567', flow_history: [] }, { now: NOW });
  assert.ok(!stepOf(early, 'shipped').action);
});

// ---------------------------------------------------------------- the shipped email
const shippedEmail = (c) => buildMessage('shipped', Object.assign({ orderCode: 'KKA-123456-AB3DE', name: 'Meera', siteName: 'Kishor Kanna Arts', trackUrl: 'https://shop.example.com/track-order', courier: 'DTDC', trackingNumber: 'D1234567', trackingUrl: '' }, c || {}));

test('the shipped email has a courier button when no link was typed', () => {
  const html = shippedEmail().email.html;
  assert.ok(html.includes('Track on DTDC'), html);
  assert.ok(html.includes('href="https://www.dtdc.com/track-your-shipment/"'), html);
  assert.ok(html.includes('Order status'), 'the Order status button is still there');
});

test('the shipped email uses a typed link, and shows nothing extra for a courier that is not listed', () => {
  const typed = shippedEmail({ trackingUrl: 'https://track.example.com/abc' }).email.html;
  assert.ok(typed.includes('Track the parcel') && typed.includes('href="https://track.example.com/abc"'), typed);
  assert.ok(!typed.includes('Track on DTDC'), 'a typed link is not doubled');
  const none = shippedEmail({ courier: 'Local Courier' }).email.html;
  assert.ok(!none.includes('Track on') && !none.includes('Track the parcel'), none);
  assert.ok(none.includes('Order status'));
});

// ---------------------------------------------------------------- the real buttons
function readyToShip(over) {
  mongo.reset(); mail.length = 0;
  mongo.seed('orders', [Object.assign({ _id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', country: 'India',
    status: 'Packing', flow_status: 'Packing', estimated_price: 2000, qc_passed: true }, over || {})]);
  mongo.seed('payment_transactions', [{ _id: 't1', type: 'payment', provider: 'upi_manual', stage: 'advance', order_id: 'o1', order_code: 'KKA-100001-AAAAA', amount_minor: 200000 }]);
}
const shippedMail = () => mail.filter((m) => /has been shipped/.test(m.subject));

test('the tracking form: no link typed, the customer email carries the courier button', async () => {
  readyToShip();
  const r = await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'Blue Dart', tracking_number: '5551234567', tracking_url: '' }, session: ADMIN });
  assert.equal(mongo.all('orders')[0].flow_status, 'Shipped', r.redirected || '');
  assert.equal(shippedMail().length, 1);
  assert.ok(shippedMail()[0].html.includes('Track on Blue Dart') && shippedMail()[0].html.includes('href="https://www.bluedart.com/tracking"'), shippedMail()[0].html);
  assert.equal(mongo.all('orders')[0].tracking_url, '', 'what the owner typed is stored exactly as typed');
});

test('the tracking form: a typed link is kept and used', async () => {
  readyToShip();
  await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'Blue Dart', tracking_number: '5551234567', tracking_url: 'https://track.example.com/abc' }, session: ADMIN });
  assert.equal(mongo.all('orders')[0].tracking_url, 'https://track.example.com/abc');
  const html = shippedMail()[0].html;
  assert.ok(html.includes('href="https://track.example.com/abc"') && !html.includes('Track on Blue Dart'), html);
});

test('the tracking form: a courier that is not listed still ships, with no extra button', async () => {
  readyToShip();
  await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'Local Courier', tracking_number: 'L77', tracking_url: '' }, session: ADMIN });
  assert.equal(mongo.all('orders')[0].flow_status, 'Shipped');
  assert.equal(shippedMail().length, 1);
  assert.ok(!shippedMail()[0].html.includes('Track on'), shippedMail()[0].html);
});

test("the owner's own tracking email uses a link the owner typed, not the courier page", async () => {
  readyToShip({ status: 'Packing', flow_status: undefined });
  const tmpl = { tmpl_tracking_subject: 'Shipped {{order_code}}', tmpl_tracking_body: 'Hello {{name}}, your parcel: {{tracking_url}}', site_name: 'KK' };
  await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'DTDC', tracking_number: 'D1234567', tracking_url: 'https://track.example.com/abc' }, session: ADMIN, locals: { settings: tmpl } });
  const sent = mail.find((m) => /Shipped KKA-100001-AAAAA/.test(m.subject));
  assert.ok(sent, JSON.stringify(mail.map((m) => m.subject)));
  assert.ok(sent.html.includes('https://track.example.com/abc') && !sent.html.includes('dtdc.com'), sent.html);
});

test("the owner's own tracking email can use {{tracking_url}} and gets the courier page when no link was typed", async () => {
  readyToShip({ status: 'Packing', flow_status: undefined });
  mongo.seed('settings', [{ key: 'tmpl_tracking_subject', value: 'Shipped {{order_code}}' }, { key: 'tmpl_tracking_body', value: 'Hello {{name}}, your parcel: {{tracking_url}}' }]);
  const r = await call('POST /admin/orders/:id/tracking', { params: { id: 'o1' }, body: { courier_name: 'DTDC', tracking_number: 'D1234567', tracking_url: '' }, session: ADMIN, locals: { settings: { tmpl_tracking_subject: 'Shipped {{order_code}}', tmpl_tracking_body: 'Hello {{name}}, your parcel: {{tracking_url}}', site_name: 'KK' } } });
  const sent = mail.find((m) => /Shipped KKA-100001-AAAAA/.test(m.subject));
  assert.ok(sent, JSON.stringify(mail.map((m) => m.subject)) + ' ' + (r.redirected || ''));
  assert.ok(sent.html.includes('https://www.dtdc.com/track-your-shipment/'), sent.html);
});

// ---------------------------------------------------------------- the files
test('the courier file is small, pure and checks the number', () => {
  const src = read('services/couriers.js');
  assert.ok(!/require\(/.test(src), 'no requires: it is pure');
  assert.ok(!/Date\.now|Math\.random|process\.env|fetch\(|http\.request|https\.request/.test(src), 'no clock, no randomness, no network');
  assert.deepEqual(Object.keys(couriers).sort(), ['RULES', 'cleanNumber', 'linkFor', 'trackingLink']);
  assert.ok(couriers.RULES.length >= 8);
  for (const r of couriers.RULES) {
    assert.ok(r.id && r.name && r.test instanceof RegExp, r.id);
    assert.ok(typeof r.link === 'function' || /^https:\/\//.test(r.page), r.id + ' has a link or a page');
    if (r.page) assert.ok(/^https:\/\/[a-z.]+\//.test(r.page), r.page);
  }
});

test('the admin tracking page names every listed courier next to the link box and says a typed link wins', () => {
  const v = read('views/admin/tracking.ejs');
  const note = (v.match(/<small[^>]*>([^<]*leave this empty[^<]*)<\/small>/i) || [])[1] || '';
  assert.ok(note, 'the note is under the Tracking Link box');
  for (const r of couriers.RULES) assert.ok(note.includes(r.name), r.name + ' is named in the note: ' + note);
  assert.ok(/A link typed here is always used instead/.test(note));
});
