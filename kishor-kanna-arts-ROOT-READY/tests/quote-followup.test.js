// Custom quotes: the private quote link can be rebuilt, and a customer who has not answered a quote after 2 days gets ONE friendly reminder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('./route-harness');

const H = boot(['routes/quotes', 'routes/admin/core']);
const { mongo, mail, call, ADMIN } = H;
const reminders = require('../services/reminders');
const quoteLink = require('../services/quote-link');
const messages = require('../services/messages');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-20T10:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
let seq = 0;
const ID = () => { seq += 1; return 'e' + String(seq).padStart(23, '0'); };

function reset(settings) {
  mongo.reset(); mail.length = 0;
  mongo.seed('__settings', [Object.assign({ site_name: 'Kishor Kanna Arts', auto_reminders_since: iso(30 * DAY) }, settings || {})]);
}
// A quote the way the Send-quote button saves it.
function quotedOrder(over, quoteOver) {
  const _id = ID();
  const nonce = 'n' + _id;
  const token = quoteLink.tokenFor(_id, nonce);
  const o = Object.assign({ _id, order_code: 'KKA-' + (300000 + seq) + '-QQ7XE', name: 'Meera Nair', email: 'meera' + seq + '@example.com', phone: '9876500' + seq, art_type: 'Charcoal Art', size: 'Custom',
    status: 'Received', quote_status: 'quote_sent',
    quote: Object.assign({ nonce, amount_minor: 450000, scope: 'A3 charcoal portrait, 2 faces, no frame', token_hash: quoteLink.hashToken(token), sent_at: iso(3 * DAY), expires_at: new Date(NOW + 4 * DAY).toISOString() }, quoteOver || {}) }, over || {});
  mongo.all('orders').push(o);
  return { o, token };
}
const orderOf = (o) => mongo.all('orders').find((x) => x._id === o._id);
const sentTo = (email) => mail.filter((m) => m.to === email);

// ---------------------------------------------------------------- the private link
test('the quote link is the same every time it is rebuilt, differs per quote, and only matches its own saved hash', () => {
  const a = quoteLink.tokenFor('id1', 'n1');
  assert.match(a, /^[0-9a-f]{48}$/);
  assert.equal(a, quoteLink.tokenFor('id1', 'n1'));
  assert.notEqual(a, quoteLink.tokenFor('id1', 'n2'));
  assert.notEqual(a, quoteLink.tokenFor('id2', 'n1'));
  assert.equal(quoteLink.tokenFor('', 'n1'), '');
  const order = { id: 'id1', quote: { nonce: 'n1', token_hash: quoteLink.hashToken(a) } };
  assert.equal(quoteLink.tokenForQuote(order), a);
  assert.equal(quoteLink.tokenForQuote({ id: 'id1', quote: { nonce: 'n1', token_hash: quoteLink.hashToken('something else') } }), '', 'secret changed or tampered: no link');
  assert.equal(quoteLink.tokenForQuote({ id: 'id1', quote: { token_hash: 'x' } }), '', 'an older quote has no nonce');
  assert.equal(quoteLink.tokenForQuote({ id: 'id1' }), '');
});

test('sending a quote from admin saves the nonce, emails a link that opens the customer page, and the link can be rebuilt for the reminder', async () => {
  reset();
  const _id = ID();
  mongo.seed('orders', [{ _id, order_code: 'KKA-300999-AB3DE', name: 'Meera', email: 'meera@example.com', quote_status: 'quote_requested', art_type: 'Charcoal Art', size: 'Custom', status: 'Received' }]);
  const r = await call('POST /admin/orders/:id/quote', { session: ADMIN, params: { id: _id }, body: { amount: '4500', scope: 'A3 charcoal portrait, 2 faces', valid_days: '7' } });
  assert.match(String(r.redirected || ''), /Quote%20emailed/);
  const o = mongo.all('orders').find((x) => x._id === _id);
  assert.equal(o.quote_status, 'quote_sent');
  assert.match(o.quote.nonce, /^[0-9a-f]{32}$/);
  const queued = mongo.all('outbox').find((m) => m.to === 'meera@example.com');            // the first quote email waits in the outbox, the sender job mails it
  assert.equal(queued.kind, 'quote');
  const url = (queued.html.match(/\/quote\/([0-9a-f]+)"/) || [])[1];
  assert.ok(url, 'the email has the quote link');
  assert.equal(quoteLink.hashToken(url), o.quote.token_hash);
  assert.equal(quoteLink.tokenForQuote(Object.assign({ id: _id }, o)), url, 'the reminder can make the very same link');
  const page = await call('GET /quote/:token', { params: { token: url } });
  assert.equal(page.rendered.view, 'quote');
  assert.equal(page.rendered.data.order.order_code, 'KKA-300999-AB3DE');
  // sending it again makes a new link and a fresh reminder slot
  const firstNonce = o.quote.nonce;                                                         // (the test database hands out live records, so keep a copy)
  await call('POST /admin/orders/:id/quote', { session: ADMIN, params: { id: _id }, body: { amount: '4000', scope: 'A3 charcoal portrait, 2 faces', valid_days: '7' } });
  const o2 = mongo.all('orders').find((x) => x._id === _id);
  assert.notEqual(o2.quote.nonce, firstNonce);
  assert.ok(!o2.quote.reminded_at);
});

// ---------------------------------------------------------------- the reminder
test('two days after the quote was sent, the customer gets one reminder with the price, what is included, the last day and the same link', async () => {
  reset();
  const { o, token } = quotedOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.quote, 1);
  const m = sentTo(o.email);
  assert.equal(m.length, 1);
  assert.equal(m[0].subject, `Your quote for order ${o.order_code} is waiting`);
  assert.match(m[0].html, /₹4,500\.00/);
  assert.match(m[0].html, /A3 charcoal portrait, 2 faces, no frame/);
  assert.match(m[0].html, /Valid until/);
  assert.match(m[0].html, /24 Dec 2026/);
  assert.ok(m[0].html.includes('/quote/' + token + '"'), 'same private link as the first email');
  assert.match(m[0].html, />Review my quote</);
  assert.ok(orderOf(o).quote.reminded_at);
  assert.equal(mongo.all('notification_log').filter((x) => x.event === 'quote_reminder' && x.channel === 'email').length, 1);
});

test('only once: later runs and two runs at the same moment never send a second reminder', async () => {
  reset();
  const { o } = quotedOrder();
  await Promise.all([reminders.run(NOW), reminders.run(NOW)]);
  await reminders.run(NOW + DAY);
  assert.equal(sentTo(o.email).length, 1);
});

test('no reminder when: too early, already answered, expired, sent before reminders started, an older quote with no link, no email, unsubscribed', async () => {
  reset();
  quotedOrder({}, { sent_at: iso(1 * DAY) });                                                    // only 1 day ago
  quotedOrder({ quote_status: 'quote_accepted' });                                               // customer already accepted
  quotedOrder({ quote_status: 'quote_declined' });                                               // ...or declined
  quotedOrder({ quote_status: 'quote_requested' });                                              // the owner has not even sent a price yet
  quotedOrder({}, { expires_at: iso(1 * DAY) });                                                 // already ran out
  quotedOrder({}, { sent_at: iso(40 * DAY), expires_at: new Date(NOW + 4 * DAY).toISOString() }); // sent before reminders started (30 days ago)
  const old = quotedOrder(); delete old.o.quote.nonce;                                           // sent before this feature existed
  quotedOrder({ email: '' });
  quotedOrder({ email: 'not-an-email' });
  const gone = quotedOrder({ email: 'gone@example.com' });
  mongo.seed('email_optouts', [{ email: 'gone@example.com' }]);
  const r = await reminders.run(NOW);
  assert.equal(r.quote, 0);
  assert.equal(mail.length, 0);
  assert.ok(!orderOf(gone.o).quote.reminded_at, 'an unsubscribed customer is not even marked');
  assert.ok(!orderOf(old.o).quote.reminded_at);
});

test('the quote switch: off sends nothing and claims nothing, and the other reminders are separate', async () => {
  reset({ auto_remind_quote: 'off' });
  const { o } = quotedOrder();
  const r = await reminders.run(NOW);
  assert.equal(r.quote, 0);
  assert.ok(!orderOf(o).quote.reminded_at, 'nothing claimed while off, so switching it back on still works');
  assert.equal(mail.length, 0);
});

test('a customer who accepts at the very moment the reminder job runs is not chased: the claim only works while the quote is still "sent"', async () => {
  reset();
  const { o } = quotedOrder();
  const notifier = require('../services/notifier');
  const db = require('../db');
  const realGetDB = db.getDB; const realSend = notifier.sendEvent; let called = 0;
  notifier.sendEvent = async () => { called += 1; return {}; };
  // the job reads the list of waiting quotes, and only then the customer clicks "Accept"
  db.getDB = async () => {
    const m = await realGetDB();
    return { collection: (name) => {
      const c = m.collection(name);
      if (name !== 'orders') return c;
      return Object.assign(Object.create(c), { find: (f) => { const cur = c.find(f); return { toArray: async () => { const rows = await cur.toArray(); if (f && f.quote_status === 'quote_sent') o.quote_status = 'quote_accepted'; return rows; } }; } });
    } };
  };
  try {
    assert.equal((await reminders.run(NOW)).quote, 0);
    assert.equal(called, 0, 'no reminder for a quote that was accepted a moment ago');
    assert.ok(!orderOf(o).quote.reminded_at);
  } finally { db.getDB = realGetDB; notifier.sendEvent = realSend; }
});

test('a broken email service never stops the job for the other quotes', async () => {
  reset();
  quotedOrder(); quotedOrder();
  const notifier = require('../services/notifier');
  const real = notifier.sendEvent; let calls = 0;
  notifier.sendEvent = async () => { calls += 1; if (calls === 1) throw new Error('mail service is down'); return {}; };
  try {
    const r = await reminders.run(NOW);
    assert.equal(calls, 2, 'the second quote was still tried');
    assert.equal(r.quote, 1);
  } finally { notifier.sendEvent = real; }
});

// ---------------------------------------------------------------- the owner's list
test('Admin > Custom Quotes says in plain words what each one is waiting for, and can show only the ones waiting for the customer', async () => {
  reset();
  const need = quotedOrder({ quote_status: 'quote_requested' }); delete need.o.quote;
  const waiting = quotedOrder({}, { sent_at: iso(3 * DAY), reminded_at: iso(1 * DAY) });
  const fresh = quotedOrder({}, { sent_at: new Date(NOW).toISOString() });
  const accepted = quotedOrder({ quote_status: 'quote_accepted' });
  const real = Date.now; Date.now = () => NOW;
  try {
    const all = (await call('GET /admin/quotes', { session: ADMIN, query: {} })).rendered.data;
    const text = (code) => (all.rows.find((r) => r[0] === code) || [])[3];
    assert.equal(text(need.o.order_code), 'Needs your price');
    assert.equal(text(waiting.o.order_code), 'Waiting for the customer. Sent 3 days ago, reminder sent');
    assert.equal(text(fresh.o.order_code), 'Waiting for the customer. Sent today');
    assert.equal(text(accepted.o.order_code), 'Accepted by the customer. Confirm the order.');
    assert.match(all.formHtml, /all open \(4\)/);
    assert.match(all.formHtml, /need your price \(1\)/);
    assert.match(all.formHtml, /waiting for the customer \(2\)/);
    const w = (await call('GET /admin/quotes', { session: ADMIN, query: { stage: 'waiting' } })).rendered.data;
    assert.deepEqual(w.rows.map((r) => r[0]).sort(), [waiting.o.order_code, fresh.o.order_code].sort());
    const q = (await call('GET /admin/quotes', { session: ADMIN, query: { stage: 'requested' } })).rendered.data;
    assert.deepEqual(q.rows.map((r) => r[0]), [need.o.order_code], 'the Dashboard card still opens exactly its own rows');
  } finally { Date.now = real; }
});

// ---------------------------------------------------------------- wiring
test('the quote reminder is email only, is not one of the switchable customer messages, and has its own box in Settings', () => {
  assert.ok(!messages.EVENTS.includes('quote_reminder'));
  const m = messages.buildMessage('quote_reminder', { orderCode: 'X', name: 'A', amountMinor: 100, quoteUrl: 'https://e.com/quote/t' });
  assert.equal(m.whatsapp, null);
  assert.match(m.email.html, /Review my quote/);
  assert.match(read('routes/admin/notifications.js'), /quote_reminder: 'Quote reminder \(automatic\)'/);
  assert.match(read('views/admin/settings.ejs'), /name="auto_remind_quote"/);
});

test('saving Settings: the quote box is saved only by a page that has it, so an older open page cannot switch it off', async () => {
  reset({ auto_remind_quote: 'on' });
  const db = require('../db');
  await call('POST /admin/settings/save', { session: ADMIN, body: { site_name: 'X', auto_remind_form: '1', auto_remind_payment: 'on' } });
  assert.equal(await db.getSetting('auto_remind_quote'), 'on', 'an older page (version 1) does not touch it');
  await call('POST /admin/settings/save', { session: ADMIN, body: { site_name: 'X', auto_remind_form: '2', auto_remind_payment: 'on', auto_remind_review: 'on' } });
  assert.equal(await db.getSetting('auto_remind_quote'), 'off', 'unticked on the new page');
  await call('POST /admin/settings/save', { session: ADMIN, body: { site_name: 'Y' } });
  assert.equal(await db.getSetting('auto_remind_quote'), 'off', 'a form without the marker changes nothing');
});

test('on a phone the quotes list is one card per quote (status and price form visible, nothing hidden to the right); other lists are unchanged', async () => {
  reset();
  const r = await call('GET /admin/quotes', { session: ADMIN, query: {} });
  assert.equal(r.rendered.data.stack, true);
  const v = read('views/admin/ops-log.ejs');
  assert.match(v, /table\.ops-stack td::before \{ content: attr\(data-label\)/);
  assert.match(v, /<table<%- _stack \? ' class="ops-stack"' : '' %>>/);
  assert.match(v, /<td data-label="<%= cols\[i\] %>">/);
  assert.doesNotMatch(v.replace(/var\([^)]*\)/g, ''), /#[0-9a-fA-F]{3,8}\b/, 'colours come from the admin theme');
  // the other pages that use this view do not ask for it
  ['routes/admin/ops.js', 'routes/admin/core.js'].forEach((f) => { try { assert.doesNotMatch(read(f), /stack: true/); } catch (e) { if (e.code === 'ENOENT') return; throw e; } });
  let open = false; const bad = []; const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g; let m;
  while ((m = re.exec(v))) { const t = m[0]; if (t === '<%%' || t === '%%>') continue; if (/^<%[=\-_#]?$/.test(t)) { if (open) bad.push(t); open = true; } else { if (!open) bad.push(t); open = false; } }
  assert.deepEqual(bad, []);
});
