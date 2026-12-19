// The one-tap "Track my order" link (services/track-link.js, GET /track/:code/:token), played through the REAL routes.
//   * the link is private: only this website can make it, it is not the invoice link, and a wrong one shows nothing
//   * a good link opens the order without the phone number, but only LOOKS: nothing is saved, and approving the
//     artwork still needs the emailed code (a link that was forwarded cannot approve anything)
//   * the emails we send (order received, artwork ready, workflow messages) carry that link, and the link in the email opens the order
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

// The live site always has SESSION_SECRET set. With it set, the invoice link and the Track link are made from the very same secret,
// so only the way each is made can keep them apart (that is what the first test checks).
process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';

const H = boot(['routes/orders', 'routes/admin/orders', 'routes/public']);
const { mongo, call, mail, ADMIN, settle } = H;
const trackLink = require('../services/track-link');
const invoiceSvc = require('../services/invoice');
const orderflow = require('../services/orderflow');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';
const A = { _id: 'o1', order_code: 'KKA-100001-AAAAA', name: 'Meera Rao', phone: '9876500002', email: '', status: 'Received', created_at: '2026-12-01T10:00:00.000Z' };
const B = { _id: 'o2', order_code: 'KKA-100002-BBBBB', name: 'Ravi Kumar', phone: '9876500003', email: 'ravi@example.com', status: 'Artwork Sent - Awaiting Confirmation',
  final_artwork_image: FINAL, customer_confirmed: false, created_at: '2026-12-02T10:00:00.000Z' };
const idOf = (o) => String(o._id);
const withId = (o) => Object.assign({ id: idOf(o) }, o);
const tokenOf = (o) => trackLink.tokenFor(withId(o));
const open = (code, token) => call('GET /track/:code/:token', { params: { code, token } });
const snapshot = () => JSON.stringify(['orders', 'track_otps', 'notifications', 'message_log'].map((c) => mongo.all(c)));

function reset(rows) {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('track_otps', 'order_id');
  mongo.seed('orders', (rows || [A, B]).map((r) => Object.assign({}, r)));
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mail.length = 0;
  delete process.env.NOTIFY_EMAIL;
}

// ---------------------------------------------------------------- the link itself
test('the signature is long, repeatable, different for every order, and not the invoice signature', () => {
  const t = tokenOf(A);
  assert.match(t, /^[0-9a-f]{32}$/);
  assert.equal(t, tokenOf(A), 'the same order always gets the same link, so a link in an old email keeps working');
  assert.notEqual(t, tokenOf(B));
  assert.notEqual(t, invoiceSvc.tokenFor(withId(A)), 'an invoice link must never open Track Order, and the other way round');
  assert.notEqual(tokenOf(A), tokenOf(Object.assign({}, A, { order_code: 'KKA-100001-AAAAB' })), 'the code is part of the signature');
  assert.equal(trackLink.tokenFor(null), '');
  assert.equal(trackLink.tokenFor({ order_code: 'X' }), '', 'no order id yet: no link');
  assert.equal(trackLink.tokenFor({ id: '1' }), '');
});

test('only the exact signature is accepted', () => {
  const o = withId(A), t = trackLink.tokenFor(o);
  assert.equal(trackLink.isValidToken(o, t), true);
  for (const bad of ['', t.slice(1), t + '0', t.toUpperCase(), t.replace(/.$/, (c) => (c === '0' ? '1' : '0')), ' ' + t, 'undefined', null, undefined, 123, [t], { t }, trackLink.tokenFor(withId(B)), invoiceSvc.tokenFor(o)]) {
    assert.equal(trackLink.isValidToken(o, bad), false, JSON.stringify(bad));
  }
  assert.equal(trackLink.isValidToken(null, t), false);
  assert.equal(trackLink.isValidToken({ order_code: 'X' }, ''), false, 'an order with no id cannot be opened by an empty signature');
});

test('a changed website secret stops old links (they show the normal form), and the secret decides the signature', () => {
  const was = process.env.SESSION_SECRET;
  try {
    process.env.SESSION_SECRET = 'secret-one'; const one = trackLink.tokenFor(withId(A));
    process.env.SESSION_SECRET = 'secret-two'; const two = trackLink.tokenFor(withId(A));
    assert.notEqual(one, two);
    assert.equal(trackLink.isValidToken(withId(A), one), false);
  } finally { if (was === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = was; }
});

test('the address for a message: the private link, or the old Order ID link when none can be made', () => {
  const o = withId(A);
  assert.equal(trackLink.urlFor(o, 'https://shop.test/'), 'https://shop.test/track/KKA-100001-AAAAA/' + tokenOf(A));
  assert.equal(trackLink.urlFor(o, 'https://shop.test'), trackLink.urlFor(o, 'https://shop.test///'), 'no double slash');
  assert.equal(trackLink.publicPath(o), '/track/KKA-100001-AAAAA/' + tokenOf(A));
  assert.equal(trackLink.urlFor({ order_code: 'KKA-1 2&3' }, 'https://shop.test'), 'https://shop.test/track-order?order_code=KKA-1%202%263', 'no id: the old link, safely written');
  assert.equal(trackLink.urlFor(null, 'https://shop.test'), 'https://shop.test/track-order');
  assert.equal(trackLink.urlFor({ id: 'x', order_code: 'A B' }, '').startsWith('/track/A%20B/'), true, 'the order code is written safely');
});

// ---------------------------------------------------------------- opening it
test('a good link opens the order straight away, with no phone number, and is kept private', async () => {
  reset();
  const r = await open(A.order_code, tokenOf(A));
  assert.equal(r.rendered.view, 'track-order');
  assert.equal(r.rendered.data.searched, true);
  assert.equal(r.rendered.data.order.order_code, A.order_code);
  assert.equal(r.rendered.data.order.name, 'Meera Rao');
  assert.equal(r.rendered.data.linkNote, undefined, 'no "could not be opened" note');
  assert.ok(r.rendered.data.journey, 'the same journey as after typing the phone number');
  assert.match(r.headers['cache-control'], /no-store/);
  assert.match(r.headers['cache-control'], /private/);
  assert.match(r.headers['x-robots-tag'], /noindex/);
});

test('the same page as typing the phone number: opening by link and by phone show the same order and journey', async () => {
  reset();
  const byLink = await open(B.order_code, tokenOf(B));
  // the private link also lets the customer see their photos and delivery details, so the phone-number page is compared once it may show them too
  const byPhone = await call('POST /track-order', { session: { trackLink: { [B.order_code]: Date.now() + 60000 } }, body: { order_code: B.order_code, phone: B.phone } });
  const strip = (r) => JSON.stringify(Object.assign({}, r.rendered.data, { order: undefined }));
  assert.equal(strip(byLink), strip(byPhone));
  assert.deepEqual(byLink.rendered.data.order, byPhone.rendered.data.order);
});

test('every wrong link looks the same and shows nothing about any order', async () => {
  reset();
  const good = tokenOf(A);
  const wrong = [
    [A.order_code, '0'.repeat(32)], [A.order_code, good.slice(0, 31)], [A.order_code, good + 'a'], [A.order_code, good.toUpperCase()],
    [A.order_code, tokenOf(B)], [A.order_code, invoiceSvc.tokenFor(withId(A))], [B.order_code, good],
    ['KKA-999999-ZZZZZ', good], ['KKA-999999-ZZZZZ', '0'.repeat(32)], ['', good], [' ' + A.order_code + ' x', good], ['{"$ne":null}', good]
  ];
  let first = null;
  for (const [code, token] of wrong) {
    const r = await open(code, token);
    assert.equal(r.rendered.view, 'track-order', code + ' ' + token);
    assert.equal(r.rendered.data.order, null, 'no order: ' + code + ' ' + token);
    assert.equal(r.rendered.data.searched, false, 'the plain form, not "no order found"');
    assert.equal(r.rendered.data.linkNote, true);
    assert.equal(r.rendered.data.otpNeeded, false);
    assert.equal(r.rendered.data.maskedEmail, '');
    const shown = JSON.stringify(r.rendered.data);
    for (const secret of [A.phone, B.phone, 'Meera', 'Ravi', 'ravi@example.com', FINAL]) assert.equal(shown.includes(secret), false, secret + ' must not leak');
    // The only thing that differs is the Order ID the customer's own link already contained.
    const sameShape = JSON.stringify(Object.assign({}, r.rendered.data, { presetOrderCode: '' }));
    if (first === null) first = sameShape; else assert.equal(sameShape, first);
    assert.match(r.headers['cache-control'], /no-store/);
  }
});

test('a link that cannot be opened still helps: the Order ID is filled in and the notice says what to do', () => {
  const view = read('views/track-order.ejs');
  assert.match(view, /<% if \(typeof linkNote !== 'undefined' && linkNote\) \{ %><div class="alert alert-error"[^>]*>That link could not be opened\. Please type your Order ID and phone number below\.<\/div><% \} %>/);
  const at = view.indexOf('That link could not be opened');
  assert.ok(at > view.indexOf('<form action="/track-order" method="POST"') && at < view.indexOf('name="order_code"'), 'inside the form, above the Order ID box, so it is as wide as the boxes');
  assert.match(view, /name="order_code" value="<%= typeof presetOrderCode/, 'the Order ID box is filled in from the link');
});

// ---------------------------------------------------------------- what the link may and may not do
test('the link only looks: nothing is saved, no code is sent, and the visit does not count as verified', async () => {
  reset();
  const before = snapshot();
  const r = await open(B.order_code, tokenOf(B));
  assert.equal(snapshot(), before, 'the database is exactly as it was');
  assert.equal(mail.length, 0, 'no email is sent by opening it');
  assert.equal(!!(r.req.session.trackVerified && r.req.session.trackVerified[B.order_code]), false, 'opening the link does not skip the emailed code');
  assert.equal(r.rendered.data.order.customer_confirmed, false);
  await open(B.order_code, tokenOf(B));
  assert.equal(snapshot(), before, 'and again');
});

test('an order with an email still asks for the emailed code before it can be approved, even when opened by link', async () => {
  reset();
  const r = await open(B.order_code, tokenOf(B));
  assert.equal(r.rendered.data.otpNeeded, true);
  assert.equal(r.rendered.data.maskedEmail, 'ra**@example.com');
  // The forms on that page are the same as always: they carry the Order ID and phone and go to the same routes. Pressing Confirm
  // without the code does nothing.
  const confirm = await call('POST /track-order/confirm', { body: { order_code: B.order_code, phone: B.phone }, session: r.req.session });
  assert.equal(mongo.get('orders', 'o2').customer_confirmed, false, 'not approved');
  assert.equal(mongo.get('orders', 'o2').status, 'Artwork Sent - Awaiting Confirmation');
  assert.equal(confirm.rendered.data.otpNeeded, true);
  const change = await call('POST /track-order/revision', { body: { order_code: B.order_code, phone: B.phone, revision_message: 'Make it brighter' }, session: r.req.session });
  assert.equal(!!(mongo.get('orders', 'o2').revision_requests || []).length, false, 'no change request without the code');
  assert.equal(change.rendered.data.otpNeeded, true);
});

test('an order with no email keeps working the way it always did (the link opens it, the phone-only rule is unchanged)', async () => {
  reset([Object.assign({}, A, { status: 'Artwork Sent - Awaiting Confirmation', final_artwork_image: FINAL, customer_confirmed: false })]);
  const r = await open(A.order_code, tokenOf(A));
  assert.equal(r.rendered.data.otpNeeded, false);
  const byPhone = await call('POST /track-order', { body: { order_code: A.order_code, phone: A.phone } });
  assert.equal(byPhone.rendered.data.otpNeeded, false);
});

test('the link is only for looking: the page it opens has no way to approve without the phone-and-code routes, and old links still work', async () => {
  reset();
  const old = await call('GET /track-order', { query: { order_code: A.order_code } });
  assert.equal(old.rendered.data.presetOrderCode, A.order_code, 'the old Order ID link still fills in the form');
  assert.equal(old.rendered.data.order, null);
  const routeSource = read('routes/orders.js');
  const handler = routeSource.slice(routeSource.indexOf("app.get('/track/:code/:token'"), routeSource.indexOf("app.get('/invoice/:code/:token'"));
  assert.match(handler, /isValidToken\(order, req\.params\.token\)/);
  assert.equal(/updateById|updateOne|insertOne|sendMail|trackVerified|sendOtp/.test(handler), false, 'the handler changes nothing and sends nothing');
});

test('search engines are told to stay away from the private links', async () => {
  const r = await call('GET /robots.txt');
  assert.match(String(r.sent), /Disallow: \/track\/\n/);
  assert.match(String(r.sent), /Disallow: \/track-order\n/);
});

// ---------------------------------------------------------------- the emails carry it
const linkIn = (html) => (/https:\/\/shop\.test\/track\/[^"'\s<)]+/.exec(String(html)) || [])[0] || '';
const pathOf = (url) => { const m = /\/track\/([^/]+)\/([^/?#]+)$/.exec(url); return m ? { code: decodeURIComponent(m[1]), token: m[2] } : null; };

test('the "order received" email has the private link, and the link in it opens the order', async () => {
  reset([]);
  const settings = { site_name: 'KKA', tmpl_order_received_subject: 'Got it {{order_code}}', tmpl_order_received_body: 'Track: {{track_url}}' };
  const r = await call('POST /order', { locals: { settings }, body: { name: 'Asha', phone: '9876543210', email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'tl-1', compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' } });
  assert.ok(r.rendered.data.success, JSON.stringify(r.rendered.data.error));
  const row = mongo.all('orders').find((o) => o.order_code === r.rendered.data.success);
  const sent = mail.find((m) => m.to === 'asha@example.com');
  assert.ok(sent, 'the customer was emailed');
  const url = linkIn(sent.html);
  assert.equal(url, 'https://shop.test/track/' + encodeURIComponent(row.order_code) + '/' + trackLink.tokenFor(Object.assign({ id: String(row._id) }, row)));
  const p = pathOf(url);
  const opened = await open(p.code, p.token);
  assert.equal(opened.rendered.data.order.order_code, row.order_code, 'the link in the email opens that order');
});

test('the "your artwork is ready" email has the private link, and it opens the order that is waiting for approval', async () => {
  reset([Object.assign({}, B, { final_artwork_image: FINAL })]);
  const settings = { site_name: 'KKA', tmpl_artwork_ready_subject: 'Ready {{order_code}}', tmpl_artwork_ready_body: 'See {{artwork_image}} then {{track_url}}' };
  const r = await call('POST /admin/orders/:id/send-artwork', { params: { id: 'o2' }, session: ADMIN, body: { note: 'Hope you love it' }, locals: { settings } });
  assert.ok(r.redirected, 'sent');
  const sent = mail.find((m) => m.to === 'ravi@example.com');
  assert.ok(sent, 'emailed');
  const url = linkIn(sent.html);
  assert.equal(url, 'https://shop.test/track/' + B.order_code + '/' + tokenOf(B));
  const p = pathOf(url);
  const opened = await open(p.code, p.token);
  assert.equal(opened.rendered.data.order.final_artwork_image, FINAL);
  assert.equal(opened.rendered.data.order.customer_confirmed, false, 'waiting for approval: the box shows at the top of this page');
});

test('the other order emails the admin buttons send also carry it (status, advance, reject, balance, shipped)', async () => {
  // An older order (placed before the UPI workflow): it has an advance amount and no workflow status, which is what these buttons are for.
  reset([Object.assign({}, A, { email: 'meera@example.com', status: 'Received', advance_amount: '500', estimated_price: '1500' })]);
  const tpl = (n) => ({ ['tmpl_' + n + '_subject']: n + ' {{order_code}}', ['tmpl_' + n + '_body']: 'Go: {{track_url}}' });
  const settings = Object.assign({ site_name: 'KKA', default_payment_link: 'https://pay.test/x' }, tpl('status_update'), tpl('advance'), tpl('reject'), tpl('balance'), tpl('shipped'));
  const want = 'https://shop.test/track/' + A.order_code + '/' + tokenOf(A);
  const tries = [
    ['POST /admin/orders/:id/advance', { amount: '500', payment_link: 'https://pay.test/a' }],
    ['POST /admin/orders/:id/advance-paid', {}],
    ['POST /admin/orders/:id/status', { status: 'Confirmed' }],
    ['POST /admin/orders/:id/reject', { reason: 'busy' }],
    ['POST /admin/orders/:id/balance', { amount: '700', payment_link: 'https://pay.test/b' }],
    ['POST /admin/orders/:id/shipped', {}]
  ];
  let checked = 0;
  for (const [key, body] of tries) {
    mail.length = 0;
    const r = await call(key, { params: { id: 'o1' }, session: ADMIN, body, locals: { settings } });
    await settle();
    const sent = mail.find((m) => m.to === 'meera@example.com');
    if (!sent) { assert.ok(/shipped/.test(key) && /cannot be shipped|dispatch/i.test(decodeURIComponent(r.redirected || '')), key + ' sent nothing and gave no reason: ' + r.redirected); continue; }
    assert.equal(linkIn(sent.html), want, key);
    checked += 1;
  }
  assert.ok(checked >= 5, 'at least advance, advance-paid, status, reject and balance really sent an email (' + checked + ')');
});

test('the messages sent as an order moves along (workflow emails) carry it', async () => {
  reset([Object.assign({}, A, { email: 'meera@example.com', flow_status: 'In Production' })]);
  mail.length = 0;
  await orderflow.notifyEvent(withId(Object.assign({}, A, { email: 'meera@example.com', flow_status: 'In Production' })), 'shipped', { courier: 'DTDC', trackingNumber: 'T1' }, 'tl-ship', { siteUrl: 'https://shop.test' });
  await settle();
  const sent = mail.find((m) => m.to === 'meera@example.com');
  assert.ok(sent, 'the shipped email went out');
  assert.equal(linkIn(sent.html), 'https://shop.test/track/' + A.order_code + '/' + tokenOf(A));
  assert.match(sent.html, /Order status/);
});

test('no customer message is still built with the old bare link, and every place uses the one helper', () => {
  const files = ['routes/orders.js', 'routes/admin/orders.js', 'routes/webhooks.js', 'services/orderflow.js', 'services/reminders.js'];
  for (const f of files) {
    const src = read(f);
    assert.ok(/track-link'\)/.test(src), f + ' loads the helper');
    assert.ok(/trackLink\.urlFor\(/.test(src), f + ' uses it');
    assert.equal(/trackUrl\s*[:=]\s*`[^`]*\/track-order/.test(src), false, f + ' has no message link built by hand');
  }
  assert.equal((read('routes/admin/orders.js').match(/const trackUrl = trackLink\.urlFor\(order,/g) || []).length, 8, 'all 8 customer emails on the admin order buttons (the progress photo email too: its button opens the private order page)');
  assert.match(read('routes/orders.js'), /trackLink\.urlFor\(newOrder,/);
});
