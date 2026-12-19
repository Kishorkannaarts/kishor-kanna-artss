// Automatic reminders: one payment reminder a day after the customer was asked to pay, one review request a week after delivery.
// Email only, once per order, never for orders from before the feature was switched on, and each kind has an off switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/admin/core']);
const { mongo, mail, call, ADMIN } = H;
const reminders = require('../services/reminders');
const messages = require('../services/messages');
const reviewLink = require('../services/review-link');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-20T10:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
let seq = 0;

function reset(settings) {
  mongo.reset();
  mail.length = 0;
  mongo.seed('__settings', [Object.assign({ site_name: 'Kishor Kanna Arts', tmpl_review_request_subject: 'How Did We Do? - {{site_name}}',
    tmpl_review_request_body: 'Hi {{name}},\n\nWe would love your review of your {{art_type}}!\n{{review_url}}\n\n- {{site_name}}', auto_reminders_since: iso(30 * DAY) }, settings || {})]);
}
function pendingOrder(over) {
  seq += 1;
  const o = Object.assign({ _id: 'o' + String(seq).padStart(23, '0'), order_code: 'KKA-' + (100000 + seq) + '-AB3DE', name: 'Asha Rao', email: 'asha' + seq + '@example.com', phone: '98765' + (10000 + seq),
    estimated_price: '5000', advance_due_minor: 200000, status: 'Confirmed', order_type: 'commission', flow_status: 'Advance Payment Pending', flow_status_at: iso(25 * 3600 * 1000),
    flow_history: [{ from: 'Awaiting Admin Confirmation', to: 'Advance Payment Pending', at: iso(25 * 3600 * 1000), by: 'admin' }] }, over || {});
  mongo.all('orders').push(o);
  return o;
}
function deliveredOrder(over) {
  seq += 1;
  const o = Object.assign({ _id: 'd' + String(seq).padStart(23, '0'), order_code: 'KKA-' + (200000 + seq) + '-ZH91E', name: 'Ravi Kumar', email: 'ravi' + seq + '@example.com', phone: '98765' + (20000 + seq),
    art_type: 'Graphite Pencil Art', estimated_price: '5000', status: 'Delivered', flow_status: 'Delivered', delivered_at: iso(8 * DAY), flow_status_at: iso(8 * DAY) }, over || {});
  mongo.all('orders').push(o);
  return o;
}
const orderOf = (o) => mongo.all('orders').find((x) => x._id === o._id);
const sentTo = (email) => mail.filter((m) => m.to === email);

// ---------------------------------------------------------------- starting safely
test('the very first run only writes down "reminders start now" and sends nothing, even with an old order waiting', async () => {
  reset({ auto_reminders_since: undefined });
  const o = pendingOrder({ flow_status_at: iso(5 * DAY) });
  const d = deliveredOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.started, true);
  assert.equal(mail.length, 0);
  assert.ok(!orderOf(o).auto_reminder_advance_at && !orderOf(d).review_requested, 'nothing was claimed either');
  assert.ok(Number.isFinite(Date.parse(await require('../db').getSetting('auto_reminders_since'))));
});

test('an order that was asked to pay BEFORE reminders started is never reminded', async () => {
  reset({ auto_reminders_since: iso(12 * 3600 * 1000) });
  const o = pendingOrder({ flow_status_at: iso(3 * DAY), flow_history: [{ to: 'Advance Payment Pending', at: iso(3 * DAY) }] });
  await reminders.run(NOW);
  assert.equal(mail.length, 0);
  assert.ok(!orderOf(o).auto_reminder_advance_at);
});

// ---------------------------------------------------------------- payment reminder
test('a day after the customer was asked for the advance, they get one friendly reminder with the amount and the pay links', async () => {
  reset();
  const o = pendingOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.payment, 1);
  const m = sentTo(o.email);
  assert.equal(m.length, 1);
  assert.equal(m[0].subject, `Reminder: advance payment for order ${o.order_code}`);
  assert.match(m[0].html, /₹2,000\.00/);
  assert.match(m[0].html, new RegExp(o.order_code));
  assert.match(m[0].html, /pay\?order_code=/);
  assert.match(m[0].html, /Already paid\?/);
  assert.ok(orderOf(o).auto_reminder_advance_at, 'the order is marked, so it is never reminded again');
});

test('not before a full day has passed', async () => {
  reset();
  pendingOrder({ flow_status_at: iso(23 * 3600 * 1000), flow_history: [{ to: 'Advance Payment Pending', at: iso(23 * 3600 * 1000) }] });
  await reminders.run(NOW);
  assert.equal(mail.length, 0);
});

test('only once: running again, or two runs at the very same moment, never send a second email', async () => {
  reset();
  const o = pendingOrder();
  await Promise.all([reminders.run(NOW), reminders.run(NOW)]);
  await reminders.run(NOW + 3 * DAY);
  assert.equal(sentTo(o.email).length, 1);
});

test('the balance is its own reminder, and an earlier advance reminder does not block it', async () => {
  reset();
  const o = pendingOrder({ flow_status: 'Balance Payment Pending', advance_due_minor: 200000, status: 'Completed', auto_reminder_advance_at: iso(10 * DAY),
    flow_history: [{ to: 'Advance Payment Pending', at: iso(12 * DAY) }, { to: 'Balance Payment Pending', at: iso(30 * 3600 * 1000) }], flow_status_at: iso(30 * 3600 * 1000) });
  mongo.seed('payment_transactions', [{ _id: 'p1', order_id: o._id, type: 'payment', amount_minor: 200000, created_at: iso(10 * DAY) }]);
  await reminders.run(NOW);
  const m = sentTo(o.email);
  assert.equal(m.length, 1);
  assert.match(m[0].subject, /balance payment/);
  assert.match(m[0].html, /remaining balance/);
  assert.ok(orderOf(o).auto_reminder_balance_at);
});

test('no reminder when: the payment is already submitted, nothing is due, there is no usable email, or it is a ready-made original', async () => {
  reset();
  pendingOrder({ flow_status: 'Advance Payment Verification' });
  pendingOrder({ advance_due_minor: 0 });
  pendingOrder({ email: '' });
  pendingOrder({ email: 'not-an-email' });
  pendingOrder({ order_type: 'original' });
  pendingOrder({ flow_status: 'Order Cancelled', status: 'Cancelled' });
  const r = await reminders.run(NOW);
  assert.equal(r.payment, 0);
  assert.equal(mail.length, 0);
});

test('the payment switch: off sends nothing and claims nothing; the review switch is separate', async () => {
  reset({ auto_remind_payment: 'off' });
  const o = pendingOrder();
  const d = deliveredOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.payment, 0);
  assert.equal(r.review, 1, 'the review request is a separate switch and still on');
  assert.ok(!orderOf(o).auto_reminder_advance_at, 'nothing claimed while off, so switching it back on still works');
  assert.equal(sentTo(d.email).length, 1);
});

test('at most 20 emails in one run; the rest go in the next run', async () => {
  reset();
  for (let i = 0; i < 25; i += 1) pendingOrder();
  assert.equal((await reminders.run(NOW)).payment, 20);
  assert.equal((await reminders.run(NOW)).payment, 5);
  assert.equal(mail.length, 25);
});

// ---------------------------------------------------------------- review request
test('a week after delivery the customer gets the owner\'s own review request wording, with a review button', async () => {
  reset();
  const d = deliveredOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.review, 1);
  const m = sentTo(d.email);
  assert.equal(m.length, 1);
  assert.equal(m[0].subject, 'How Did We Do? - Kishor Kanna Arts');
  assert.match(m[0].html, /Hi Ravi Kumar,/);
  assert.match(m[0].html, /review of your Graphite Pencil Art/);
  // the button carries the link signed for THIS order, so the review comes back with the Verified tag (tests/verified-review.test.js)
  const signed = reviewLink.urlFor({ id: String(d._id), order_code: d.order_code }, 'https://shop.test');
  assert.match(signed, /^https:\/\/shop\.test\/about\?review=KKA-\d{6}-ZH91E\.[a-f0-9]{32}#leave-review$/);
  assert.ok(m[0].html.includes('href="' + signed + '"'), 'the button opens the review form signed for this order');
  assert.match(m[0].html, />Leave a review</);
  assert.equal((m[0].html.match(/>Leave a review</g) || []).length, 1, 'one button, not two (the owner\'s {{review_url}} adds nothing of its own)');
  assert.equal(/https?:|about[#?]|leave-review|review=/.test(m[0].html.replace(/<[^>]*>/g, ' ')), false, 'no web address is printed, only the button');
  assert.equal(orderOf(d).review_requested, true, 'the dashboard card "ask for a review" clears too');
  assert.ok(orderOf(d).auto_review_invite_at);
});

test('no review request: too early, delivered before reminders started, already asked by hand, unsubscribed, too long ago, switched off', async () => {
  reset();
  deliveredOrder({ delivered_at: iso(3 * DAY), flow_status_at: iso(3 * DAY) });                              // only 3 days ago
  deliveredOrder({ delivered_at: iso(40 * DAY), flow_status_at: iso(40 * DAY) });                            // before auto_reminders_since (30 days ago)
  deliveredOrder({ review_requested: true });                                                                // the artist pressed the button already
  const gone = deliveredOrder({ email: 'gone@example.com' });
  mongo.seed('email_optouts', [{ email: 'gone@example.com' }]);                                              // unsubscribed
  deliveredOrder({ email: '' });
  assert.equal((await reminders.run(NOW)).review, 0);
  assert.equal(mail.length, 0);
  assert.ok(!orderOf(gone).review_requested, 'an unsubscribed customer is not even marked');

  reset({ auto_reminders_since: iso(200 * DAY) });
  deliveredOrder({ delivered_at: iso(90 * DAY), flow_status_at: iso(90 * DAY) });                            // far too long ago
  assert.equal((await reminders.run(NOW)).review, 0);

  reset({ auto_remind_review: 'off' });
  deliveredOrder();
  assert.equal((await reminders.run(NOW)).review, 0);
  assert.equal(mail.length, 0);
});

test('a delivery recorded only in the order history (no delivered_at) still gets its request', async () => {
  reset();
  const d = deliveredOrder({ delivered_at: undefined, flow_status_at: iso(9 * DAY), flow_history: [{ to: 'Delivered', at: iso(9 * DAY) }] });
  assert.equal((await reminders.run(NOW)).review, 1);
  assert.equal(sentTo(d.email).length, 1);
});

test('reminders go by email only, are never WhatsApp, and are logged for the owner under their own names', async () => {
  reset();
  pendingOrder();
  deliveredOrder();
  await reminders.run(NOW);
  const rows = mongo.all('notification_log');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.channel === 'email'));
  assert.deepEqual(rows.map((r) => r.event).sort(), ['payment_reminder', 'review_invite']);
  const labels = read('routes/admin/notifications.js');
  assert.match(labels, /payment_reminder: 'Payment reminder \(automatic\)'/);
  assert.match(labels, /review_invite: 'Review request \(automatic\)'/);
});

test('a broken email service never stops the job or the other orders', async () => {
  reset();
  pendingOrder(); pendingOrder();
  const notifier = require('../services/notifier');
  const real = notifier.sendEvent;
  let calls = 0;
  notifier.sendEvent = async () => { calls += 1; if (calls === 1) throw new Error('mail service is down'); return {}; };
  try {
    const r = await reminders.run(NOW);
    assert.equal(calls, 2, 'the second order was still tried');
    assert.equal(r.payment, 1);
  } finally { notifier.sendEvent = real; }
});

// ---------------------------------------------------------------- wiring
test('these emails are not part of the customer-message switches page (they have their own two switches in Settings)', () => {
  assert.ok(!messages.EVENTS.includes('payment_reminder') && !messages.EVENTS.includes('review_invite'));
  assert.equal(messages.buildMessage('payment_reminder', { orderCode: 'X', stage: 'advance', amountMinor: 100 }).whatsapp, null);
  assert.equal(messages.buildMessage('review_invite', { subject: 's', bodyHtml: 'b' }).whatsapp, null);
});

test('the website runs the job every 30 minutes, and Settings has both switches', () => {
  assert.match(read('server.js'), /require\('\.\/services\/reminders'\)\.run\(\)/);
  const v = read('views/admin/settings.ejs');
  assert.match(v, /name="auto_remind_payment"/);
  assert.match(v, /name="auto_remind_review"/);
  assert.match(v, /name="auto_remind_form" value="2"/);
});

test('saving Settings: unticking a switch turns it off; a page without the switches cannot turn them off by accident', async () => {
  reset({ auto_remind_payment: 'on', auto_remind_review: 'on' });
  await call('POST /admin/settings/save', { session: ADMIN, body: { site_name: 'X', auto_remind_form: '2', auto_remind_payment: 'on' } });
  const db = require('../db');
  assert.equal(await db.getSetting('auto_remind_payment'), 'on');
  assert.equal(await db.getSetting('auto_remind_review'), 'off', 'unticked');
  await call('POST /admin/settings/save', { session: ADMIN, body: { site_name: 'Y' } });
  assert.equal(await db.getSetting('auto_remind_payment'), 'on', 'an old page without the switches changes nothing');
  assert.equal(await db.getSetting('auto_remind_review'), 'off');
});

test('the Settings page markup for the two switches is well-formed (each box is one real checkbox with its own words and a tick when on)', () => {
  const v = read('views/admin/settings.ejs');
  ['auto_remind_payment', 'auto_remind_review', 'auto_remind_quote'].forEach((n) => {
    const re = new RegExp('<input type="checkbox"[^\\n]*name="' + n + '" <%= settings\\.' + n + " !== 'off' \\? 'checked' : '' %>><span>[^<]+</span></label>");
    assert.match(v, re, n);
  });
  assert.match(v, /name="courses_enabled" <%= settings\.courses_enabled === 'on' \? 'checked' : '' %>><span>Academy is ON: show Courses and Workshops on my website<\/span><\/label>/);
  // EJS drops a stray "%>" silently, so tags must strictly alternate
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g; let m, open = false; const bad = [];
  while ((m = re.exec(v))) { const t = m[0]; if (t === '<%%' || t === '%%>') continue; if (/^<%[=\-_#]?$/.test(t)) { if (open) bad.push(t); open = true; } else { if (!open) bad.push(t); open = false; } }
  assert.deepEqual(bad, []);
});
