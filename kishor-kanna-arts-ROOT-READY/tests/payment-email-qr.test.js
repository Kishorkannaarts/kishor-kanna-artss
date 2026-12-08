// The advance and remaining-balance emails, made by the REAL order workflow (services/orderflow.js + notifier.js) on a pretend MongoDB:
// the QR picture link inside each email must carry the exact amount and the order ID, the link must be signed, and the admin's choice of
// "my own QR image" must be respected.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeMongo } = require('./fake-mongo');

process.env.SITE_URL = 'https://shop.test';
process.env.SESSION_SECRET = 'a-test-secret-that-is-long-enough-for-anyone-12345';
const fake = createFakeMongo();
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fake.db };

const sent = [];
const notifier = require('../services/notifier');
notifier.setDeps({
  mailer: { isConfigured: () => true, async sendMail(m) { sent.push(m); return { sent: true }; } },
  whatsapp: { isConfigured: () => false, async sendTemplate() { return { skipped: true }; } },
  toE164: (p) => '+91' + p
});
const flow = require('../services/orderflow');
const qr = require('../services/qr');
const qrlink = require('../services/qrlink');

const C = 'c1c1c1c1c1c1c1c1c1c1c1c1';
const CFG = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50,
  notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, balance_request: true, final_payment: true } };

function world(cfg) {
  fake.reset(); sent.length = 0;
  fake.unique('notification_log', 'dedupe_key');
  fake.seed('payment_config', [{ _id: 'upi', value: Object.assign({}, CFG, cfg || {}) }]);
  fake.seed('orders', [{ _id: C, order_code: 'KKA-C', order_type: 'commission', name: 'Chitra', email: 'chitra@example.com', phone: '9888888888',
    status: 'Received', flow_status: 'Awaiting Admin Confirmation', estimated_price: '5000' }]);
}
const order = async () => fake.db.normalize(await fake.db.findById('orders', C));
const lastMail = () => sent[sent.length - 1];
function qrPayload(html) {
  const m = /src="(https:\/\/shop\.test\/pay\/qr\/([^"]+))"/.exec(html);
  assert.ok(m, 'the email has a QR picture from this website');
  const text = qrlink.textFrom(m[2]);
  assert.ok(text, 'the picture link is signed by this website');
  const q = qr.encode(text);
  assert.ok(q.size > 20, 'and it can be drawn');
  const p = new URLSearchParams(text.split('?')[1]);
  return { url: m[1], text, pa: p.get('pa'), pn: p.get('pn'), am: p.get('am'), tn: p.get('tn'), cu: p.get('cu') };
}

test('the advance email carries a QR with the exact advance amount and the order ID', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const mail = lastMail();
  assert.equal(mail.to, 'chitra@example.com');
  const p = qrPayload(mail.html);
  assert.deepEqual([p.pa, p.pn, p.am, p.tn, p.cu], ['kishor@okhdfcbank', 'Kishor Kanna Arts', '2500.00', 'KKA-C', 'INR']);
  ['Order Confirmed!', 'Scan &amp; Pay', 'Or Pay using UPI ID', 'I Have Paid (Submit UTR)', '₹2,500.00', 'Order total ₹5,000.00', 'balance of ₹2,500.00',
    'href="https://shop.test/pay?order_code=KKA-C"', 'start working on your artwork'].forEach((s) => assert.ok(mail.html.includes(s), 'missing: ' + s));
  assert.ok(!mail.html.includes('does not include the amount'));
});

test('the remaining-balance email carries its own QR with only what is still to pay', async () => {
  world({ advance_percent: 40 });                       // advance 2,000 of 5,000, so the balance (3,000) is a different amount
  await flow.confirmOrder(await order(), 'admin');
  const advanceUrl = qrPayload(lastMail().html).url;
  const sub = await flow.submitPayment(await order(), 'advance', { utr: '412345678901', screenshotId: 'private/a' });
  await flow.verifySubmission(await order(), sub._id, { verifiedMinor: 200000, admin: 'admin' });
  await flow.startProduction(await order(), 'admin');
  await flow.markArtworkCompleted(await order(), 'admin');
  fake.get('orders', C).final_artwork_image = 'https://img/art.jpg'; fake.get('orders', C).customer_confirmed = true;
  sent.length = 0;
  await flow.requestBalance(await order(), 'admin');
  const mail = lastMail();
  const p = qrPayload(mail.html);
  assert.equal(p.am, '3000.00', 'total 5,000 minus the 2,000 advance already verified');
  assert.equal(p.tn, 'KKA-C');
  assert.notEqual(p.url, advanceUrl, 'its own picture, not the advance one');
  ['Artwork Ready!', 'Remaining amount', '₹3,000.00', 'Order total ₹5,000.00. Already paid ₹2,000.00.', 'Please pay the remaining balance to proceed with dispatch.',
    'Scan &amp; Pay', 'I Have Paid (Submit UTR)', 'pack and dispatch your artwork'].forEach((s) => assert.ok(mail.html.includes(s), 'missing: ' + s));
});

test('the QR link inside a stored email still shows the same payment after the admin changes the UPI ID', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const stored = fake.all('notification_log').find((r) => r.event === 'advance_instructions' && r.channel === 'email');
  fake.get('payment_config', 'upi').value.upi_id = 'newid@okaxis';
  const p = qrPayload(stored.payload.html);
  assert.equal(p.pa, 'kishor@okhdfcbank', 'matches the UPI ID printed in that same email');
  assert.ok(stored.payload.html.includes('kishor@okhdfcbank') && !stored.payload.html.includes('newid@okaxis'));
});

test('when the admin chooses their own QR image, the email shows it with the type-the-amount warning', async () => {
  world({ qr_mode: 'static', qr_url: 'https://img.test/own-qr.png' });
  await flow.confirmOrder(await order(), 'admin');
  const h = lastMail().html;
  assert.ok(h.includes('src="https://img.test/own-qr.png"') && h.includes('does not include the amount') && h.includes('type exactly <b>₹2,500.00</b>'));
  assert.ok(!h.includes('/pay/qr/'));
});

test('own-image mode with no image uploaded still gives the customer a working QR', async () => {
  world({ qr_mode: 'static', qr_url: '' });
  await flow.confirmOrder(await order(), 'admin');
  assert.equal(qrPayload(lastMail().html).am, '2500.00');
});

test('if the website address is not known the email still has the UPI ID and button, with no broken picture', async () => {
  world();
  const saved = { s: process.env.SITE_URL, r: process.env.RENDER_EXTERNAL_URL };
  delete process.env.SITE_URL; delete process.env.RENDER_EXTERNAL_URL;
  try { await flow.confirmOrder(await order(), 'admin'); } finally { if (saved.s) process.env.SITE_URL = saved.s; if (saved.r) process.env.RENDER_EXTERNAL_URL = saved.r; }
  const h = lastMail().html;
  assert.ok(!h.includes('<img') && h.includes('kishor@okhdfcbank') && h.includes('I Have Paid (Submit UTR)'));
});

test('the QR link is also the same one the picture route will draw (signed, so nobody can change the amount)', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const p = qrPayload(lastMail().html);
  const token = p.url.split('/pay/qr/')[1];
  assert.equal(qrlink.textFrom(token), p.text);
  const tampered = Buffer.from(p.text.replace('am=2500.00', 'am=1.00'), 'utf8').toString('base64url') + '.' + token.split('.')[1];
  assert.equal(qrlink.textFrom(tampered), '');
});

// ---------------------------------------------------------------- "Pay with UPI App": one tap on a phone opens the customer's UPI app
// Gmail and Outlook do not open a upi:// link written straight into an email, so the button is a normal web address on this website. That page
// (routes/payflow.js, tests/pay-open.test.js) opens the UPI app. The address carries the same signature as the QR picture.
const openLinks = (html) => [...html.matchAll(/href="(https:\/\/shop\.test\/pay\/open\/([^"]+))"/g)].map((m) => ({ url: m[1], token: m[2] }));
const upiOf = (token) => { const text = qrlink.textFrom(token); assert.ok(text, 'the button address is signed by this website'); const p = new URLSearchParams(text.split('?')[1]); return { text, pa: p.get('pa'), pn: p.get('pn'), am: p.get('am'), tn: p.get('tn'), cu: p.get('cu') }; };

test('the advance email has a "Pay with UPI App" button with the exact amount and order ID, and never a raw upi:// link', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const h = lastMail().html;
  assert.ok(h.includes('>Pay with UPI App</a>'), 'the button is there');
  const links = openLinks(h);
  assert.equal(links.length, 2, 'the button and the QR picture (a phone cannot scan its own screen, so a tap on the picture does the same)');
  assert.equal(links[0].url, links[1].url);
  const u = upiOf(links[0].token);
  assert.deepEqual([u.pa, u.pn, u.am, u.tn, u.cu], ['kishor@okhdfcbank', 'Kishor Kanna Arts', '2500.00', 'KKA-C', 'INR']);
  assert.equal(u.text, qrPayload(h).text, 'the button opens exactly the payment the QR shows');
  assert.ok(!/href="upi:/i.test(h) && !h.includes('upi://'), 'no upi:// link inside the email: Gmail and Outlook do not open those reliably');
  assert.ok(h.includes('Opens Google Pay, PhonePe, Paytm or any UPI app on your phone'));
});

test('the email keeps the design the shop approved: the new button sits under the amount, the UPI ID stays copyable text and the black button stays last', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const h = lastMail().html;
  const at = (s) => { const i = h.indexOf(s); assert.ok(i > -1, 'missing: ' + s); return i; };
  const order_ = ['₹2,500.00', 'Pay with UPI App', 'Scan &amp; Pay', 'Or Pay using UPI ID', 'I Have Paid (Submit UTR)', 'start working on your artwork'].map(at);
  assert.deepEqual(order_, order_.slice().sort((a, b) => a - b), 'amount, app button, QR, UPI ID, black button, note: in that order');
  const before = h.slice(0, h.indexOf('kishor@okhdfcbank'));
  assert.ok(before.lastIndexOf('</a>') > before.lastIndexOf('<a '), 'the UPI ID is not inside a link, so it can be selected and copied');
  assert.ok(/background:#111111;color:#ffffff[^"]*">I Have Paid \(Submit UTR\)<\/a>/.test(h), 'the "I Have Paid" button is still the black one');
});

test('the remaining-balance email has its own "Pay with UPI App" button for only what is still to pay', async () => {
  world({ advance_percent: 40 });
  await flow.confirmOrder(await order(), 'admin');
  const advance = upiOf(openLinks(lastMail().html)[0].token);
  assert.equal(advance.am, '2000.00');
  const sub = await flow.submitPayment(await order(), 'advance', { utr: '412345678901', screenshotId: 'private/a' });
  await flow.verifySubmission(await order(), sub._id, { verifiedMinor: 200000, admin: 'admin' });
  await flow.startProduction(await order(), 'admin');
  await flow.markArtworkCompleted(await order(), 'admin');
  fake.get('orders', C).final_artwork_image = 'https://img/art.jpg'; fake.get('orders', C).customer_confirmed = true;
  sent.length = 0;
  await flow.requestBalance(await order(), 'admin');
  const h = lastMail().html;
  assert.ok(h.includes('Artwork Ready!') && h.includes('>Pay with UPI App</a>'));
  const links = openLinks(h);
  assert.equal(links.length, 2);
  const u = upiOf(links[0].token);
  assert.deepEqual([u.am, u.tn], ['3000.00', 'KKA-C'], 'total 5,000 minus the 2,000 advance already verified');
  assert.notEqual(links[0].url, openLinks(storedHtml('advance_instructions'))[0].url, 'not the advance link');
  assert.ok(!h.includes('upi://'));
});
const storedHtml = (event) => fake.all('notification_log').find((r) => r.event === event && r.channel === 'email').payload.html;

test('the button still works when the admin shows their own QR image (it does not depend on the QR style)', async () => {
  world({ qr_mode: 'static', qr_url: 'https://img.test/own-qr.png' });
  await flow.confirmOrder(await order(), 'admin');
  const h = lastMail().html;
  assert.ok(h.includes('>Pay with UPI App</a>'));
  const links = openLinks(h);
  assert.equal(links.length, 1, 'only the button: the admin\'s own picture is shown as it is');
  assert.equal(upiOf(links[0].token).am, '2500.00', 'with the exact amount, which the own QR image cannot carry');
  assert.ok(h.includes('src="https://img.test/own-qr.png"') && h.includes('does not include the amount'));
  assert.ok(!/<a [^>]*><img src="https:\/\/img\.test/.test(h), 'the own picture is not turned into a link');
});

test('the button keeps showing the UPI ID printed in that email, even if the admin changes the UPI ID later', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const stored = storedHtml('advance_instructions');
  fake.get('payment_config', 'upi').value.upi_id = 'newid@okaxis';
  assert.equal(upiOf(openLinks(stored)[0].token).pa, 'kishor@okhdfcbank');
});

test('without a website address there is no button (an email needs a full web address) but the UPI ID and "I Have Paid" stay', async () => {
  world();
  const saved = { s: process.env.SITE_URL, r: process.env.RENDER_EXTERNAL_URL };
  delete process.env.SITE_URL; delete process.env.RENDER_EXTERNAL_URL;
  try { await flow.confirmOrder(await order(), 'admin'); } finally { if (saved.s) process.env.SITE_URL = saved.s; if (saved.r) process.env.RENDER_EXTERNAL_URL = saved.r; }
  const h = lastMail().html;
  assert.ok(!h.includes('Pay with UPI App') && !h.includes('/pay/open/'));
  assert.ok(h.includes('kishor@okhdfcbank') && h.includes('I Have Paid (Submit UTR)'));
});

test('a changed button address finds no payment: nobody can edit the amount or the UPI ID', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const { token } = openLinks(lastMail().html)[0];
  const [body, sig] = token.split('.');
  const text = upiOf(token).text;
  assert.equal(qrlink.textFrom(Buffer.from(text.replace('am=2500.00', 'am=1.00'), 'utf8').toString('base64url') + '.' + sig), '');
  assert.equal(qrlink.textFrom(Buffer.from(text.replace('kishor%40okhdfcbank', 'thief%40okaxis').replace('kishor@okhdfcbank', 'thief@okaxis'), 'utf8').toString('base64url') + '.' + sig), '');
  assert.equal(qrlink.textFrom(body + '.' + 'A'.repeat(sig.length)), '');
  assert.equal(qrlink.openUrlFor('https://evil.test/', 'https://shop.test'), '', 'only UPI payment links can be signed');
  assert.equal(qrlink.openUrlFor(text, ''), '', 'no web address, no link');
  assert.equal(qrlink.openUrlFor(text, 'https://shop.test/'), qrlink.openUrlFor(text, 'https://shop.test'), 'a slash at the end of the address makes no difference');
});

test('the WhatsApp message is unchanged: its approved wording and link stay as they are', async () => {
  world();
  await flow.confirmOrder(await order(), 'admin');
  const wa = fake.all('notification_log').find((r) => r.event === 'advance_instructions' && r.channel === 'whatsapp');
  assert.ok(wa, 'a WhatsApp message was made');
  assert.equal(wa.payload.template, 'kka_advance_instructions');
  assert.equal(wa.payload.params.length, 7);
  assert.equal(wa.payload.params[6], 'https://shop.test/pay?order_code=KKA-C', 'the link is still the payment page (where the big UPI button is)');
});
