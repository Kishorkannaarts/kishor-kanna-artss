// "Save UTR": the artist types in a UTR the customer sent on WhatsApp (routes/admin/payflow.js, services/orderflow.js submitPayment with byAdmin).
//
// The payment message the artist sends on WhatsApp has no web address (services/payment-share.js): the customer pays from their own UPI app and
// replies with the UTR. The artist types it into the order. These tests play that through the REAL routes and services and prove:
//   * it is saved exactly like a UTR typed on the website: the order waits for the bank check, nothing is approved, no money is on record yet
//   * no screenshot is needed, and nobody but the logged-in artist can use it (a customer cannot skip the screenshot with it)
//   * the same rules as the website: only while the order is waiting for that payment, a real-looking UTR, a UTR can never be used twice
//   * the customer is not sent a "we received your details" message (they were just talking to the artist) but still gets "payment received"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

process.env.SESSION_SECRET = 'a-test-secret-for-the-record-utr-tests';
const H = boot(['routes/orders', 'routes/payflow', 'routes/admin/payflow', 'routes/admin/orders', 'routes/admin/payment-verification']);
const ledger = require('../services/ledger');   // loaded after boot() so it talks to the pretend database
const { mongo, call, ADMIN, flash, mail, uploads } = H;
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const shot = { buffer: PNG, mimetype: 'image/png', originalname: 'screenshot.png' };
const PHONE = '9876543210';
let utrSeq = 0;
const nextUtr = () => String(512345670000 + (++utrSeq));

function reset() {
  mongo.reset();
  mongo.unique('orders', 'checkout_token'); mongo.unique('orders', 'original_lock');
  mongo.unique('manual_payments', 'utr_lock'); mongo.unique('manual_payments', 'open_lock');
  mongo.seed('services', [{ _id: 's1', title: 'Graphite Pencil Art', prices: { A4: 2000 }, created_at: '2026-01-01' }]);
  mongo.seed('payment_config', [{ _id: 'upi', value: { upi_id: 'kishor@okaxis', payee_name: 'Kishor Kanna Arts', advance_mode: 'percent', advance_percent: 50, qr_mode: 'dynamic',
    notify_events: { advance_instructions: true, payment_submitted: true, payment_verified: true, payment_rejected: true, production_started: true, balance_request: true, final_payment: true } } }]);
  mail.length = 0; uploads.length = 0; utrSeq = 0;
}

async function customerOrders(extra) {
  const r = await call('POST /order', { body: Object.assign({ name: 'Asha', phone: PHONE, email: 'asha@example.com', art_type: 'Graphite Pencil Art', size: 'A4', country: 'India',
    address_line: '12 Park Street', city: 'Hyderabad', state: 'Telangana', pincode: '500001', checkout_token: 'story-' + Math.random(), compressed_image_data: 'data:image/jpeg;base64,AAAAAAAAAAAAAAAAAAAA' }, extra || {}) });
  assert.ok(r.rendered && r.rendered.data.success, 'the order was placed: ' + JSON.stringify(r.rendered && r.rendered.data.error));
  return mongo.all('orders').find((o) => o.order_code === r.rendered.data.success);
}
const order = (n) => mongo.all('orders')[n || 0];
const id = (n) => String(order(n)._id);
const admin = (key, params, body, session) => call(key, { params: Object.assign({ id: id() }, params || {}), body: body || {}, session: session === undefined ? ADMIN : session });
const recordUtr = (utr, oid, session) => call('POST /admin/orders/:id/flow/record-utr', { params: { id: oid || id() }, body: { utr }, session: session === undefined ? ADMIN : session });
const customerPays = (over, oid) => call('POST /pay/submit', { body: Object.assign({ order_code: order(oid).order_code, phone: PHONE, utr: nextUtr() }, over || {}), file: shot });
const lastPaymentId = () => { const rows = mongo.all('manual_payments'); return String(rows[rows.length - 1]._id); };
const verify = (rupees, note) => admin('POST /admin/orders/:id/flow/verify/:pid', { pid: lastPaymentId() }, { verified_amount: String(rupees), note: note || '' });
const paidMinor = async (n) => (await ledger.totalsForOrder(id(n))).paid;
const approveArtwork = () => { const o = mongo.get('orders', id()); o.final_artwork_image = 'https://res.cloudinary.com/x/final.jpg'; o.customer_confirmed = true; };
const flowPage = (oid) => call('GET /admin/orders/:id/flow', { params: { id: oid || id() }, session: ADMIN });
const state = () => JSON.stringify([mongo.all('orders'), mongo.all('manual_payments'), mongo.all('payment_transactions')]);

function ejsProblems(text) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => text.slice(0, i).split('\n').length;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

// ---------------------------------------------------------------- the whole story
test('the customer pays from their own UPI app and replies with the UTR; the artist types it in, checks the bank and approves', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  assert.equal(order().flow_status, 'Advance Payment Pending');
  const advance = order().advance_due_minor;
  mail.length = 0;
  const picturesBefore = uploads.length;   // the customer's own reference photo from checkout

  const r = await recordUtr(' 5123 4567-0001 ');
  assert.match(flash(r, 'ok'), /^UTR saved\. Now check your bank, then approve the payment below\.$/);
  assert.ok(String(r.redirected).startsWith('/admin/orders/' + id() + '/flow?ok='), 'back on the order, where the bank check is');
  assert.equal(order().flow_status, 'Advance Payment Verification');
  assert.equal(order().status, 'Confirmed', 'the old status line is kept in step like for any submission');

  const rows = mongo.all('manual_payments');
  assert.equal(rows.length, 1);
  const rec = rows[0];
  assert.equal(rec.utr, '512345670001', 'spaces and dashes are removed');
  assert.equal(rec.utr_lock, '512345670001', 'and it is locked, so it can never be used again');
  assert.equal(rec.status, 'awaiting');
  assert.equal(rec.stage, 'advance');
  assert.equal(rec.amount_due_minor, advance, 'asked for exactly the advance');
  assert.equal(rec.screenshot_url, '', 'no screenshot');
  assert.equal(rec.recorded_by, 'kishor', 'it says who typed it in');
  assert.equal(rec.history.length, 1);
  assert.deepEqual({ action: rec.history[0].action, by: rec.history[0].by, note: rec.history[0].note }, { action: 'recorded', by: 'kishor', note: 'UTR sent by the customer on WhatsApp' });
  assert.equal(uploads.length, picturesBefore, 'nothing was uploaded');
  assert.equal(await paidMinor(), 0, 'no money is on record until the artist has checked the bank');

  const last = order().flow_history[order().flow_history.length - 1];
  assert.deepEqual({ from: last.from, to: last.to, by: last.by }, { from: 'Advance Payment Pending', to: 'Advance Payment Verification', by: 'kishor' });
  assert.match(last.note, /typed in by the artist/);

  assert.equal(mongo.all('notification_log').filter((d) => d.event === 'payment_submitted').length, 0, 'no "we received your details" message is queued');
  assert.equal(mail.some((m) => /received your/i.test(m.subject)), false, 'and no such email goes out: the customer was just talking to the artist');
  const aud = mongo.all('audit_log').filter((a) => a.action === 'flow.utr_recorded');
  assert.equal(aud.length, 1, 'the audit log has it');
  assert.equal(aud[0].actor, 'kishor');
  assert.equal(aud[0].entity_id, id());

  // the customer sees the same "being checked" page as after a website submission, and is not asked to pay again
  const pay = await call('POST /pay', { body: { order_code: order().order_code, phone: PHONE } });
  assert.equal(pay.rendered.data.flow, 'Advance Payment Verification');
  assert.equal(pay.rendered.data.waiting, true);
  assert.equal(pay.rendered.data.pay, null, 'no payment details are offered while it is being checked');

  // the bank check is still the artist's: an amount is required, and only then is the money recorded
  const noAmount = await admin('POST /admin/orders/:id/flow/verify/:pid', { pid: rec._id }, { verified_amount: '', note: '' });
  assert.match(flash(noAmount), /amount/i);
  assert.equal(await paidMinor(), 0);
  assert.equal(order().flow_status, 'Advance Payment Verification');
  const v = await verify(String(advance / 100));
  assert.match(flash(v, 'ok'), /Payment verified/);
  assert.equal(order().flow_status, 'Advance Payment Confirmed');
  assert.equal(await paidMinor(), advance);
  assert.ok(JSON.stringify(mongo.all('payment_transactions')).includes('512345670001'), 'the UTR is kept on the payment record');
  assert.ok(mail.some((m) => /Payment received, thank you/.test(m.subject)), 'the customer still gets the usual "payment received" email');
});

test('control: a UTR the customer types on the website still needs a screenshot and still sends the "we received your details" message', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  mail.length = 0;
  const noShot = await call('POST /pay/submit', { body: { order_code: order().order_code, phone: PHONE, utr: nextUtr() } });
  assert.match(String(noShot.rendered.data.error), /screenshot/i);
  assert.equal(mongo.all('manual_payments').length, 0);
  const r = await customerPays();
  assert.ok(r.rendered.data.success);
  const rec = mongo.all('manual_payments')[0];
  assert.ok(rec.screenshot_url, 'the picture is kept');
  assert.equal('recorded_by' in rec, false, 'a website submission is never marked as typed in by the artist');
  assert.equal(rec.history[0].action, 'submitted');
  assert.equal(rec.history[0].by, 'customer');
  assert.equal(order().flow_history[order().flow_history.length - 1].by, 'customer');
  assert.ok(mail.some((m) => /We received your advance payment details/.test(m.subject)), 'the customer is told their details arrived');
});

test('the balance is recorded the same way, for exactly the balance that is due', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays(); await verify(String(order().advance_due_minor / 100));
  await admin('POST /admin/orders/:id/flow/start-production');
  await admin('POST /admin/orders/:id/flow/artwork-completed');
  approveArtwork();
  const rb = await admin('POST /admin/orders/:id/flow/request-balance');
  assert.match(flash(rb, 'ok'), /Balance requested/);
  assert.equal(order().flow_status, 'Balance Payment Pending');
  const balance = order().balance_due_minor;
  assert.ok(balance > 0);
  const r = await recordUtr('BALANCE-UTR-0001');
  assert.match(flash(r, 'ok'), /UTR saved/);
  assert.equal(order().flow_status, 'Balance Payment Verification');
  const rec = mongo.all('manual_payments').find((p) => p.stage === 'balance');
  assert.equal(rec.utr, 'BALANCEUTR0001', 'letters are allowed, as some banks use them');
  assert.equal(rec.amount_due_minor, balance);
  assert.equal(rec.recorded_by, 'kishor');
  assert.equal(await paidMinor(), order().advance_due_minor, 'only the verified advance is on record');
  const v = await verify(String(balance / 100));
  assert.match(flash(v, 'ok'), /Payment verified/);
  assert.equal(order().flow_status, 'Fully Paid');
  assert.equal(await paidMinor(), Math.round(Number(order().estimated_price) * 100));
});

test('a part payment typed in is checked like any other: the artist enters what the bank really shows', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const advance = order().advance_due_minor;
  await recordUtr(nextUtr());
  const v = await verify(String((advance - 30000) / 100));
  assert.match(flash(v, 'ok'), /Payment verified/);
  assert.equal(order().flow_status, 'Advance Payment Pending', 'the bank showed less: back to waiting for the rest');
  assert.equal(await paidMinor(), advance - 30000);
  const again = await recordUtr(nextUtr());
  assert.match(flash(again, 'ok'), /UTR saved/, 'the customer paid the rest and sent a new UTR');
  assert.equal(mongo.all('manual_payments').length, 2);
  assert.equal(mongo.all('manual_payments')[1].amount_due_minor, 30000, 'asked only for what was still missing');
});

// ---------------------------------------------------------------- the rules
test('it is accepted only while the order is waiting for that payment', async () => {
  reset();
  await customerOrders();
  const attempt = async (why) => {
    const before = state();
    const r = await recordUtr(nextUtr());
    assert.match(flash(r), /not waiting for a payment right now/, why);
    assert.equal(state(), before, why + ': nothing changed');
  };
  await attempt('not confirmed yet');
  await admin('POST /admin/orders/:id/flow/confirm');
  assert.match(flash(await recordUtr(nextUtr()), 'ok'), /UTR saved/);
  await attempt('already waiting for the bank check');
  await verify(String(order().advance_due_minor / 100));
  await attempt('advance already confirmed');
  await admin('POST /admin/orders/:id/flow/start-production');
  await attempt('in production');
  mongo.get('orders', id()).flow_status = 'Order Cancelled';
  await attempt('cancelled');
});

test('only a real-looking UTR is saved: 8 to 22 letters or numbers', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const before = state();
  for (const bad of ['', '   ', '12', '1234567', 'x'.repeat(23), '12345678$90', '<script>alert(1)</script>', '4123 4567 89 01 22 33 44 55 66 77 88', undefined]) {
    const r = await recordUtr(bad);
    assert.match(flash(r), /does not look like a UTR number/, JSON.stringify(bad));
    assert.equal(state(), before, JSON.stringify(bad) + ': nothing saved');
  }
  assert.equal(order().flow_status, 'Advance Payment Pending');
  assert.match(flash(await recordUtr('12345678'), 'ok'), /UTR saved/, 'the shortest allowed');
});

test('a UTR can never be used twice, but one from a rejected payment can be typed in again', async () => {
  reset();
  const a = await customerOrders(); const b = await customerOrders();
  const ida = String(a._id), idb = String(b._id);
  await admin('POST /admin/orders/:id/flow/confirm', { id: ida }); await admin('POST /admin/orders/:id/flow/confirm', { id: idb });
  const shared = nextUtr();
  const first = await customerPays({ utr: shared }, 0);   // a customer submitted this UTR on the website for order A
  assert.ok(first.rendered.data.success);
  const before = state();
  const dup = await recordUtr(shared.toLowerCase(), idb);
  assert.match(flash(dup), /already used for another payment/, 'the same UTR on another order is refused, whatever its case');
  assert.equal(state(), before, 'nothing saved, order B still waits for its payment');
  assert.equal(mongo.get('orders', idb).flow_status, 'Advance Payment Pending');
  // order A's payment is rejected (the UTR was typed on the wrong order): the number is free again
  const rej = await call('POST /admin/orders/:id/flow/reject/:pid', { params: { id: ida, pid: lastPaymentId() }, body: { note: 'Not found in our bank' }, session: ADMIN });
  assert.match(flash(rej, 'ok'), /rejected/i);
  const ok = await recordUtr(shared, idb);
  assert.match(flash(ok, 'ok'), /UTR saved/);
  assert.equal(mongo.get('orders', idb).flow_status, 'Advance Payment Verification');
});

test('after a payment was rejected the artist can type in the corrected UTR', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays();
  await admin('POST /admin/orders/:id/flow/reject/:pid', { pid: lastPaymentId() }, { note: 'We could not find this payment' });
  assert.equal(order().flow_status, 'Payment Rejected');
  const page = await flowPage();
  assert.equal(page.rendered.data.canRecordUtr, true, 'the box is there again');
  const r = await recordUtr(nextUtr());
  assert.match(flash(r, 'ok'), /UTR saved/);
  assert.equal(order().flow_status, 'Advance Payment Verification');
  const rows = mongo.all('manual_payments');
  assert.deepEqual(rows.map((p) => p.status), ['rejected', 'awaiting'], 'the rejected one stays on record for the audit trail');
  assert.equal(rows[1].recorded_by, 'kishor');
  const v = await verify(String(order().advance_due_minor / 100));
  assert.match(flash(v, 'ok'), /Payment verified/);
  assert.equal(order().flow_status, 'Advance Payment Confirmed');
});

test('a double click saves it once and the second click gets a calm message, not an error page', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const utr = nextUtr();
  const [x, y] = await Promise.all([recordUtr(utr), recordUtr(utr)]);
  const kinds = [x, y].map((r) => (/[?&]ok=/.test(r.redirected) ? 'ok' : 'err')).sort();
  assert.deepEqual(kinds, ['err', 'ok']);
  assert.equal(mongo.all('manual_payments').length, 1);
  assert.equal(order().flow_status, 'Advance Payment Verification');
  assert.equal(order().flow_history.filter((h) => h.to === 'Advance Payment Verification').length, 1);
});

test('a payment already waiting for the bank check is never doubled, even if the order page was not yet updated', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  // what a crash half-way could leave behind: the waiting payment exists, the order still says "waiting for the customer"
  mongo.seed('manual_payments', [{ _id: 'mp_stale', order_id: id(), order_code: order().order_code, stage: 'advance', status: 'awaiting', utr: '999999999999', utr_lock: '999999999999',
    open_lock: id() + ':advance', amount_due_minor: order().advance_due_minor, screenshot_url: 'private/x', created_at: new Date().toISOString(), history: [] }]);
  const before = state();
  const r = await recordUtr(nextUtr());
  assert.equal(flash(r), 'A payment is already waiting for your bank check on this order. Approve or reject it below first.');
  assert.equal(state(), before, 'nothing was added');
  assert.equal(order().flow_status, 'Advance Payment Pending');
});

test('the artist\'s name on the order history and on the payment is tidied the same way', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const r = await recordUtr(nextUtr(), id(), { isAdmin: true, adminUser: '  ' + 'k'.repeat(90) + '  ' });
  assert.match(flash(r, 'ok'), /UTR saved/);
  const last = order().flow_history[order().flow_history.length - 1];
  assert.equal(last.by, 'k'.repeat(60), 'cut to 60 letters in the order history');
  assert.equal(mongo.all('manual_payments')[0].recorded_by, 'k'.repeat(60), 'and on the payment');
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await recordUtr(nextUtr(), id(), { isAdmin: true, adminUser: '   kishor   ' });
  assert.equal(order().flow_history[order().flow_history.length - 1].by, 'kishor', 'spaces are removed');
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await recordUtr(nextUtr(), id(), { isAdmin: true, adminUser: '   ' });
  assert.equal(order().flow_history[order().flow_history.length - 1].by, 'admin', 'a blank name still says an admin did it, never "customer"');
  assert.equal(mongo.all('manual_payments')[0].recorded_by, 'admin');
  assert.equal(order().flow_status, 'Advance Payment Verification');
});

// ---------------------------------------------------------------- who can use it
test('only the logged-in artist can use it, and a customer cannot use it to skip the screenshot', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  const before = state();
  for (const session of [{}, { isAdmin: false }, { adminUser: 'kishor' }]) {
    const r = await recordUtr(nextUtr(), id(), session);
    assert.match(String(r.redirected), /login/, 'sent to the login page: ' + JSON.stringify(session));
    assert.equal(state(), before);
  }
  // a customer who sends the artist's field along with their payment is still asked for the picture
  const sneaky = await call('POST /pay/submit', { body: { order_code: order().order_code, phone: PHONE, utr: nextUtr(), byAdmin: 'kishor', recorded_by: 'kishor' } });
  assert.match(String(sneaky.rendered.data.error), /screenshot/i);
  assert.equal(state(), before);
  // and a customer's form can never name the artist: the route reads only the logged-in name
  const walk = (dir) => fs.readdirSync(path.join(__dirname, '..', dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]));
  for (const f of walk('routes').filter((n) => n.endsWith('.js'))) {
    const src = read(f);
    assert.equal(/(body|query|params)\.byAdmin|byAdmin\s*[:=]\s*(req\.)?(body|query)/.test(src), false, f + ' never takes the artist\'s name from the request');
    if (f !== 'routes/admin/payflow.js') assert.equal(/byAdmin/.test(src), false, f + ' does not use the artist-only path');
  }
  assert.match(read('routes/admin/payflow.js'), /byAdmin: adminName\(req\)/);
  assert.match(read('routes/admin/payflow.js'), /app\.post\('\/admin\/orders\/:id\/flow\/record-utr', requireAdmin, run\(/);
});

// ---------------------------------------------------------------- a ready-made original
test('a ready-made original: typing the UTR holds the piece for this customer until the bank check, and is refused if somebody else has it', async () => {
  reset();
  const ART = 'a1a1a1a1a1a1a1a1a1a1a1a1';
  mongo.seed('artworks', [{ _id: ART, artwork_mode: 'original', title: 'Lion', price: '9000' }]);
  mongo.seed('orders', [{ _id: 'b1b1b1b1b1b1b1b1b1b1b1b1', order_code: 'KKA-ORIG-1', name: 'Asha', email: 'asha@example.com', phone: PHONE, status: 'Received', flow_status: 'Awaiting Admin Confirmation',
    order_type: 'original', artwork_id: ART, artwork_title: 'Lion', estimated_price: '9000' }]);
  const oid = 'b1b1b1b1b1b1b1b1b1b1b1b1';
  assert.match(flash(await call('POST /admin/orders/:id/flow/confirm', { params: { id: oid }, session: ADMIN }), 'ok'), /Order confirmed/);
  assert.equal(mongo.get('artworks', ART).reserved_by_order, oid);
  assert.ok(mongo.get('artworks', ART).reserved_until, 'held for a time while the customer is asked to pay');

  // somebody else buys it first: the artist is told, and nothing is saved
  const mine = JSON.stringify(mongo.get('artworks', ART));
  mongo.get('artworks', ART).sold = true; mongo.get('artworks', ART).sold_to_order = 'someone-else';
  const before = state();
  const refused = await recordUtr(nextUtr(), oid);
  assert.equal(flash(refused), 'This original artwork is no longer free for this customer (it was bought by, or is held for, another customer). The UTR was not saved. If the customer already paid, cancel this order to refund them.');
  assert.equal(/Please do not pay|Contact us/.test(flash(refused)), false, 'the artist is not told what a customer would be told');
  assert.equal(state(), before);
  assert.equal(mongo.get('orders', oid).flow_status, 'Advance Payment Pending');

  // free again (back to the way it was): the UTR is saved and the piece stays held until the artist decides
  const art = mongo.get('artworks', ART);
  Object.keys(art).forEach((k) => delete art[k]); Object.assign(art, JSON.parse(mine));
  const ok = await recordUtr(nextUtr(), oid);
  assert.match(flash(ok, 'ok'), /UTR saved/);
  assert.equal(mongo.get('orders', oid).flow_status, 'Advance Payment Verification');
  assert.equal(mongo.get('artworks', ART).reserved_by_order, oid);
  assert.equal(mongo.get('artworks', ART).reserved_until, undefined, 'no end time while the payment waits for the artist\'s bank check');
});

// ---------------------------------------------------------------- the pages
test('the order page offers the box only while a payment is really being waited for', async () => {
  reset();
  await customerOrders();
  let page = await flowPage();
  assert.equal(page.rendered.data.canRecordUtr, false, 'not confirmed yet');
  await admin('POST /admin/orders/:id/flow/confirm');
  page = await flowPage();
  assert.equal(page.rendered.view, 'admin/order-flow');
  assert.equal(page.rendered.data.canRecordUtr, true, 'waiting for the advance');
  assert.equal(page.rendered.data.stageDue, order().advance_due_minor);
  await recordUtr(nextUtr());
  assert.equal((await flowPage()).rendered.data.canRecordUtr, false, 'already waiting for the bank check: no second box');
  await verify(String(order().advance_due_minor / 100));
  assert.equal((await flowPage()).rendered.data.canRecordUtr, false, 'advance confirmed');
  // nothing due: the money is already on record for what was asked
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  mongo.seed('payment_transactions', [{ _id: 't1', type: 'payment', order_id: id(), amount_minor: order().advance_due_minor }]);
  const full = await flowPage();
  assert.equal(full.rendered.data.stageDue, 0);
  assert.equal(full.rendered.data.canRecordUtr, false, 'no box when nothing is due');
});

test('a typed-in payment shows who typed it and has no screenshot link, on both admin pages', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await recordUtr(nextUtr());
  const one = await flowPage();
  assert.equal(one.rendered.data.payments.length, 1);
  assert.equal(one.rendered.data.payments[0].recorded_by, 'kishor');
  assert.equal(one.rendered.data.payments[0].screenshot_link, '', 'no private link for a picture that does not exist');
  const queue = await call('GET /admin/payment-verification', { session: ADMIN, query: {} });
  assert.equal(queue.rendered.view, 'admin/payment-verification');
  assert.equal(queue.rendered.data.items.length, 1);
  assert.equal(queue.rendered.data.items[0].recorded_by, 'kishor');
  assert.equal(queue.rendered.data.items[0].screenshot_link, '');
  assert.equal(queue.rendered.data.pendingCount, 1, 'it waits in the usual "Waiting for you" list');
  // a customer's own submission still gets its private picture link
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  await customerPays();
  const own = await flowPage();
  assert.match(own.rendered.data.payments[0].screenshot_link, /^https:\/\/signed\.example\//);
  assert.equal(own.rendered.data.payments[0].recorded_by, undefined);
});

test('the form on the order page posts safely to the right place, and the pages say who typed a UTR in', () => {
  const flow = read('views/admin/order-flow.ejs'), queue = read('views/admin/payment-verification.ejs');
  assert.deepEqual(ejsProblems(flow), []); assert.deepEqual(ejsProblems(queue), []);
  const form = flow.slice(flow.indexOf("<% if (typeof canRecordUtr !== 'undefined' && canRecordUtr) { %>"));
  const end = form.indexOf('</form>');
  assert.ok(end > 0, 'the box is only drawn while canRecordUtr says so');
  const box = form.slice(0, end);
  assert.match(box, /<form method="POST" action="\/admin\/orders\/<%= order\.id %>\/flow\/record-utr"/);
  assert.match(box, /<input type="hidden" name="_csrf" value="<%= csrfToken %>">/);
  assert.match(box, /<input type="text" name="utr" maxlength="40" required autocomplete="off"/);
  assert.match(box, /<button class="btn btn-primary">Save UTR<\/button>/);
  assert.match(box, /Nothing is approved until you do that\./);
  assert.equal((flow.match(/flow\/record-utr/g) || []).length, 1, 'one box on the page');
  assert.equal(/onclick=|onsubmit=|<script/i.test(box), false, 'no inline scripts (the site forbids them)');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(box), false, 'the admin look (and its dark mode) decides the colours');
  assert.equal((box.match(/<form/g) || []).length, 1);
  assert.match(flow, /<%= p\.recorded_by \? 'UTR typed in by ' \+ p\.recorded_by \+ ' from the customer\\'s WhatsApp reply \(no screenshot\)' : 'Submitted' %>/);
  assert.match(queue, /<% if \(p\.recorded_by\) \{ %><p class="le-help">UTR typed in by <b><%= p\.recorded_by %><\/b> from the customer's WhatsApp reply\. There is no screenshot\.<\/p><% \} %>/);
  assert.match(flow, /<% if \(p\.screenshot_link\) \{ %>/, 'the picture link is only drawn when there is a picture');
  assert.match(queue, /<% if \(p\.screenshot_link\) \{ %>/);
});

test('looking at the order page changes nothing and sends nothing', async () => {
  reset();
  await customerOrders();
  await admin('POST /admin/orders/:id/flow/confirm');
  mail.length = 0;
  const before = state();
  await flowPage(); await flowPage();
  assert.equal(state(), before);
  assert.equal(mail.length, 0);
});
