// A customer fixing the delivery address or phone of their own order on the Track Order page.
//   * only with the e-mailed code, only before the parcel is sent, at most 3 times, never the country
//   * an order with no e-mail on file cannot be changed this way (anyone who knew the Order ID and phone could redirect the parcel)
//   * the street address is not put on the page until the code is checked
//   * the shop and the customer are both told what changed; the Orders page shows a tag until the parcel is sent
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

process.env.SESSION_SECRET = 'a-test-secret-shared-by-every-link';
const H = boot(['routes/orders', 'routes/admin/orders']);
const { mongo, call, mail, ADMIN } = H;
const db = require('../db');
const limiters = require('../services/limiters');
const ac = require('../services/address-change');
const helpers = require('../services/helpers');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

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

const CODE = 'KKA-100001-AAAAA';
const BASE = { _id: 'o1', order_code: CODE, name: 'Meera Rao', phone: '9876500002', email: 'meera@example.com', status: 'Confirmed', flow_status: 'Advance Payment Confirmed',
  country: 'India', address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', created_at: '2026-12-01T10:00:00.000Z' };
const NEW = { address_line: '45 Lake View Road, Adyar', city: 'Chennai', state: 'Tamil Nadu', pincode: '600020', new_phone: '9876511111' };
const form = (over) => Object.assign({ order_code: CODE, phone: '9876500002' }, NEW, over || {});
const verified = () => ({ trackVerified: { [CODE]: Date.now() + 10 * 60000 } });
const order = () => mongo.all('orders')[0];
const SAVED = ['address_line', 'city', 'state', 'pincode', 'phone'];
const saved = () => JSON.stringify(SAVED.map((k) => order()[k]));

function reset(over) {
  mongo.reset(); mail.length = 0;
  mongo.seed('orders', [Object.assign({}, BASE, over || {})]);
  process.env.NOTIFY_EMAIL = 'owner@example.com';
}
const post = (body, session) => call('POST /track-order/address', { body, session: session === undefined ? verified() : session });
const data = (r) => (r.rendered && r.rendered.data) || {};

// ---------------------------------------------------------------- the rules (pure)
test('availability: open until the parcel is sent, never for a cancelled order', () => {
  assert.deepEqual(ac.availability(BASE), { ok: true, left: 3 });
  for (const status of ['Received', 'Confirmed', 'In Progress', 'Completed', 'Artwork Sent - Awaiting Confirmation', 'Customer Confirmed', 'Packing']) assert.equal(ac.availability(Object.assign({}, BASE, { status, flow_status: undefined })).ok, true, status);
  for (const flow of ['Order Placed', 'Awaiting Admin Confirmation', 'Advance Payment Pending', 'Advance Payment Confirmed', 'Artwork in Production', 'Artwork Completed', 'Balance Payment Pending', 'Fully Paid', 'Packing', 'Payment Rejected']) assert.equal(ac.availability(Object.assign({}, BASE, { status: 'Confirmed', flow_status: flow })).ok, true, flow);
  for (const status of ['Shipped', 'Delivered']) assert.deepEqual(ac.availability(Object.assign({}, BASE, { status, flow_status: undefined })), { ok: false, reason: 'shipped' }, status);
  for (const flow of ['Shipped', 'Delivered']) assert.deepEqual(ac.availability(Object.assign({}, BASE, { flow_status: flow })), { ok: false, reason: 'shipped' }, flow);
  assert.deepEqual(ac.availability(Object.assign({}, BASE, { status: 'Cancelled' })), { ok: false, reason: 'cancelled' });
  for (const flow of ['Order Cancelled', 'Refund Initiated', 'Refund Completed']) assert.deepEqual(ac.availability(Object.assign({}, BASE, { flow_status: flow })), { ok: false, reason: 'cancelled' }, flow);
});

test('availability: tracking details or a dispatch time mean the parcel is sent, whatever the status says', () => {
  for (const over of [{ dispatched_at: '2026-12-10T10:00:00Z' }, { tracking_number: 'D123' }, { tracking_url: 'https://t.example.com/x' }, { delivered_at: '2026-12-12T10:00:00Z' }]) {
    assert.deepEqual(ac.availability(Object.assign({}, BASE, over)), { ok: false, reason: 'shipped' }, JSON.stringify(over));
  }
});

test('availability: needs an e-mail on the order, and stops after 3 changes', () => {
  for (const email of ['', '   ', undefined, null]) assert.deepEqual(ac.availability(Object.assign({}, BASE, { email })), { ok: false, reason: 'no-email' }, JSON.stringify(email));
  const one = { at: 'x', changed: ['city'], before: {}, after: {} };
  assert.deepEqual(ac.availability(Object.assign({}, BASE, { address_changes: [one] })), { ok: true, left: 2 });
  assert.deepEqual(ac.availability(Object.assign({}, BASE, { address_changes: [one, one] })), { ok: true, left: 1 });
  assert.deepEqual(ac.availability(Object.assign({}, BASE, { address_changes: [one, one, one] })), { ok: false, reason: 'limit' });
  assert.deepEqual(ac.availability(Object.assign({}, BASE, { address_changes: [one, one, one, one] })), { ok: false, reason: 'limit' });
  assert.equal(ac.availability(Object.assign({}, BASE, { address_changes: 'junk' })).ok, true, 'a broken history is ignored');
  for (const bad of [null, undefined, 0, 'x']) assert.deepEqual(ac.availability(bad), { ok: false, reason: 'cancelled' }, 'nothing to change: ' + JSON.stringify(bad));
  assert.equal(ac.availability([]).ok, false);
});

test('forPage: the page shows nothing private until the code is checked', () => {
  const noCode = ac.forPage(BASE, { verified: false });
  assert.deepEqual(noCode, { state: 'verify', left: 3 });
  assert.ok(!JSON.stringify(noCode).includes('Rose Street') && !JSON.stringify(noCode).includes('600001') && !JSON.stringify(noCode).includes('9876500002'));
  assert.deepEqual(ac.forPage(BASE), { state: 'verify', left: 3 }, 'no option at all counts as not checked');
  const yes = ac.forPage(BASE, { verified: true });
  assert.equal(yes.state, 'form');
  assert.deepEqual(yes.values, { address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', phone: '9876500002' });
  assert.equal(yes.india, true); assert.equal(yes.country, 'India'); assert.equal(yes.left, 3);
});

test('forPage: a sentence when the parcel is sent, nothing when delivered or cancelled', () => {
  const sent = ac.forPage(Object.assign({}, BASE, { status: 'Shipped', flow_status: 'Shipped' }), { verified: true });
  assert.equal(sent.state, 'note'); assert.equal(sent.message, ac.MESSAGES.shipped);
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { status: 'Delivered', flow_status: 'Delivered' }), { verified: true }), { state: 'none' });
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { status: 'Delivered', flow_status: undefined }), { verified: true }), { state: 'none' });
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { status: 'Shipped', flow_status: 'Delivered' }), { verified: true }), { state: 'none' }, 'delivered by the new flow alone');
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { status: 'Delivered', flow_status: 'Shipped' }), { verified: true }), { state: 'none' }, 'delivered by the old status alone');
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { delivered_at: '2026-12-12T10:00:00Z', tracking_number: 'D1' }), { verified: true }), { state: 'none' });
  assert.deepEqual(ac.forPage(Object.assign({}, BASE, { status: 'Cancelled' }), { verified: true }), { state: 'none' });
  assert.equal(ac.forPage(Object.assign({}, BASE, { email: '' }), { verified: true }).message, ac.MESSAGES['no-email']);
  assert.equal(ac.forPage(Object.assign({}, BASE, { address_changes: [{}, {}, {}] }), { verified: true }).message, ac.MESSAGES.limit);
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: 'United States' }), { verified: true }).india, false);
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: 'india' }), { verified: true }).india, true);
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: '' }), { verified: true }).india, true, 'an old order with no country is an Indian order');
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: '' }), { verified: true }).country, 'India', 'and the page says India');
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: undefined }), { verified: true }).country, 'India');
  assert.equal(ac.forPage(Object.assign({}, BASE, { country: 'Singapore' }), { verified: true }).country, 'Singapore');
});

test('clean: a good form gives the new values and says which ones changed', () => {
  const r = ac.clean(NEW, BASE);
  assert.equal(r.ok, true);
  assert.deepEqual(r.values, { address_line: '45 Lake View Road, Adyar', city: 'Chennai', state: 'Tamil Nadu', pincode: '600020', phone: '9876511111' });
  assert.deepEqual(r.changed, ['address_line', 'pincode', 'phone']);
  assert.deepEqual(r.before, { address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', phone: '9876500002' });
  const same = ac.clean({ address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', new_phone: '9876500002' }, BASE);
  assert.deepEqual(same.changed, [], 'typing what is saved changes nothing');
  const spaced = ac.clean({ address_line: '  12   Rose  Street ', city: ' Chennai', state: 'Tamil  Nadu ', pincode: ' 600001 ', new_phone: '98765 00002' }, BASE);
  assert.deepEqual(spaced.changed, [], 'extra spaces are not a change');
  const oldSpaced = Object.assign({}, BASE, { address_line: ' 12   Rose  Street ', city: 'Chennai ', state: ' Tamil Nadu', pincode: ' 600001' });
  assert.deepEqual(ac.clean({ address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', new_phone: '9876500002' }, oldSpaced).changed, [], 'extra spaces in what is saved are not a change either');
  assert.equal(ac.clean(NEW, oldSpaced).before.address_line, '12 Rose Street', 'and the old address is remembered tidy');
  assert.deepEqual(ac.clean(Object.assign({}, NEW, { city: 'Madurai' }), BASE).changed, ['address_line', 'city', 'pincode', 'phone']);
});

test('clean: every box is checked, with a plain sentence', () => {
  const bad = (over) => ac.clean(Object.assign({}, NEW, over), BASE);
  assert.equal(bad({ address_line: '' }).error, 'Please type the full address: house or flat number, street and area.');
  assert.equal(bad({ address_line: 'abc' }).error, 'Please type the full address: house or flat number, street and area.');
  assert.equal(bad({ address_line: 'x'.repeat(201) }).error, 'The address is too long. Please keep it under 200 letters.');
  assert.equal(bad({ address_line: 'x'.repeat(200) }).ok, true);
  assert.equal(bad({ city: '' }).error, 'Please type the city.');
  assert.equal(bad({ city: 'C' }).error, 'Please type the city.');
  assert.equal(bad({ city: 'c'.repeat(81) }).error, 'The city name is too long.');
  assert.equal(bad({ state: '' }).error, 'Please type the state.');
  assert.equal(bad({ state: 'T' }).error, 'Please type the state.');
  assert.equal(bad({ state: 's'.repeat(81) }).error, 'The state name is too long.');
  for (const pincode of ['', '60002', '6000200', 'abcdef', '60 0020', '600 020', '6000a0']) assert.equal(bad({ pincode }).error, 'Please type a 6-digit PIN code.', JSON.stringify(pincode));
  for (const new_phone of ['', '123456', 'abc', '+', '1234567890123456', '+91', undefined]) assert.equal(bad({ new_phone }).error, ac.clean(Object.assign({}, NEW, { new_phone: '1' }), BASE).error, JSON.stringify(new_phone));
  assert.equal(bad({ new_phone: 9876511111 }).ok, false, 'a number that is not text is not a phone');
  assert.equal(bad({ new_phone: ['9876511111'] }).ok, false);
  assert.equal(bad({ new_phone: '+919876511111' }).ok, true);
  assert.equal(bad({ new_phone: '1234567' }).ok, true);
  assert.equal(bad({ new_phone: '123456789012345' }).ok, true);
});

test('clean: the first problem is the one reported, in the order of the boxes', () => {
  assert.equal(ac.clean({}, BASE).error, 'Please type the full address: house or flat number, street and area.');
  assert.equal(ac.clean({ address_line: '12 Rose Street' }, BASE).error, 'Please type the city.');
  assert.equal(ac.clean({ address_line: '12 Rose Street', city: 'Chennai' }, BASE).error, 'Please type the state.');
  assert.equal(ac.clean({ address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu' }, BASE).error, 'Please type a 6-digit PIN code.');
  assert.equal(ac.clean({ address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, BASE).error, ac.clean(Object.assign({}, NEW, { new_phone: '1' }), BASE).error);
  for (const body of [null, undefined, 'x', 5, []]) assert.equal(ac.clean(body, BASE).ok, false);
});

test('clean: outside India the postal code is letters and digits, and is kept in capitals', () => {
  const us = Object.assign({}, BASE, { country: 'United States' });
  assert.equal(ac.clean(Object.assign({}, NEW, { pincode: '10001' }), us).ok, true);
  const uk = ac.clean(Object.assign({}, NEW, { pincode: 'sw1a 1aa' }), us);
  assert.equal(uk.ok, true); assert.equal(uk.values.pincode, 'SW1A 1AA');
  for (const pincode of ['', '1', '12', '!!!', '<b>', 'a'.repeat(13), '-123', '123-']) assert.equal(ac.clean(Object.assign({}, NEW, { pincode }), us).error, 'Please type the postal code.', JSON.stringify(pincode));
  assert.equal(ac.clean(Object.assign({}, NEW, { pincode: '12-34' }), us).ok, true);
});

test('clean: tags and hidden characters are removed, and things that are not text are ignored', () => {
  const r = ac.clean({ address_line: '12 <b>Rose</b>\u0000 Street\u202e\n\tNear park', city: 'Chen<nai', state: 'Tamil\u0007 Nadu', pincode: '600001', new_phone: '98765\u000011111' }, BASE);
  assert.equal(r.ok, true);
  assert.equal(r.values.address_line, '12 bRose/b Street\u202e Near park'.replace('bRose/b', 'bRose/b'));
  assert.ok(!/[<>]/.test(JSON.stringify(r.values)));
  assert.ok(!/[\u0000-\u001f]/.test(JSON.stringify(r.values).replace(/\\u0000|\\n|\\t/g, '')));
  assert.equal(r.values.city, 'Chennai');
  assert.equal(r.values.state, 'Tamil Nadu');
  for (const junk of [{ a: 1 }, ['x'], 5, null, true]) assert.equal(ac.clean(Object.assign({}, NEW, { address_line: junk }), BASE).ok, false);
});

test('the phone is cleaned exactly like the order form cleans it', () => {
  for (const raw of ['9876511111', ' +91 98765 11111 ', '98765-11111', '(987) 651 1111', '+', '', undefined, null, '++91 123', 'abc', '+1 (415) 555-0100', 9876511111]) {
    assert.equal(ac.cleanPhone(raw), helpers.cleanPhone(raw), JSON.stringify(raw));
  }
});

test('describe: one readable line for an e-mail', () => {
  assert.equal(ac.describe({ address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', phone: '9876500002' }), '12 Rose Street, Chennai, Tamil Nadu 600001. Phone 9876500002');
  assert.equal(ac.describe({ address_line: '12 Rose Street' }), '12 Rose Street');
  assert.equal(ac.describe(null), '');
});

// ---------------------------------------------------------------- the route
test('without the e-mailed code nothing is saved, nobody is e-mailed, and the customer is told to verify', async () => {
  reset();
  const r = await post(form(), {});
  assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']));
  assert.equal(data(r).addressError, ac.MESSAGES.verify);
  assert.equal(mail.length, 0);
  assert.equal(order().address_changes, undefined);
  const expired = await post(form(), { trackVerified: { [CODE]: Date.now() - 1000 } });
  assert.equal(data(expired).addressError, ac.MESSAGES.verify, 'a code that ran out does not count');
  const other = await post(form(), { trackVerified: { 'KKA-OTHER-1': Date.now() + 60000 } });
  assert.equal(data(other).addressError, ac.MESSAGES.verify, 'a code for another order does not count');
  assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']));
});

test('with the code the new details are saved, remembered, and both sides are told', async () => {
  reset();
  const r = await post(form());
  assert.ok(!r.redirected);
  assert.equal(r.rendered.view, 'track-order');
  assert.equal(saved(), JSON.stringify(['45 Lake View Road, Adyar', 'Chennai', 'Tamil Nadu', '600020', '9876511111']));
  assert.ok(data(r).addressOk && /Saved/.test(data(r).addressOk), data(r).addressOk);
  assert.equal(data(r).addressError, null);
  assert.equal(order().country, 'India', 'the country is never changed here');
  assert.equal(order().status, 'Confirmed'); assert.equal(order().flow_status, 'Advance Payment Confirmed');
  assert.equal(order().name, 'Meera Rao'); assert.equal(order().email, 'meera@example.com');
  assert.equal(order().address_changes.length, 1);
  const entry = order().address_changes[0];
  assert.deepEqual(entry.changed, ['address_line', 'pincode', 'phone']);
  assert.equal(entry.before.address_line, '12 Rose Street'); assert.equal(entry.before.phone, '9876500002');
  assert.equal(entry.after.address_line, '45 Lake View Road, Adyar'); assert.equal(entry.after.phone, '9876511111');
  assert.ok(Date.parse(entry.at) > Date.now() - 60000 && order().address_changed_at === entry.at);
  // the page now carries the NEW phone in every form, so the next button still finds the order
  assert.equal(data(r).order.phone, '9876511111');
  assert.equal(data(r).order.address_line, '45 Lake View Road, Adyar');
});

test('the customer gets a copy and the shop gets the news, with old and new details', async () => {
  reset();
  await post(form());
  assert.equal(mail.length, 2, JSON.stringify(mail.map((m) => m.subject)));
  const toCustomer = mail.find((m) => m.to === 'meera@example.com');
  assert.ok(toCustomer && toCustomer.subject === 'Your delivery details were updated - ' + CODE);
  assert.ok(toCustomer.html.includes('45 Lake View Road, Adyar') && toCustomer.html.includes('12 Rose Street') && /did not do this/.test(toCustomer.html));
  const toOwner = mail.find((m) => m.to === 'owner@example.com');
  assert.ok(toOwner && toOwner.subject === 'Address changed by customer - ' + CODE);
  assert.ok(toOwner.html.includes('45 Lake View Road, Adyar') && toOwner.html.includes('12 Rose Street') && /print it again/.test(toOwner.html));
  assert.ok(toOwner.html.includes('9876511111') && toOwner.html.includes('9876500002'));
});

test('without NOTIFY_EMAIL only the customer is e-mailed; a mail that fails does not undo the change', async () => {
  reset(); delete process.env.NOTIFY_EMAIL;
  await post(form());
  assert.equal(mail.length, 1); assert.equal(mail[0].to, 'meera@example.com');
  assert.equal(order().city, 'Chennai'); assert.equal(order().pincode, '600020');
});

test('what the customer typed is shown safely in the e-mails', async () => {
  reset();
  await post(form({ address_line: '9 "Quote" & Sons Lane' }));
  const html = mail.map((m) => m.html).join('\n');
  assert.ok(html.includes('9 &quot;Quote&quot; &amp; Sons Lane'), html);
  assert.ok(!html.includes('"Quote"'));
});

test('typing what is already saved changes nothing and sends nothing', async () => {
  reset();
  const r = await post(form({ address_line: '12 Rose Street', pincode: '600001', new_phone: '9876500002' }));
  assert.ok(/already the same/.test(data(r).addressOk), data(r).addressOk);
  assert.equal(mail.length, 0);
  assert.equal(order().address_changes, undefined); assert.equal(order().address_changed_at, undefined);
});

test('a wrong phone finds no order and changes nothing', async () => {
  reset();
  const r = await post(form({ phone: '9000000000' }));
  assert.ok(!data(r).order, 'no order is shown');
  assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']));
  assert.equal(mail.length, 0);
  const trick = await post(form({ phone: { $gt: '' }, order_code: { $gt: '' } }));
  assert.ok(!data(trick).order);
  assert.equal(order().address_changes, undefined);
});

test('once the parcel is sent, or the order is cancelled, nothing can be changed', async () => {
  const cases = [
    [{ status: 'Shipped', flow_status: 'Shipped' }, ac.MESSAGES.shipped], [{ status: 'Delivered', flow_status: 'Delivered' }, ac.MESSAGES.shipped],
    [{ status: 'Shipped', flow_status: undefined }, ac.MESSAGES.shipped], [{ dispatched_at: '2026-12-10T10:00:00Z' }, ac.MESSAGES.shipped], [{ tracking_number: 'D1' }, ac.MESSAGES.shipped],
    [{ status: 'Cancelled' }, ac.MESSAGES.cancelled], [{ flow_status: 'Order Cancelled' }, ac.MESSAGES.cancelled], [{ flow_status: 'Refund Completed' }, ac.MESSAGES.cancelled]
  ];
  for (const [over, message] of cases) {
    reset(over);
    const r = await post(form());
    assert.equal(data(r).addressError, message, JSON.stringify(over));
    assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']), JSON.stringify(over));
    assert.equal(mail.length, 0);
  }
});

test('an order with no e-mail cannot be changed here, even though it needs no code to look at', async () => {
  for (const email of ['', undefined]) {
    reset({ email });
    const r = await post(form(), {});
    assert.equal(data(r).addressError, ac.MESSAGES['no-email']);
    assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']));
    assert.equal(mail.length, 0);
  }
});

// The order looked open when it was read, and was sent (or cancelled) a moment before the save. The save itself must refuse.
const RACES = [
  [{ status: 'Shipped' }, 'shipped'], [{ status: 'Delivered' }, 'shipped'], [{ status: 'Cancelled' }, 'cancelled'],
  [{ flow_status: 'Shipped' }, 'shipped'], [{ flow_status: 'Delivered' }, 'shipped'], [{ flow_status: 'Order Cancelled' }, 'cancelled'],
  [{ flow_status: 'Refund Initiated' }, 'cancelled'], [{ flow_status: 'Refund Completed' }, 'cancelled']
];
for (const [change, kind] of RACES) {
  test('a parcel sent or cancelled in the same moment is not changed: ' + JSON.stringify(change), async (t) => {
    reset();
    const real = db.findOne;
    let once = true;
    db.findOne = async (col, filter, sort) => {
      const found = await real(col, filter, sort);
      if (col === 'orders' && once) { once = false; Object.assign(mongo.get('orders', 'o1'), change); }
      return found;
    };
    t.after(() => { db.findOne = real; });
    const r = await post(form());
    assert.equal(data(r).addressError, ac.MESSAGES[kind], 'the customer is told what happened');
    assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']), 'the details stayed as they were');
    assert.equal(order().address_changes, undefined);
    assert.equal(order().address_changed_at, undefined);
    assert.equal(mail.length, 0, 'no e-mail says it was changed');
  });
}

test('at most 3 changes; the 4th is refused', async () => {
  reset();
  const steps = [['111 First Street'], ['222 Second Street'], ['333 Third Street'], ['444 Fourth Street']];
  const results = [];
  for (const [address_line] of steps) results.push(await post(form({ address_line, new_phone: order().phone })));
  assert.ok(data(results[0]).addressOk && data(results[1]).addressOk && data(results[2]).addressOk);
  assert.equal(data(results[3]).addressError, ac.MESSAGES.limit);
  assert.equal(order().address_line, '333 Third Street');
  assert.equal(order().address_changes.length, 3);
  assert.deepEqual(order().address_changes.map((c) => c.after.address_line), ['111 First Street', '222 Second Street', '333 Third Street']);
  assert.equal(mail.length, 6, 'two e-mails for each of the 3 changes');
});

test('every wrong box is refused with a sentence, keeps what was typed, and saves nothing', async () => {
  const cases = [
    [{ address_line: '' }, 'Please type the full address'], [{ city: '' }, 'Please type the city.'], [{ state: '' }, 'Please type the state.'],
    [{ pincode: '60002' }, 'Please type a 6-digit PIN code.'], [{ new_phone: 'abc' }, 'Please type a valid phone number'], [{ address_line: 'x'.repeat(201) }, 'too long']
  ];
  for (const [over, part] of cases) {
    reset();
    const r = await post(form(over));
    assert.ok(String(data(r).addressError).includes(part), JSON.stringify(over) + ' -> ' + data(r).addressError);
    assert.equal(saved(), JSON.stringify(['12 Rose Street', 'Chennai', 'Tamil Nadu', '600001', '9876500002']));
    assert.equal(mail.length, 0);
    assert.ok(data(r).addressTyped, 'what was typed comes back');
    assert.equal(data(r).addressTyped.city, over.city !== undefined ? over.city : 'Chennai');
  }
  reset();
  const ok = await post(form());
  assert.equal(data(ok).addressTyped, null, 'nothing is sent back after a good save');
});

test('what comes back after a mistake is only text, and a short piece of it', async () => {
  reset();
  const r = await post(form({ address_line: { $gt: '' }, city: ['x'], pincode: 'p'.repeat(500), state: 's'.repeat(500), new_phone: 7 }));
  const t = data(r).addressTyped;
  assert.ok(t);
  assert.equal(t.address_line, ''); assert.equal(t.city, ''); assert.equal(t.new_phone, '');
  assert.equal(t.pincode.length, 30); assert.equal(t.state.length, 120);
});

test('the country is never changed, even if the form tries', async () => {
  reset();
  await post(form({ country: 'United States', Country: 'Japan', status: 'Shipped', email: 'evil@example.com', estimated_price: 1, name: 'Evil' }));
  assert.equal(order().country, 'India'); assert.equal(order().status, 'Confirmed'); assert.equal(order().email, 'meera@example.com');
  assert.equal(order().name, 'Meera Rao'); assert.equal(order().estimated_price, undefined);
  assert.equal(order().pincode, '600020', 'the real change still went through');
});

test('tags are dropped from what is saved', async () => {
  reset();
  await post(form({ address_line: '<img src=x onerror=alert(1)>45 Lake View', city: 'Chen<script>nai' }));
  assert.ok(!/[<>]/.test(JSON.stringify(SAVED.map((k) => order()[k]))), saved());
});

test('the Track Order page gets the five boxes only after the code, and only the way to get the code before it', async () => {
  reset();
  const look = (session) => call('POST /track-order', { body: { order_code: CODE, phone: '9876500002' }, session });
  const before = await look({});
  assert.deepEqual(data(before).addressFix, { state: 'verify', left: 3 });
  assert.ok(!JSON.stringify(data(before).addressFix).includes('Rose Street'));
  const after = await look(verified());
  assert.equal(data(after).addressFix.state, 'form');
  assert.equal(data(after).addressFix.values.address_line, '12 Rose Street');
  assert.equal(data(after).addressFix.left, 3);
  reset({ address_changes: [{}, {}] });
  assert.equal(data(await look(verified())).addressFix.left, 1);
  reset({ email: '' });
  assert.equal(data(await look({})).addressFix.state, 'note', 'no e-mail: a sentence, never the boxes');
  assert.equal(data(await look(verified())).addressFix.message, ac.MESSAGES['no-email']);
  reset({ status: 'Shipped', flow_status: 'Shipped' });
  assert.equal(data(await look(verified())).addressFix.state, 'note');
  reset({ status: 'Delivered', flow_status: 'Delivered' });
  assert.equal(data(await look(verified())).addressFix.state, 'none');
  reset({ status: 'Cancelled' });
  assert.equal(data(await look(verified())).addressFix.state, 'none');
});

test('the route is rate limited, and a customer or a visitor can only change their own order (the code and phone find it)', () => {
  assert.ok(H.routes['POST /track-order/address'].includes(limiters.trackLimiter), 'has the lookup limiter');
  const src = read('routes/orders.js');
  const block = src.slice(src.indexOf("app.post('/track-order/address'"), src.indexOf("app.post('/coupon/validate'"));
  assert.ok(/findOrderByCodeAndPhone\(order_code, req\.body\.phone\)/.test(block), 'found by Order ID and phone');
  assert.ok(block.indexOf('availability(order)') < block.indexOf('otpGate(req, order)'), 'a sent or e-mail-less order is refused before the phone-only shortcut can apply');
  assert.ok(/\$nin: addressChange\.CLOSED_STATUS/.test(block) && /\$nin: addressChange\.CLOSED_FLOW/.test(block) && /matchedCount !== 1/.test(block), 'the save re-checks the status');
  assert.ok(!/req\.body\.country/.test(block) && !/country:/.test(block.replace(/addressTyped[^\n]*/g, '')), 'the country is not read or saved');
});

// ---------------------------------------------------------------- what the page shows
const page = read('views/track-order.ejs');
const box = read('views/partials/address-fix.ejs');

test('the Track Order page includes the box once, inside the order details', () => {
  assert.equal((page.match(/include\('partials\/address-fix'\)/g) || []).length, 1);
  assert.ok(page.indexOf("include('partials/address-fix')") > page.indexOf('track-details') && page.indexOf("include('partials/address-fix')") < page.indexOf('order.flow_status) { %>'));
  assert.deepEqual(ejsProblems(box), [], 'the box is well formed');
  assert.deepEqual(ejsProblems(page), [], 'the page is well formed');
});

// ---- the box, really rendered (tests/mini-ejs.js reads the view the way EJS does)
const BOX = path.join(__dirname, '..', 'views', 'partials', 'address-fix.ejs');
const showBox = (locals) => render(BOX, Object.assign({ order: BASE, maskedEmail: 'me****@example.com' }, locals));
const FORM_STATE = (over) => Object.assign({ state: 'form', left: 3, india: true, country: 'India', values: { address_line: '12 Rose Street', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', phone: '9876500002' } }, over || {});
const formOf = (html) => { const m = /<form action="\/track-order\/address"[\s\S]*?<\/form>/.exec(html); return m ? m[0] : ''; };

test('rendered: no box at all when there is nothing to say (delivered, cancelled, or the page has no box data)', () => {
  assert.equal(showBox({ addressFix: { state: 'none' } }).trim(), '');
  assert.equal(showBox({}).trim(), '');
  assert.equal(showBox({ addressFix: null }).trim(), '');
});

test('rendered: a short sentence, and nothing to type, when the parcel is sent', () => {
  const html = showBox({ addressFix: { state: 'note', message: ac.MESSAGES.shipped } });
  assert.ok(html.includes('class="addr-note"') && html.includes('Your parcel has already been sent'), html);
  assert.ok(!/<form|<details|<input/.test(html));
  const hostile = showBox({ addressFix: { state: 'note', message: '<img src=x onerror=1>' } });
  assert.ok(hostile.includes('&lt;img') && !hostile.includes('<img'), 'the sentence is escaped');
});

test('rendered: before the code only the way to get the code is shown, with nothing private', () => {
  const html = showBox({ addressFix: { state: 'verify', left: 3 } });
  assert.ok(html.includes('action="/track-order/otp/send"') && html.includes('action="/track-order/otp/verify"'));
  assert.ok(html.includes('me****@example.com'));
  assert.ok(!html.includes('/track-order/address'), 'no address form yet');
  for (const secret of ['Rose Street', '600001', 'Chennai', 'Tamil Nadu']) assert.ok(!html.includes(secret), 'not on the page: ' + secret);
  assert.ok(!/name="address_line"|name="new_phone"/.test(html));
  assert.ok(/name="otp"[^>]*required/.test(html) && /pattern="\[0-9\]\{6\}"/.test(html));
  assert.ok(!/<details class="addr-fix" id="address-fix" open>/.test(html), 'closed until there is something to read');
});

test('rendered: after the code the five boxes are filled with what is saved, and the form carries the lookup fields', () => {
  const html = showBox({ addressFix: FORM_STATE() });
  const f = formOf(html);
  assert.ok(f, 'the address form is there');
  assert.ok(f.includes('name="order_code" value="' + CODE + '"') && f.includes('name="phone" value="9876500002"'), 'the form itself carries the order and the current phone');
  assert.ok(/<textarea[^>]*name="address_line"[^>]*>12 Rose Street<\/textarea>/.test(f));
  assert.ok(/name="city"[^>]*value="Chennai"/.test(f) && /name="state"[^>]*value="Tamil Nadu"/.test(f) && /name="pincode"[^>]*value="600001"/.test(f) && /name="new_phone"[^>]*value="9876500002"/.test(f));
  for (const name of ['address_line', 'city', 'state', 'pincode', 'new_phone']) assert.ok(new RegExp('<(input|textarea)[^>]*name="' + name + '"[^>]*required').test(f), name + ' is required');
  assert.ok(f.includes('Country: <strong>India</strong>') && !/name="country"/.test(f));
  assert.ok(f.includes('3 more times') && /Save new details/.test(f));
  assert.ok(!html.includes('/track-order/otp/send'), 'no code boxes once verified');
});

test('rendered: "1 more time", the country the order has, and PIN or postal code by country', () => {
  assert.ok(showBox({ addressFix: FORM_STATE({ left: 1 }) }).includes('1 more time before'));
  assert.ok(showBox({ addressFix: FORM_STATE({ left: 2 }) }).includes('2 more times before'));
  const india = showBox({ addressFix: FORM_STATE() });
  assert.ok(india.includes('>PIN code</label>') && india.includes('pattern="[0-9]{6}"') && india.includes('inputmode="numeric"'));
  const abroad = showBox({ addressFix: FORM_STATE({ india: false, country: 'United States' }) });
  assert.ok(abroad.includes('>Postal code</label>') && !abroad.includes('>PIN code</label>') && abroad.includes('pattern="[A-Za-z0-9 -]{3,12}"') && abroad.includes('inputmode="text"'));
  assert.ok(abroad.includes('Country: <strong>United States</strong>'));
});

test('rendered: what is typed is escaped, and what was typed after a mistake wins over what is saved', () => {
  const html = showBox({ addressFix: FORM_STATE({ values: { address_line: '9 "Q" <b>Lane</b>', city: "O'Neil", state: 'T&N', pincode: '600001', phone: '9876500002' } }) });
  assert.ok(html.includes('9 &#34;Q&#34; &lt;b&gt;Lane&lt;/b&gt;') || html.includes('9 &quot;Q&quot; &lt;b&gt;Lane&lt;/b&gt;'), html.slice(html.indexOf('<textarea'), html.indexOf('</textarea>')));
  assert.ok(!html.includes('<b>Lane') && html.includes('O&#39;Neil') && html.includes('T&amp;N'));
  const typed = showBox({ addressFix: FORM_STATE(), addressError: 'Please type the city.', addressTyped: { address_line: '77 Typed Road', city: '', state: 'Kerala', pincode: '68', new_phone: '123' } });
  const f = formOf(typed);
  assert.ok(f.includes('>77 Typed Road</textarea>') && /name="city"[^>]*value=""/.test(f) && f.includes('value="Kerala"') && f.includes('name="pincode" maxlength="12"') && /name="pincode"[^>]*value="68"/.test(f) && /name="new_phone"[^>]*value="123"/.test(f));
  assert.ok(!f.includes('12 Rose Street') && !f.includes('Chennai'));
});

test('rendered: a message opens the box and is shown; without one the box is closed', () => {
  const closed = showBox({ addressFix: FORM_STATE() });
  assert.ok(/<details class="addr-fix" id="address-fix">/.test(closed), 'closed by default');
  const err = showBox({ addressFix: FORM_STATE(), addressError: 'Please type the city.' });
  assert.ok(/<details class="addr-fix" id="address-fix" open>/.test(err) && err.includes('class="alert alert-error"') && err.includes('Please type the city.'));
  const ok = showBox({ addressFix: FORM_STATE(), addressOk: 'Saved. We have e-mailed you a copy.' });
  assert.ok(/<details class="addr-fix" id="address-fix" open>/.test(ok) && ok.includes('class="alert alert-success"') && ok.includes('Saved. We have e-mailed you a copy.'));
  const hostile = showBox({ addressFix: FORM_STATE(), addressError: '<script>x()</script>' });
  assert.ok(!hostile.includes('<script>x()') && hostile.includes('&lt;script&gt;'));
});

test('rendered: the code message shows here, unless the artwork box already shows it', () => {
  const msg = { ok: 'We emailed a 6-digit code to me****@example.com.' };
  const here = showBox({ addressFix: { state: 'verify', left: 3 }, otpMessage: msg });
  assert.ok(here.includes('We emailed a 6-digit code') && here.includes('alert-success') && /<details class="addr-fix" id="address-fix" open>/.test(here));
  const wrong = showBox({ addressFix: { state: 'verify', left: 3 }, otpMessage: { error: 'That code is not correct.' } });
  assert.ok(wrong.includes('alert-error') && wrong.includes('That code is not correct.'));
  const artwork = Object.assign({}, BASE, { final_artwork_image: 'https://res.cloudinary.com/x/final.jpg', customer_confirmed: false });
  const there = showBox({ order: artwork, addressFix: { state: 'verify', left: 3 }, otpMessage: msg });
  assert.ok(!there.includes('We emailed a 6-digit code'), 'shown once, in the artwork box');
  const confirmed = showBox({ order: Object.assign({}, artwork, { customer_confirmed: true }), addressFix: { state: 'verify', left: 3 }, otpMessage: msg });
  assert.ok(confirmed.includes('We emailed a 6-digit code'), 'once the artwork is approved that box is gone, so it is shown here');
});

test('the box: the form has all five boxes, the country is only mentioned, and it carries the lookup fields', () => {
  for (const name of ['address_line', 'city', 'state', 'pincode', 'new_phone']) assert.ok(new RegExp('name="' + name + '"').test(box), name);
  assert.ok(/action="\/track-order\/address" method="POST"/.test(box));
  assert.ok(/name="order_code" value="<%= order\.order_code %>"/.test(box) && /name="phone" value="<%= order\.phone %>"/.test(box));
  assert.ok(!/name="country"/.test(box), 'no box to type a country');
  assert.ok(/message us on WhatsApp/.test(box));
  assert.ok(/Wrong address or phone number\? Fix it here/.test(box));
  for (const name of ['address_line', 'city', 'state', 'pincode', 'new_phone']) assert.ok(new RegExp('name="' + name + '"[^>]*required|required[^>]*name="' + name + '"').test(box), name + ' is required');
});

test('the box: the street address and phone are inside the form state only, never in the "verify" part', () => {
  const verifyPart = box.slice(box.indexOf("_af.state === 'verify'"), box.indexOf('<% } else { %>', box.indexOf("_af.state === 'verify'")));
  assert.ok(/track-order\/otp\/send/.test(verifyPart) && /track-order\/otp\/verify/.test(verifyPart));
  assert.ok(!/address_line|_v\.|_pick/.test(verifyPart), 'nothing private in the code part');
  assert.ok(/maskedEmail/.test(verifyPart));
});

test('the box: no inline handlers, no unescaped output of anything typed', () => {
  assert.ok(!/\son[a-z]+\s*=/.test(box), 'no inline event handlers (the security policy blocks them)');
  assert.ok(!/<%-/.test(box), 'everything is escaped');
  assert.ok(!/<script/i.test(box));
});

test('the box uses the site colours so it works in light and dark', () => {
  const css = box.slice(box.indexOf('<style>'), box.indexOf('</style>'));
  assert.ok(/var\(--border/.test(css) && /var\(--text-secondary/.test(css) && /var\(--bg-secondary/.test(css));
  assert.ok(!/#fff\b|#000\b|white|black/i.test(css), 'no fixed white or black');
  assert.ok(/@media \(min-width: 560px\)/.test(css), 'two columns only when there is room');
});

// The Order Details card of the Track Order page clips its own paragraphs to two lines (the site rule ".card-body > p"). On a phone
// that cut "Your parcel has already been sent ... please message us on WhatsApp" in the middle of a word, so the note must opt out.
test('the one-sentence note is not cut to two lines by the card around it', () => {
  const css = box.slice(box.indexOf('<style>'), box.indexOf('</style>'));
  const rule = (css.match(/\.addr-note[^{]*\{[^}]*\}/) || [''])[0];
  assert.ok(/\.card-body > p\.addr-note/.test(rule), 'as strong as the site rule, so it wins');
  assert.ok(/-webkit-line-clamp:\s*unset/.test(rule) && /overflow:\s*visible/.test(rule) && /display:\s*block/.test(rule));
});

// ---------------------------------------------------------------- the shop's side
test('the Orders page tags an order whose customer changed the address, until the parcel is sent', () => {
  const v = read('views/admin/orders.ejs');
  assert.ok(/<span class="badge badge-new"[^>]*>📍 Address changed by customer<\/span>/.test(v), 'a "new" tag, not the green "done" one');
  assert.ok(/o\.address_changed_at && \['Shipped', 'Delivered', 'Cancelled'\]\.indexOf\(o\.status\) === -1/.test(v));
  assert.ok(/Address changed by customer/.test(v) && /Before: /.test(v));
  assert.deepEqual(ejsProblems(v), []);
});

test('the Orders page shows the tag and the old address for a changed order, and no tag for others', async () => {
  reset();
  await post(form());
  const list = await call('GET /admin/orders', { session: ADMIN });
  const changed = list.rendered.data.orders.find((o) => o.order_code === CODE);
  assert.ok(changed.address_changed_at);
  assert.equal(changed.address_changes[0].before.address_line, '12 Rose Street');
  reset(); mongo.seed('orders', []);
});

test('the help for the Orders page explains the tag', () => {
  assert.ok(/Address changed by customer/.test(read('views/admin/partials/page-help.ejs')));
});
