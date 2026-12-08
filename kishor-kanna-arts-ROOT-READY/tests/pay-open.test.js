// "Pay with UPI App": the customer taps a button and their UPI app (Google Pay, PhonePe, Paytm ...) opens with the amount and the order ID
// already filled in. Two places offer it: the payment emails (an https button, tested in payment-email-qr.test.js) and the payment page.
// Played through the REAL route files and services; only Express, MongoDB, Cloudinary, mail and WhatsApp are stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-that-is-long-enough-for-anyone-12345';
const H = boot(['routes/orders', 'routes/payflow', 'routes/admin/payflow']);
const qrlink = require('../services/qrlink');
const { mongo, call, mail, ADMIN } = H;
const PHONE = '9876543210';

function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('orders', 'original_lock');
  mongo.unique('manual_payments', 'utr_lock'); mongo.unique('manual_payments', 'open_lock');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mongo.seed('payment_config', [{ _id: 'upi', value: { upi_id: 'kishor@okaxis', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50, qr_mode: 'dynamic',
    notify_events: { advance_instructions: true } } }]);
  mail.length = 0;
}
const viewSource = (name) => fs.readFileSync(path.join(__dirname, '..', 'views', name), 'utf8');
const open = (token) => call('GET /pay/open/:token', { params: { token } });
const tokenOf = (text) => qrlink.tokenFor(text);

async function confirmedOrder() {
  const r = await call('POST /order', { body: { name: 'Asha', phone: PHONE, email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'open-' + Math.random(), compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' } });
  assert.ok(r.rendered && r.rendered.data.success, 'the order was placed');
  const o = mongo.all('orders').find((x) => x.order_code === r.rendered.data.success);
  await call('POST /admin/orders/:id/flow/confirm', { params: { id: String(o._id) }, session: ADMIN });
  await H.settle();
  return mongo.all('orders').find((x) => x.order_code === o.order_code);
}

test('the button in the email opens a page with the same amount, UPI ID and order ID', async () => {
  reset();
  const o = await confirmedOrder();
  const email = mail.find((m) => /Advance payment for order/.test(m.subject));
  assert.ok(email, 'the advance email was sent');
  const link = /href="https:\/\/shop\.test(\/pay\/open\/[^"]+)"/.exec(email.html);
  assert.ok(link, 'the email has the Pay with UPI App button');
  const token = link[1].split('/pay/open/')[1];
  const r = await open(token);
  assert.equal(r.status, 200);
  assert.equal(r.rendered.view, 'pay-open');
  const d = r.rendered.data;
  assert.equal(d.orderCode, o.order_code);
  assert.equal(d.upiId, 'kishor@okaxis');
  assert.equal(d.payee, 'Kishor Kanna Arts');
  assert.equal(d.amountMinor, o.advance_due_minor, 'the advance amount saved on the order when it was confirmed');
  assert.ok(d.amountMinor > 0);
  const u = new URLSearchParams(d.upiUri.split('?')[1]);
  assert.ok(d.upiUri.startsWith('upi://pay?'));
  assert.deepEqual([u.get('pa'), u.get('pn'), u.get('am'), u.get('cu'), u.get('tn')], ['kishor@okaxis', 'Kishor Kanna Arts', (d.amountMinor / 100).toFixed(2), 'INR', o.order_code]);
  assert.equal(d.payUrl, '/pay?order_code=' + encodeURIComponent(o.order_code), 'the page links on to the UTR form');
  assert.equal(qrlink.textFrom(d.qrSrc.replace('/pay/qr/', '')), d.upiUri, 'the QR on the page holds the same payment');
});

test('the page shows only what the email already shows, nothing about the customer, and is never stored or indexed', async () => {
  reset();
  await confirmedOrder();
  const token = tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor%20Kanna%20Arts&am=2500.00&cu=INR&tn=KKA-1');
  const r = await open(token);
  assert.deepEqual(Object.keys(r.rendered.data).sort(), ['amountMinor', 'orderCode', 'payUrl', 'payee', 'qrSrc', 'upiApps', 'upiId', 'upiUri']);
  const blob = JSON.stringify(r.rendered.data);
  ['Asha', '9876543210', 'asha@example.com', 'Park Street', 'Hyderabad'].forEach((s) => assert.ok(!blob.includes(s), 'must not contain ' + s));
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
});

test('a wrong, edited or unknown address finds nothing', async () => {
  reset();
  const good = tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor&am=2500.00&cu=INR&tn=KKA-1');
  const [body, sig] = good.split('.');
  const edited = Buffer.from('upi://pay?pa=thief%40okaxis&pn=Kishor&am=2500.00&cu=INR&tn=KKA-1', 'utf8').toString('base64url') + '.' + sig;
  const cheaper = Buffer.from('upi://pay?pa=kishor%40okaxis&pn=Kishor&am=1.00&cu=INR&tn=KKA-1', 'utf8').toString('base64url') + '.' + sig;
  const notUpi = Buffer.from('javascript:alert(1)', 'utf8').toString('base64url') + '.' + sig;
  for (const bad of [edited, cheaper, notUpi, body + '.' + 'A'.repeat(sig.length), body, 'x', '%00', '....', 'a.b']) {
    const r = await open(bad);
    assert.equal(r.status, 404, 'refused: ' + bad.slice(0, 30));
    assert.equal(r.sent, 'Not found');
    assert.equal(r.rendered, null);
  }
  assert.equal((await open(good)).status, 200, 'the real one still works');
});

test('a payment link without an amount still opens (the page then shows who to pay), and an odd order ID never reaches the link', async () => {
  reset();
  const r = await open(tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor&cu=INR&tn=KKA-9'));
  assert.equal(r.rendered.data.amountMinor, 0);
  assert.equal(r.rendered.data.payUrl, '/pay?order_code=KKA-9');
  const odd = await open(tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor&am=10.00&cu=INR&tn=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E'));
  assert.equal(odd.rendered.data.payUrl, '/pay', 'not a normal order ID, so it is not put in an address');
  const none = await open(tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor&am=10.00&cu=INR'));
  assert.equal(none.rendered.data.orderCode, '');
  assert.equal(none.rendered.data.payUrl, '/pay');
});

test('the page is a plain GET: it changes nothing, so it has no form and no way to submit anything', () => {
  assert.ok(H.routes['GET /pay/open/:token']);
  assert.ok(!H.routes['POST /pay/open/:token'] && !H.routes['PUT /pay/open/:token']);
  assert.ok(!/<form/i.test(viewSource('pay-open.ejs')));
});

test('the page template: big button with the UPI link, QR and UPI ID as fallbacks, and the way on to the UTR form', () => {
  const v = viewSource('pay-open.ejs');
  assert.ok(/<a id="open-app" class="btn btn-gold po-open" href="<%= upiUri %>">Open my UPI app<\/a>/.test(v), 'the big button holds the upi:// link');
  assert.ok(v.includes('<img src="<%= qrSrc %>"'), 'QR for a computer');
  assert.ok(v.includes('<div class="po-upi"><%= upiId %></div>'), 'UPI ID as plain text');
  assert.ok(v.includes('href="<%= payUrl %>">I Have Paid (Submit UTR)</a>'));
  assert.ok(!v.includes('<%- '.concat('upi')) && !/<%-\s*(upiUri|upiId|payee|orderCode|payUrl|qrSrc)/.test(v), 'everything from the address is escaped, never printed raw');
  assert.ok(!/onclick\s*=/i.test(v), 'no inline handlers: the site blocks them');
});

test('the page opens the app by itself only on Android, once per visit; an iPhone and a computer wait for a tap', () => {
  const v = viewSource('pay-open.ejs');
  const script = v.slice(v.indexOf('<script>'), v.indexOf('</script>'));
  assert.ok(script.includes("if (!/Android|iPhone|iPad|iPod/i.test(ua))"), 'a computer is told to scan the QR with a phone');
  assert.ok(script.includes("if (!/Android/i.test(ua)) return;"), 'an iPhone without a UPI app would show an error box, so it waits for the tap');
  assert.ok(script.includes('sessionStorage') && script.includes('if (seen) return;'), 'coming back from the UPI app does not open it again');
  assert.ok(/try \{[^}]*sessionStorage[^}]*\} catch/.test(script), 'blocked storage cannot break the page');
  assert.ok(script.indexOf('if (!/Android/i.test(ua)) return;') < script.indexOf('window.location.href = link.href'), 'the guard comes before the jump');
  assert.equal((script.match(/window\.location\.href/g) || []).length, 1, 'one jump only');
});

test('the payment page: a big "Pay with UPI app" button under the amount on a phone, and the old button is still there', () => {
  const v = viewSource('pay.ejs');
  const cta = v.indexOf('class="pay-app-cta"');
  assert.ok(cta > -1 && cta < v.indexOf('class="pay-methods"'), 'the new button comes before the QR box');
  assert.ok(/<a class="btn btn-gold" id="pay-with-app" href="<%= pay\.upiUri %>">Pay with UPI app<\/a>/.test(v));
  assert.ok(/\.pay-app-cta \{ display: none;/.test(v) && /@media \(max-width: 820px\), \(pointer: coarse\) \{ \.pay-app-cta \{ display: block; \} \}/.test(v),
    'shown on a phone, hidden on a computer that cannot open a UPI app');
  assert.ok(v.includes('<a class="btn btn-gold" href="<%= pay.upiUri %>">Open my UPI app</a>'), 'the button that was already there is kept');
  assert.ok(v.includes('I Have Paid (Submit UTR)'));
});

test('the payment page button holds the exact link: amount, UPI ID and order ID', async () => {
  reset();
  const o = await confirmedOrder();
  const r = await call('POST /pay', { body: { order_code: o.order_code, phone: PHONE } });
  assert.equal(r.rendered.view, 'pay');
  const pay = r.rendered.data.pay;
  assert.ok(pay && pay.upiUri.startsWith('upi://pay?'));
  const u = new URLSearchParams(pay.upiUri.split('?')[1]);
  assert.deepEqual([u.get('pa'), u.get('am'), u.get('tn'), u.get('cu')], ['kishor@okaxis', (pay.dueMinor / 100).toFixed(2), o.order_code, 'INR']);
  assert.equal(pay.dueMinor, o.advance_due_minor);
  // someone who is not the customer gets no payment details, so no button
  const stranger = await call('POST /pay', { body: { order_code: o.order_code, phone: '9000000000' } });
  assert.equal(stranger.rendered.data.pay, null);
  assert.equal(stranger.rendered.data.order, null);
});

// ---------------------------------------------------------------- iPhone: there is no list of UPI apps there, so the apps are offered by name
test('the page and the payment page both get the three iPhone app buttons, each holding the same payment as the main button', async () => {
  reset();
  const o = await confirmedOrder();
  const open = await call('GET /pay/open/:token', { params: { token: tokenOf('upi://pay?pa=kishor%40okaxis&pn=Kishor%20Kanna%20Arts&am=2500.00&cu=INR&tn=KKA-1') } });
  const pay = (await call('POST /pay', { body: { order_code: o.order_code, phone: PHONE } })).rendered.data.pay;
  for (const [where, uri, apps] of [['open page', open.rendered.data.upiUri, open.rendered.data.upiApps], ['payment page', pay.upiUri, pay.upiApps]]) {
    assert.deepEqual(apps.map((a) => a.name), ['Google Pay', 'PhonePe', 'Paytm'], where);
    apps.forEach((a) => assert.equal(a.href.split('?')[1], uri.split('?')[1], where + ': ' + a.name + ' opens the same payment'));
  }
});

test('the iPhone buttons are hidden for everybody else and shown only to an iPhone, with no inline handlers', () => {
  const part = viewSource('partials/upi-apps.ejs');
  assert.ok(part.includes('<div class="upi-apps" id="upi-apps" hidden>'), 'hidden until the script decides');
  assert.ok(part.includes('.upi-apps[hidden] { display: none !important; }'), 'the site styles cannot un-hide it by accident');
  assert.ok(/if \(\/iPhone\|iPad\|iPod\/i\.test\(navigator\.userAgent \|\| ''\)\) \{ var box = document\.getElementById\('upi-apps'\); if \(box\) box\.hidden = false; \}/.test(part), 'an iPhone un-hides it, nothing else does');
  assert.ok(part.includes('<a class="upi-app" href="<%= a.href %>"><%= a.name %></a>'), 'each button is escaped');
  assert.ok(!/<%-/.test(part) && !/onclick\s*=/i.test(part));
  assert.ok(part.includes("<% if (typeof upiApps !== 'undefined' && upiApps && upiApps.length) { %>"), 'nothing at all when there are no app links');
});

test('both pages include the iPhone buttons: under the big button, before the QR on the payment page', () => {
  const open = viewSource('pay-open.ejs'), pay = viewSource('pay.ejs');
  assert.ok(open.includes("<%- include('partials/upi-apps', { upiApps: upiApps }) %>"));
  assert.ok(open.indexOf("partials/upi-apps") > open.indexOf('id="open-app"'), 'under the main button');
  assert.ok(pay.includes("<%- include('partials/upi-apps', { upiApps: pay.upiApps }) %>"));
  const at = pay.indexOf("partials/upi-apps");
  assert.ok(at > pay.indexOf('id="pay-with-app"') && at < pay.indexOf('class="pay-methods"'), 'inside the phone button block');
});

