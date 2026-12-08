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
