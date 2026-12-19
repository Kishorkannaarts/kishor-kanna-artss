// Gift vouchers: the rules and the money steps (services/vouchers.js).
//   * a buyer asks for an amount, pays by UPI and types the payment reference; only the owner can make the voucher real
//   * a voucher has no code until it is paid; a code is random, works once, and turns into wallet credit for whoever types it
//   * paying twice, using a code twice, two people pressing at the same moment, or a wallet that cannot be credited never loses or duplicates money
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot } = require('./route-harness');

const H = boot(['routes/vouchers', 'routes/admin/vouchers']);
const { mongo } = H;
const V = require('../services/vouchers');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const CUSTOMER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const GOOD = { amount: '1000', buyer_name: 'Meera Rao', buyer_email: 'Meera@Example.com', buyer_phone: '98765 43210' };
const values = (over) => V.validateRequest(Object.assign({}, GOOD, over || {})).values;
const col = () => mongo.all('gift_vouchers');
const wallet = (id) => (mongo.all('customers').find((c) => c._id === (id || CUSTOMER)) || {}).wallet_balance;

function reset() {
  mongo.reset();
  mongo.unique('gift_vouchers', 'token', 'code_key', 'utr_lock');
  mongo.seed('customers', [{ _id: CUSTOMER, name: 'Asha', email: 'asha@example.com', wallet_balance: 100 }, { _id: OTHER, name: 'Ravi', email: 'ravi@example.com', wallet_balance: 0 }]);
  H.mail.length = 0;
}
// A voucher in a given state, made through the real steps.
async function made(over, opts) {
  const r = await V.create(values(over), { now: NOW });
  return r.voucher;
}
async function paid(over) {
  const v = await made(over);
  const s = await V.submitPayment(v.token, 'UTR12345678', { now: NOW });
  assert.ok(s.ok);
  const p = await V.markPaid(String(col().find((x) => x.token === v.token)._id), 'owner', 'checked', { now: NOW });
  assert.ok(p.ok);
  return p.voucher;
}
const idOf = (v) => String(v._id);

// ---------------------------------------------------------------- amounts
test('parseAmount: whole rupees from 500 to 20000, however they are typed', () => {
  assert.equal(V.parseAmount('500'), 500); assert.equal(V.parseAmount('20000'), 20000); assert.equal(V.parseAmount('2000'), 2000);
  assert.equal(V.parseAmount('2,000'), 2000); assert.equal(V.parseAmount(' 2 000 '), 2000); assert.equal(V.parseAmount(1500), 1500);
  for (const bad of ['499', '20001', '0', '-1000', '1000.5', '1e3', '12abc', 'abc', '', ' ', '١٠٠٠', '1000000', '0500x', null, undefined, {}, [], true, 1000.5, NaN, Infinity, -500, ['1000']]) assert.equal(V.parseAmount(bad), 0, JSON.stringify(bad));
  assert.equal(V.MIN_AMOUNT, 500); assert.equal(V.MAX_AMOUNT, 20000); assert.deepEqual(V.PRESETS, [500, 1000, 2000, 5000]);
});

test('amountFrom: a pill, or "other" with its own box', () => {
  assert.equal(V.amountFrom({ amount: '2000' }), 2000);
  assert.equal(V.amountFrom({ amount: 'other', custom_amount: '3,500' }), 3500);
  assert.equal(V.amountFrom({ amount: 'other', custom_amount: '100' }), 0);
  assert.equal(V.amountFrom({ amount: 'other' }), 0);
  assert.equal(V.amountFrom({ amount: '2000', custom_amount: '9999' }), 2000, 'the box is used only when "other" is chosen');
  assert.equal(V.amountFrom({ amount: ['1000', '2000'] }), 0);
  assert.equal(V.amountFrom({}), 0); assert.equal(V.amountFrom(null), 0); assert.equal(V.amountFrom(undefined), 0);
});

// ---------------------------------------------------------------- the buyer's form
test('validateRequest: a good form becomes clean values', () => {
  const r = V.validateRequest({ amount: 'other', custom_amount: '1500', buyer_name: '  Meera   Rao ', buyer_email: ' Meera@Example.COM ', buyer_phone: '+91 98765-43210', recipient_name: 'Ravi', recipient_email: 'ravi@example.com', send_to_recipient: '1', message: 'Happy birthday!\nFrom Meera' });
  assert.deepEqual(r, { ok: true, values: { amount: 1500, buyer_name: 'Meera Rao', buyer_email: 'meera@example.com', buyer_phone: '+919876543210', recipient_name: 'Ravi', recipient_email: 'ravi@example.com', message: 'Happy birthday!\nFrom Meera', send_to_recipient: true } });
  const small = V.validateRequest(GOOD);
  assert.deepEqual(small.values, { amount: 1000, buyer_name: 'Meera Rao', buyer_email: 'meera@example.com', buyer_phone: '9876543210', recipient_name: '', recipient_email: '', message: '', send_to_recipient: false });
});

test('validateRequest: each mistake gets one plain message, and what was typed is given back', () => {
  const bad = (over, msg) => { const r = V.validateRequest(Object.assign({}, GOOD, over)); assert.equal(r.ok, false, JSON.stringify(over)); assert.equal(r.error, msg, JSON.stringify(over)); return r; };
  bad({ amount: '100' }, 'Please choose an amount between ₹500 and ₹20,000.');
  bad({ amount: 'other', custom_amount: 'lots' }, 'Please choose an amount between ₹500 and ₹20,000.');
  bad({ amount: undefined }, 'Please choose an amount between ₹500 and ₹20,000.');
  bad({ buyer_name: '' }, 'Please type your name.');
  bad({ buyer_name: 'A' }, 'Please type your name.');
  bad({ buyer_name: 5 }, 'Please type your name.');
  bad({ buyer_email: 'not-an-email' }, 'Please type a correct email address. We send the voucher there.');
  bad({ buyer_email: 'a@b' }, 'Please type a correct email address. We send the voucher there.');
  bad({ buyer_email: 'a b@c.com' }, 'Please type a correct email address. We send the voucher there.');
  bad({ buyer_email: '' }, 'Please type a correct email address. We send the voucher there.');
  bad({ buyer_phone: '12345' }, 'Please type a correct phone number.');
  bad({ buyer_phone: 'call me' }, 'Please type a correct phone number.');
  bad({ buyer_phone: '' }, 'Please type a correct phone number.');
  bad({ recipient_email: 'nope' }, 'The email address of the person you are gifting looks wrong. You can leave it empty.');
  const r = bad({ buyer_email: 'oops', buyer_name: 'Meera Rao', message: 'Hi', recipient_name: 'Ravi' }, 'Please type a correct email address. We send the voucher there.');
  assert.equal(r.typed.buyer_name, 'Meera Rao'); assert.equal(r.typed.buyer_email, 'oops'); assert.equal(r.typed.message, 'Hi'); assert.equal(r.typed.recipient_name, 'Ravi'); assert.equal(r.typed.amount, '1000');
});

test('validateRequest: the optional parts', () => {
  assert.equal(V.validateRequest({ ...GOOD, send_to_recipient: '1' }).values.send_to_recipient, false, 'nobody to send to');
  assert.equal(V.validateRequest({ ...GOOD, recipient_email: 'r@x.com' }).values.send_to_recipient, false, 'not asked for');
  assert.equal(V.validateRequest({ ...GOOD, recipient_email: 'r@x.com', send_to_recipient: 'yes' }).values.send_to_recipient, false, 'only the exact tick counts');
  assert.equal(V.validateRequest({ ...GOOD, recipient_name: 'R' }).values.recipient_name, '', 'a one-letter name is dropped');
  assert.equal(V.validateRequest({ ...GOOD, recipient_name: 'x'.repeat(200) }).values.recipient_name.length, 80);
  assert.equal(V.validateRequest({ ...GOOD, message: 'm'.repeat(1000) }).values.message.length, V.MESSAGE_MAX);
  assert.equal(V.validateRequest({ ...GOOD, message: 'a <script>x</script> b' }).values.message, 'a script x /script b', 'no tags');
  assert.equal(V.validateRequest({ ...GOOD, message: 'one\n\n\ntwo   three\u0000' }).values.message, 'one\ntwo three');
  assert.equal(V.validateRequest({ ...GOOD, message: ['a'] }).values.message, '');
  for (const nothing of [null, undefined, 'x', 5, []]) assert.equal(V.validateRequest(nothing).ok, false, String(nothing));
});

test('fingerprint: the same request is the same, any change is different', () => {
  const base = values({ recipient_name: 'Ravi', recipient_email: 'r@x.com', message: 'Hi' });
  assert.equal(V.fingerprint(base), V.fingerprint(Object.assign({}, base)));
  assert.match(V.fingerprint(base), /^[a-f0-9]{64}$/);
  for (const change of [{ amount: 2000 }, { buyer_email: 'other@x.com' }, { recipient_name: 'Sam' }, { recipient_email: 's@x.com' }, { message: 'Bye' }]) assert.notEqual(V.fingerprint(base), V.fingerprint(Object.assign({}, base, change)), JSON.stringify(change));
});

// ---------------------------------------------------------------- codes
test('newCode: GV- and twelve letters and digits without look-alikes', () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const c = V.newCode();
    assert.match(c, /^GV-[A-HJKMN-Z2-9]{4}-[A-HJKMN-Z2-9]{4}-[A-HJKMN-Z2-9]{4}$/, c);
    assert.ok(!/[01OIL]/.test(c.slice(3)), 'no 0 O 1 I L');
    seen.add(c);
  }
  assert.equal(seen.size, 500, 'no repeats');
  assert.equal(V.ALPHABET.length, 31); assert.equal(new Set(V.ALPHABET).size, 31);
  assert.equal(V.newCode(() => 0), 'GV-AAAA-AAAA-AAAA');
  assert.equal(V.newCode((n) => n - 1), 'GV-9999-9999-9999');
  let i = 0; assert.equal(V.newCode(() => (i++ % 31)), 'GV-ABCD-EFGH-JKMN');
});

test('newRef: a short note for the payment, V- and five characters', () => {
  assert.match(V.newRef(), /^V-[A-HJKMN-Z2-9]{5}$/);
  assert.equal(V.newRef(() => 0), 'V-AAAAA');
});

test('codeKey: the same code however it is typed; anything that cannot be a code is ""', () => {
  const key = V.codeKey('GV-ABCD-EFGH-JKMN');
  assert.equal(key, 'GVABCDEFGHJKMN');
  for (const typed of ['gv-abcd-efgh-jkmn', 'GVABCDEFGHJKMN', ' GV ABCD EFGH JKMN ', 'abcd-efgh-jkmn', 'ABCDEFGHJKMN', 'gv_abcd.efgh/jkmn']) assert.equal(V.codeKey(typed), key, typed);
  for (const bad of ['', 'GV-ABCD-EFGH', 'GV-ABCD-EFGH-JKMNP', 'GV-ABCD-EFGH-JKM0', 'GV-ABCD-EFGH-JKMO', 'GV-ABCD-EFGH-JKM1', 'GV-ABCD-EFGH-JKMI', 'GV-ABCD-EFGH-JKML', 'XX-ABCD-EFGH-JKMN', 'HELLO', null, undefined, 5, {}, [], 'GV-ABCD-EFGH-JKMN'.repeat(5), '$ne', '{"$ne":""}']) assert.equal(V.codeKey(bad), '', JSON.stringify(bad));
  assert.equal(V.formatKey(key), 'GV-ABCD-EFGH-JKMN'); assert.equal(V.formatKey(''), ''); assert.equal(V.formatKey('GV'), '');
  assert.equal(V.codeKey(V.newCode()).length, 14);
});

test('isToken, expiryFrom and day', () => {
  assert.ok(V.isToken('0123456789abcdef01234567')); for (const bad of ['', 'ABCDEF0123456789ABCDEF01', '0123456789abcdef0123456', '0123456789abcdef012345678', 'g123456789abcdef01234567', null, 5, {}, ['0123456789abcdef01234567']]) assert.equal(V.isToken(bad), false);
  assert.equal(V.expiryFrom(NOW), '2027-12-18T10:00:00.000Z'); assert.equal(V.VALID_DAYS, 365);
  assert.equal(V.day('2027-12-18T10:00:00.000Z'), '18 Dec 2027'); assert.equal(V.day('2027-12-18T20:00:00.000Z'), '19 Dec 2027', 'an Indian day'); assert.equal(V.day('nonsense'), ''); assert.equal(V.day(undefined), '');
  assert.equal(V.inr(2000), '₹2,000'); assert.equal(V.inr(20000), '₹20,000'); assert.equal(V.inr('x'), '₹0');
});

test('texts: every reason the pages can give has plain words', () => {
  for (const k of ['NOT_FOUND', 'NOT_READY', 'USED', 'VOID', 'EXPIRED', 'NO_CUSTOMER', 'FAILED']) assert.ok(V.REDEEM_TEXT[k] && V.REDEEM_TEXT[k].length > 10, k);
  for (const k of ['INVALID_UTR', 'DUPLICATE_UTR', 'NOT_FOUND', 'NOT_WAITING']) assert.ok(V.PAY_TEXT[k] && V.PAY_TEXT[k].length > 10, k);
  assert.ok(Object.isFrozen(V.REDEEM_TEXT) && Object.isFrozen(V.PAY_TEXT) && Object.isFrozen(V.STATUS));
});

// ---------------------------------------------------------------- e-mails
test('e-mails: the buyer, the person it is for, and the owner', () => {
  const v = { amount: 2000, buyer_name: 'Meera <b>Rao</b>', recipient_name: 'Ravi', message: 'Happy "birthday" <3', code: 'GV-ABCD-EFGH-JKMN', expires_at: '2027-12-18T10:00:00.000Z', utr: 'UTR12345678', buyer_email: 'm@x.com', buyer_phone: '9876543210' };
  const ctx = { siteName: 'Kishor Kanna Arts', redeemUrl: 'https://shop.test/gift-vouchers/redeem' };
  const b = V.buyerEmail(v, ctx);
  assert.equal(b.subject, 'Your gift voucher is ready - Kishor Kanna Arts');
  for (const bit of ['Hi Meera &lt;b&gt;Rao&lt;/b&gt;,', 'It is for <b>Ravi</b>', '₹2,000', 'GV-ABCD-EFGH-JKMN', '18 Dec 2027', 'Happy &quot;birthday&quot; &lt;3', 'tick "Use my wallet balance"', 'Use my voucher', 'please keep it private']) assert.ok(b.html.includes(bit), bit);
  assert.ok(!b.html.includes('<b>Rao</b>') && !b.html.includes('<3'), 'everything typed by a customer is written safely');
  const r = V.recipientEmail(v, ctx);
  assert.equal(r.subject, 'Meera <b>Rao</b> sent you a gift voucher - Kishor Kanna Arts');
  for (const bit of ['Hi Ravi,', 'sent you a gift voucher for Kishor Kanna Arts', 'GV-ABCD-EFGH-JKMN', '₹2,000', 'Happy &quot;birthday&quot;']) assert.ok(r.html.includes(bit), bit);
  assert.ok(V.recipientEmail(Object.assign({}, v, { recipient_name: '' }), ctx).html.includes('Hi there,'));
  const o = V.ownerEmail(v, 'Kishor Kanna Arts');
  assert.equal(o.subject, 'Gift voucher payment to check - ₹2,000');
  for (const bit of ['UTR12345678', '₹2,000', '9876543210', 'm@x.com', 'Payment received - send voucher']) assert.ok(o.html.includes(bit), bit);
  assert.ok(!/GV-ABCD/.test(o.html), 'the owner e-mail never carries a code');
});

test('e-mails: a button, never a printed address; without a site address there is no button at all', () => {
  const v = { amount: 500, buyer_name: 'M', code: 'GV-ABCD-EFGH-JKMN', expires_at: '2027-12-18T10:00:00.000Z' };
  const withUrl = V.buyerEmail(v, { siteName: 'S', redeemUrl: 'https://shop.test/gift-vouchers/redeem' }).html;
  assert.ok(withUrl.includes('<a href="https://shop.test/gift-vouchers/redeem" style='));
  assert.equal((withUrl.match(/https?:\/\//g) || []).length, 1, 'the address appears once, inside the button');
  assert.ok(!/>\s*https?:/.test(withUrl), 'never as visible text');
  for (const bad of ['', undefined, null, 'javascript:alert(1)', 'ftp://x', '/gift-vouchers/redeem', 'https://a b']) assert.ok(!V.buyerEmail(v, { siteName: 'S', redeemUrl: bad }).html.includes('<a href'), String(bad));
  assert.ok(V.buyerEmail(v, undefined).subject.endsWith('our shop'));
});

test('nextStep: one plain line for every state', () => {
  assert.match(V.nextStep({ status: 'payment_submitted' }, NOW), /Check your bank/);
  assert.match(V.nextStep({ status: 'awaiting_payment' }, NOW), /Waiting for the buyer/);
  assert.match(V.nextStep({ status: 'active', expires_at: '2027-01-01T00:00:00.000Z' }, NOW), /Ready/);
  assert.match(V.nextStep({ status: 'active', expires_at: '2026-01-01T00:00:00.000Z' }, NOW), /Expired/);
  assert.match(V.nextStep({ status: 'redeemed', credited_at: 'x' }, NOW), /in the customer's wallet/);
  assert.match(V.nextStep({ status: 'redeemed' }, NOW), /not confirmed/);
  assert.equal(V.nextStep({ status: 'void' }, NOW), 'Cancelled.'); assert.equal(V.nextStep({ status: 'weird' }, NOW), ''); assert.equal(V.nextStep(null, NOW), '');
});

// ---------------------------------------------------------------- asking for a voucher
test('create: a request is saved waiting for payment, with a private link and no code', async () => {
  reset();
  const r = await V.create(values({ recipient_name: 'Ravi', message: 'Hi' }), { now: NOW });
  assert.equal(r.repeated, false);
  const d = col()[0];
  assert.equal(d.status, 'awaiting_payment'); assert.equal(d.amount, 1000);
  assert.match(d.token, /^[a-f0-9]{24}$/); assert.match(d.ref, /^V-[A-HJKMN-Z2-9]{5}$/); assert.equal(d.created_at, '2026-12-18T10:00:00.000Z');
  for (const never of ['code', 'code_key', 'utr', 'utr_lock', 'expires_at']) assert.equal(never in d, false, never + ' does not exist before payment');
  assert.deepEqual(d.history, [{ at: '2026-12-18T10:00:00.000Z', action: 'requested', by: 'customer', note: '' }]);
  assert.equal(d.buyer_email, 'meera@example.com'); assert.equal(d.recipient_name, 'Ravi');
});

test('create: the same form sent twice within ten minutes is one request; later, or different, is a new one', async () => {
  reset();
  const a = await V.create(values(), { now: NOW });
  const b = await V.create(values(), { now: NOW + 9 * 60000 });
  assert.equal(b.repeated, true); assert.equal(b.voucher.token, a.voucher.token); assert.equal(col().length, 1);
  await V.create(values(), { now: NOW + 11 * 60000 }); assert.equal(col().length, 2, 'after ten minutes it is a new request');
  await V.create(values({ amount: '2000' }), { now: NOW + 11 * 60000 }); assert.equal(col().length, 3, 'another amount is another request');
  await V.create(values({ message: 'x' }), { now: NOW + 11 * 60000 }); assert.equal(col().length, 4);
});

test('create: a request that was already paid for is never handed back again', async () => {
  reset();
  const v = await paid();
  assert.equal(col()[0].status, 'active');
  const again = await V.create(values(), { now: NOW + 60000 });
  assert.equal(again.repeated, false); assert.equal(col().length, 2); assert.notEqual(again.voucher.token, v.token);
});

test('byToken: only the exact private link finds a voucher', async () => {
  reset();
  const v = await made();
  assert.equal((await V.byToken(v.token)).amount, 1000);
  for (const bad of ['', 'zzz', v.token.toUpperCase(), v.token.slice(1), null, undefined, 5, { $ne: '' }, [v.token]]) assert.equal(await V.byToken(bad), null, JSON.stringify(bad));
});

// ---------------------------------------------------------------- the payment reference
test('submitPayment: the reference is saved and the voucher waits for the owner', async () => {
  reset();
  const v = await made();
  const r = await V.submitPayment(v.token, ' utr-1234 5678ab ', { now: NOW });
  assert.equal(r.ok, true); assert.equal(r.voucher.status, 'payment_submitted'); assert.equal(r.voucher.utr, 'UTR12345678AB'); assert.equal(r.voucher.utr_lock, 'UTR12345678AB');
  assert.equal(r.voucher.payment_submitted_at, '2026-12-18T10:00:00.000Z');
  assert.equal(r.voucher.history.at(-1).action, 'payment-submitted');
  assert.ok(!r.voucher.code && !r.voucher.code_key, 'still no code');
});

test('submitPayment: a reference that is too short, too long or odd is refused', async () => {
  reset();
  const v = await made();
  for (const bad of ['', '1234567', 'A'.repeat(23), 'abc$%^&*()xyz', null, undefined, 12345678, {}, ['UTR12345678']]) assert.deepEqual(await V.submitPayment(v.token, bad, { now: NOW }), { ok: false, reason: 'INVALID_UTR' }, JSON.stringify(bad));
  assert.equal(col()[0].status, 'awaiting_payment');
  assert.deepEqual(await V.submitPayment('0'.repeat(24), 'UTR12345678', { now: NOW }), { ok: false, reason: 'NOT_FOUND' });
  assert.deepEqual(await V.submitPayment('junk', 'UTR12345678', { now: NOW }), { ok: false, reason: 'NOT_FOUND' });
});

test('submitPayment: a voucher takes one reference only; the second try is told it is no longer waiting', async () => {
  reset();
  const v = await made();
  assert.ok((await V.submitPayment(v.token, 'FIRSTUTR1234', { now: NOW })).ok);
  const second = await V.submitPayment(v.token, 'SECONDUTR123', { now: NOW });
  assert.equal(second.ok, false); assert.equal(second.reason, 'NOT_WAITING'); assert.equal(second.voucher.utr, 'FIRSTUTR1234');
  assert.equal(col()[0].utr, 'FIRSTUTR1234');
});

test('submitPayment: the same payment cannot pay for two vouchers, or for a voucher and an order', async () => {
  reset();
  const a = await made(); const b = await made({ amount: '2000' });
  assert.ok((await V.submitPayment(a.token, 'SAMEUTR12345', { now: NOW })).ok);
  assert.deepEqual(await V.submitPayment(b.token, 'sameutr12345', { now: NOW }), { ok: false, reason: 'DUPLICATE_UTR' });
  assert.equal(col().find((x) => x.token === b.token).status, 'awaiting_payment');
  mongo.seed('manual_payments', [{ _id: 'mp_1', order_code: 'KKA-1', utr_lock: 'ORDERUTR1234', status: 'verified' }]);
  assert.deepEqual(await V.submitPayment(b.token, 'ORDERUTR1234', { now: NOW }), { ok: false, reason: 'DUPLICATE_UTR' });
  assert.ok((await V.submitPayment(b.token, 'FRESHUTR12345', { now: NOW })).ok);
});

test('submitPayment: two people pressing at once - one reference wins and the voucher is not changed twice', async () => {
  reset();
  const v = await made();
  const [x, y] = await Promise.all([V.submitPayment(v.token, 'RACEUTR11111', { now: NOW }), V.submitPayment(v.token, 'RACEUTR22222', { now: NOW })]);
  assert.equal([x, y].filter((r) => r.ok).length, 1);
  assert.equal([x, y].filter((r) => !r.ok && r.reason === 'NOT_WAITING').length, 1);
  assert.equal(col()[0].history.filter((h) => h.action === 'payment-submitted').length, 1);
});

test('submitPayment: the same reference at the same moment on two vouchers is saved once (the database refuses the second)', async () => {
  reset();
  const a = await made(); const b = await made({ amount: '2000' });
  const [x, y] = await Promise.all([V.submitPayment(a.token, 'TWINUTR12345', { now: NOW }), V.submitPayment(b.token, 'TWINUTR12345', { now: NOW })]);
  assert.equal([x, y].filter((r) => r.ok).length, 1);
  assert.equal([x, y].filter((r) => r.reason === 'DUPLICATE_UTR').length, 1);
  assert.equal(col().filter((d) => d.utr_lock === 'TWINUTR12345').length, 1);
});

// ---------------------------------------------------------------- the owner presses "payment received"
test('markPaid: the voucher gets its code, its last day and a note of who paid-checked it', async () => {
  reset();
  const v = await made(); await V.submitPayment(v.token, 'UTR12345678', { now: NOW });
  const id = idOf(col()[0]);
  const r = await V.markPaid(id, 'Kishor', '  checked in HDFC  ', { now: NOW });
  assert.equal(r.ok, true);
  const d = r.voucher;
  assert.equal(d.status, 'active'); assert.match(d.code, /^GV-[A-HJKMN-Z2-9]{4}-[A-HJKMN-Z2-9]{4}-[A-HJKMN-Z2-9]{4}$/); assert.equal(d.code_key, V.codeKey(d.code));
  assert.equal(d.activated_at, '2026-12-18T10:00:00.000Z'); assert.equal(d.expires_at, '2027-12-18T10:00:00.000Z'); assert.equal(d.paid_by, 'Kishor'); assert.equal(d.paid_note, 'checked in HDFC');
  assert.deepEqual(d.history.at(-1), { at: '2026-12-18T10:00:00.000Z', action: 'paid', by: 'Kishor', note: 'checked in HDFC' });
});

test('markPaid: also works for a voucher whose reference never came (paid by phone or cash), and names "admin" when no name is given', async () => {
  reset();
  await made(); const r = await V.markPaid(idOf(col()[0]), undefined, undefined, { now: NOW });
  assert.equal(r.ok, true); assert.equal(r.voucher.paid_by, 'admin'); assert.equal(r.voucher.paid_note, '');
});

test('markPaid: pressed twice, or on a voucher in any other state, changes nothing', async () => {
  reset();
  const v = await paid(); const id = idOf(col()[0]); const code = col()[0].code;
  for (const status of ['active', 'redeemed', 'void']) {
    mongo.seed('gift_vouchers', [Object.assign({}, col()[0], { status })]);
    const r = await V.markPaid(id, 'owner', 'again', { now: NOW + 1000 });
    assert.deepEqual([r.ok, r.reason], [false, 'ALREADY_DONE'], status);
    assert.equal(col()[0].code, code, 'the code never changes'); assert.equal(col()[0].history.filter((h) => h.action === 'paid').length, 1);
  }
  assert.deepEqual(await V.markPaid('bbbbbbbbbbbbbbbbbbbbbbb1', 'owner', '', { now: NOW }), { ok: false, reason: 'NOT_FOUND' });
});

test('markPaid: two owners pressing at once make exactly one code', async () => {
  reset();
  await made();
  const id = idOf(col()[0]);
  const [a, b] = await Promise.all([V.markPaid(id, 'one', '', { now: NOW }), V.markPaid(id, 'two', '', { now: NOW })]);
  assert.equal([a, b].filter((r) => r.ok).length, 1); assert.equal([a, b].filter((r) => r.reason === 'ALREADY_DONE').length, 1);
  assert.equal(col()[0].history.filter((h) => h.action === 'paid').length, 1);
  assert.ok(col()[0].code);
});

test('markPaid: a code that already exists is never given twice - another one is made', async () => {
  reset();
  const first = await paid({ buyer_email: 'one@example.com' });
  await made({ buyer_email: 'two@example.com' });
  const second = col().find((d) => d.buyer_email === 'two@example.com');
  const codes = [first.code, first.code, V.newCode(() => 3)];
  const r = await V.markPaid(idOf(second), 'owner', '', { now: NOW, makeCode: () => codes.shift() });
  assert.equal(r.ok, true); assert.notEqual(r.voucher.code, first.code); assert.equal(r.voucher.code, V.newCode(() => 3));
  assert.equal(new Set(col().map((d) => d.code_key).filter(Boolean)).size, 2);
});

test('markPaid: if a unique code cannot be found after several tries it stops and the voucher stays unpaid', async () => {
  reset();
  const first = await paid({ buyer_email: 'one@example.com' });
  await made({ buyer_email: 'two@example.com' });
  const second = col().find((d) => d.buyer_email === 'two@example.com');
  let tries = 0;
  const r = await V.markPaid(idOf(second), 'owner', '', { now: NOW, makeCode: () => { tries += 1; return first.code; } });
  assert.deepEqual([r.ok, r.reason], [false, 'CODE_FAILED']); assert.equal(tries, 6);
  assert.equal(col().find((d) => d.buyer_email === 'two@example.com').status, 'awaiting_payment');
});

test('markPaid: another kind of database error is not hidden', async () => {
  reset(); await made();
  mongo.failNext('gift_vouchers', 'updateOne');
  await assert.rejects(() => V.markPaid(idOf(col()[0]), 'owner', '', { now: NOW }), /pretend database failure/);
  assert.equal(col()[0].status, 'awaiting_payment');
});

// ---------------------------------------------------------------- "payment not found" and "cancel"
test('notReceived: the voucher goes back to waiting, the reference is free again, and the buyer sees why', async () => {
  reset();
  const v = await made(); await V.submitPayment(v.token, 'WRONGUTR1234', { now: NOW });
  const id = idOf(col()[0]);
  assert.deepEqual(await V.notReceived(id, 'owner', '', { now: NOW }), { ok: false, reason: 'REASON_REQUIRED' });
  assert.deepEqual(await V.notReceived(id, 'owner', '   ', { now: NOW }), { ok: false, reason: 'REASON_REQUIRED' });
  const r = await V.notReceived(id, 'owner', 'The amount was different', { now: NOW });
  assert.equal(r.ok, true); assert.equal(r.voucher.status, 'awaiting_payment'); assert.equal(r.voucher.last_reject_note, 'The amount was different');
  assert.equal('utr_lock' in col()[0], false, 'the reference can be used again');
  assert.equal(col()[0].history.at(-1).action, 'payment-not-received');
  assert.ok((await V.submitPayment(v.token, 'RIGHTUTR12345', { now: NOW })).ok, 'the buyer can send the right one');
  assert.deepEqual((await V.notReceived(id, 'owner', 'again', { now: NOW + 1 })).ok, true);
});

test('notReceived: only a voucher that is being checked can be sent back', async () => {
  reset();
  const v = await made(); const id = idOf(col()[0]);
  assert.deepEqual((await V.notReceived(id, 'owner', 'x', { now: NOW })).reason, 'ALREADY_DONE', 'still waiting for the buyer');
  await V.markPaid(id, 'owner', '', { now: NOW });
  assert.deepEqual((await V.notReceived(id, 'owner', 'x', { now: NOW })).reason, 'ALREADY_DONE', 'already paid');
  assert.equal(col()[0].status, 'active');
  assert.deepEqual(await V.notReceived('bbbbbbbbbbbbbbbbbbbbbbb1', 'owner', 'x', { now: NOW }), { ok: false, reason: 'NOT_FOUND' });
});

test('voidVoucher: needs a reason; works before it is used; never after', async () => {
  reset();
  for (const status of ['awaiting_payment', 'payment_submitted', 'active']) {
    mongo.reset(); mongo.unique('gift_vouchers', 'token', 'code_key', 'utr_lock');
    const v = await made(); const id = idOf(col()[0]);
    if (status !== 'awaiting_payment') await V.submitPayment(v.token, 'UTR12345678', { now: NOW });
    if (status === 'active') await V.markPaid(id, 'owner', '', { now: NOW });
    assert.deepEqual(await V.voidVoucher(id, 'owner', ' ', { now: NOW }), { ok: false, reason: 'REASON_REQUIRED' });
    const r = await V.voidVoucher(id, 'Kishor', 'Refunded by UPI', { now: NOW });
    assert.equal(r.ok, true, status); assert.equal(r.voucher.status, 'void'); assert.equal(r.voucher.void_reason, 'Refunded by UPI'); assert.equal(r.voucher.voided_by, 'Kishor'); assert.equal('utr_lock' in col()[0], false);
    assert.equal((await V.voidVoucher(id, 'owner', 'again', { now: NOW })).reason, 'ALREADY_DONE', 'only once');
  }
  mongo.seed('gift_vouchers', [{ _id: 'aaaaaaaaaaaaaaaaaaaaaaa9', status: 'redeemed', amount: 500, code_key: 'GVABCDEFGHJKMN' }]);
  assert.equal((await V.voidVoucher('aaaaaaaaaaaaaaaaaaaaaaa9', 'owner', 'oops', { now: NOW })).reason, 'ALREADY_DONE');
  assert.equal(col()[0].status, 'redeemed', 'a used voucher can never be cancelled');
  assert.equal((await V.voidVoucher('bbbbbbbbbbbbbbbbbbbbbbb1', 'owner', 'x', { now: NOW })).reason, 'NOT_FOUND');
});

// ---------------------------------------------------------------- using a code
test('redeem: the amount goes into the wallet once, with a record, and the voucher is used', async () => {
  reset();
  const v = await paid({ amount: '2000' });
  const r = await V.redeem(v.code.toLowerCase().replace(/-/g, ' '), CUSTOMER, { now: NOW + 5000 });
  assert.equal(r.ok, true); assert.equal(r.amount, 2000); assert.equal(r.balance, 2100);
  assert.equal(wallet(), 2100); assert.equal(wallet(OTHER), 0, 'nobody else is touched');
  const d = col()[0];
  assert.equal(d.status, 'redeemed'); assert.equal(d.redeemed_by, CUSTOMER); assert.equal(d.redeemed_at, '2026-12-18T10:00:05.000Z'); assert.equal(d.credited_at, '2026-12-18T10:00:05.000Z');
  assert.equal(d.history.at(-1).action, 'redeemed');
  const t = mongo.all('wallet_transactions'); assert.equal(t.length, 1);
  assert.deepEqual([t[0].customer_id, t[0].type, t[0].amount, t[0].reason, t[0].voucher_id], [CUSTOMER, 'credit', 2000, 'gift_voucher', String(d._id)]);
});

test('redeem: a code works once - the second try is refused and nothing more is added', async () => {
  reset();
  const v = await paid();
  assert.ok((await V.redeem(v.code, CUSTOMER, { now: NOW })).ok);
  for (const who of [CUSTOMER, OTHER]) { const r = await V.redeem(v.code, who, { now: NOW + 1000 }); assert.deepEqual([r.ok, r.reason], [false, 'USED']); }
  assert.equal(wallet(), 1100); assert.equal(wallet(OTHER), 0); assert.equal(mongo.all('wallet_transactions').length, 1);
});

test('redeem: two people typing the same code at the same moment - one gets it, the wallet is credited once', async () => {
  reset();
  const v = await paid({ amount: '5000' });
  const [a, b] = await Promise.all([V.redeem(v.code, CUSTOMER, { now: NOW }), V.redeem(v.code, OTHER, { now: NOW })]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal([a, b].filter((r) => r.reason === 'USED').length, 1);
  assert.equal(wallet() + wallet(OTHER), 100 + 5000, 'exactly one credit of 5000 in total');
  assert.equal(mongo.all('wallet_transactions').length, 1);
  const winner = col()[0].redeemed_by; assert.ok(winner === CUSTOMER || winner === OTHER);
});

test('redeem: the same person pressing the button many times at once is credited once', async () => {
  reset();
  const v = await paid({ amount: '1000' });
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => V.redeem(v.code, CUSTOMER, { now: NOW })));
  assert.equal(all.filter((r) => r.ok).length, 1); assert.equal(wallet(), 1100);
});

test('redeem: a wrong, made-up or odd code finds nothing and touches nothing', async () => {
  reset(); await paid();
  for (const bad of ['', 'GV-AAAA-AAAA-AAAA', 'GV-ABCD-EFGH', 'hello', null, undefined, 5, {}, ['x'], '{"$ne":null}', 'GV-ABCD-EFGH-JKM0']) { const r = await V.redeem(bad, CUSTOMER, { now: NOW }); assert.deepEqual([r.ok, r.reason], [false, 'NOT_FOUND'], JSON.stringify(bad)); }
  assert.equal(wallet(), 100); assert.equal(col()[0].status, 'active');
});

test('redeem: a voucher that is not paid yet has no code, so nothing can be used', async () => {
  reset(); const v = await made();
  assert.equal((await V.redeem('GV-AAAA-AAAA-AAAA', CUSTOMER, { now: NOW })).reason, 'NOT_FOUND');
  await V.submitPayment(v.token, 'UTR12345678', { now: NOW });
  assert.equal((await V.redeem('GV-AAAA-AAAA-AAAA', CUSTOMER, { now: NOW })).reason, 'NOT_FOUND');
  // even if a code existed on a voucher that is not active (a damaged record), it cannot be used
  mongo.seed('gift_vouchers', [Object.assign({}, col()[0], { code: 'GV-ABCD-EFGH-JKMN', code_key: 'GVABCDEFGHJKMN', status: 'payment_submitted', amount: 500 })]);
  const r = await V.redeem('GV-ABCD-EFGH-JKMN', CUSTOMER, { now: NOW });
  assert.deepEqual([r.ok, r.reason], [false, 'NOT_READY']); assert.equal(wallet(), 100);
});

test('redeem: a cancelled voucher and an expired voucher are refused', async () => {
  reset();
  const a = await paid(); await V.voidVoucher(idOf(col()[0]), 'owner', 'refund', { now: NOW });
  assert.deepEqual([(await V.redeem(a.code, CUSTOMER, { now: NOW })).reason], ['VOID']);
  reset();
  const b = await paid();
  const edge = Date.parse(b.expires_at);
  assert.deepEqual([(await V.redeem(b.code, CUSTOMER, { now: edge })).reason], ['EXPIRED'], 'the last moment is already too late');
  assert.deepEqual([(await V.redeem(b.code, CUSTOMER, { now: edge + 86400000 })).reason], ['EXPIRED']);
  assert.equal(wallet(), 100); assert.equal(col()[0].status, 'active');
  assert.equal((await V.redeem(b.code, CUSTOMER, { now: edge - 1 })).ok, true, 'one moment before it ends still works');
});

test('redeem: only a real signed-in customer id can use a code', async () => {
  reset(); const v = await paid();
  for (const bad of [undefined, null, '', 'abc', 'c1', 5, {}, ['aaaaaaaaaaaaaaaaaaaaaaa1'], '$ne']) { const r = await V.redeem(v.code, bad, { now: NOW }); assert.deepEqual([r.ok, r.reason], [false, 'NO_CUSTOMER'], JSON.stringify(bad)); }
  assert.equal(col()[0].status, 'active');
});

test('redeem: if the wallet cannot be credited the voucher is handed back, so nothing is lost', async () => {
  reset(); const v = await paid();
  const ghost = 'aaaaaaaaaaaaaaaaaaaaaaa9';   // a customer who does not exist
  const r = await V.redeem(v.code, ghost, { now: NOW });
  assert.deepEqual([r.ok, r.reason], [false, 'FAILED']);
  const d = col()[0]; assert.equal(d.status, 'active'); assert.equal('redeemed_by' in d, false); assert.equal('redeemed_at' in d, false); assert.equal(d.history.at(-1).action, 'redeem-undone');
  assert.equal(mongo.all('wallet_transactions').length, 0);
  assert.equal((await V.redeem(v.code, CUSTOMER, { now: NOW })).ok, true, 'a real customer can still use it');
});

test('redeem: a database failure while crediting hands the voucher back, and a retry works', async () => {
  reset(); const v = await paid();
  mongo.failNext('customers', 'updateOne');
  const r = await V.redeem(v.code, CUSTOMER, { now: NOW });
  assert.deepEqual([r.ok, r.reason], [false, 'FAILED']);
  assert.equal(col()[0].status, 'active'); assert.equal(wallet(), 100);
  const again = await V.redeem(v.code, CUSTOMER, { now: NOW });
  assert.equal(again.ok, true); assert.equal(wallet(), 1100);
});

test('redeem: a failure in the notes after the money was added never takes the money back', async () => {
  reset(); const v = await paid();
  mongo.failNext('wallet_transactions', 'insertOne');
  const r = await V.redeem(v.code, CUSTOMER, { now: NOW });
  assert.equal(r.ok, true); assert.equal(wallet(), 1100); assert.equal(col()[0].status, 'redeemed');
  reset(); const w = await paid();
  mongo.failNext('gift_vouchers', 'updateOne', 1);   // the claim itself (first update) must not be the one that fails here
  const claim = await V.redeem(w.code, CUSTOMER, { now: NOW }).catch((e) => e);
  assert.ok(claim instanceof Error || claim.ok === false, 'a failure at the claim stops everything before any money moves');
  assert.equal(wallet(), 100);
});

test('redeem: a failed "credited" note leaves the voucher used and the money in the wallet, flagged for the owner', async () => {
  reset(); const v = await paid();
  mongo.failNext('gift_vouchers', 'updateOne', 0);
  const real = mongo.db.getDB;
  let n = 0;
  const wrapped = async () => { const d = await real(); return { collection: (name) => { const c = d.collection(name); if (name !== 'gift_vouchers') return c; return Object.assign({}, c, { updateOne: async (...a) => { n += 1; if (n === 2) throw new Error('note failed'); return c.updateOne(...a); } }); } }; };
  const r = await V.redeem(v.code, CUSTOMER, { now: NOW, mdb: await wrapped() });
  assert.equal(r.ok, true); assert.equal(wallet(), 1100);
  assert.equal(col()[0].status, 'redeemed'); assert.equal('credited_at' in col()[0], false);
  assert.match(V.nextStep(col()[0], NOW), /not confirmed/);
});

test('the money rules: no amount is ever read from the buyer after the request, and a code is never stored on an unpaid voucher', () => {
  const src = read('services/vouchers.js');
  assert.ok(!/body\.amount/.test(read('routes/vouchers.js')), 'the routes pass the form to the rules, they never read an amount themselves');
  assert.ok(/status: STATUS\.ACTIVE, expires_at: \{ \$gt: at \}/.test(src), 'the claim only matches an active, unexpired voucher');
  assert.ok(/\$inc: \{ wallet_balance: v\.amount \}/.test(src), 'the amount comes from the stored voucher');
  assert.ok(!/Math\.random/.test(src), 'codes use the secure random generator');
});

// ---------------------------------------------------------------- found by breaking the rules on purpose
test('short texts: no angle brackets, tidy spaces, a length limit, and only real text', () => {
  assert.equal(V.text('Hi <b>x</b>', 80), 'Hi b x /b');
  assert.equal(V.text('  a \t\n b  ', 80), 'a b');
  assert.equal(V.text('abcdefghij', 4), 'abcd');
  for (const odd of [undefined, null, 12, ['a'], { a: 1 }, true]) assert.equal(V.text(odd, 10), '', JSON.stringify(odd));
});

test('e-mail addresses: only an address that looks real is accepted, in small letters; an apostrophe is fine', () => {
  assert.equal(V.cleanEmail(' Meera@Example.com '), 'meera@example.com');
  assert.equal(V.cleanEmail("o'brien@example.com"), "o'brien@example.com");
  for (const bad of ['a@b.c', 'a@b', '@b.com', 'a@@b.com', 'a b@c.com', 'a"b@c.com', 'a@b"c.com', '', 'x'.repeat(130) + '@b.com', null, ['a@b.com'], { a: 1 }]) assert.equal(V.cleanEmail(bad), '', JSON.stringify(bad));
});

test('phone numbers: 7 to 15 digits, spaces, dashes and brackets are allowed, letters are not', () => {
  assert.equal(V.cleanPhone('+91 98765-43210'), '+919876543210');
  assert.equal(V.cleanPhone('(022) 2345 6789'), '02223456789');
  assert.equal(V.cleanPhone('1234567'), '1234567'); assert.equal(V.cleanPhone('123456'), '');
  assert.equal(V.cleanPhone('123456789012345'), '123456789012345'); assert.equal(V.cleanPhone('1234567890123456'), '');
  assert.equal(V.cleanPhone('98765x43210'), ''); assert.equal(V.cleanPhone(9876543210), '');
});

test('names: two letters are enough, one is not (a one letter name for the person it is for is simply left out)', () => {
  const ok = V.validateRequest(Object.assign({}, GOOD, { buyer_name: 'Al' }));
  assert.equal(ok.ok, true); assert.equal(ok.values.buyer_name, 'Al');
  assert.equal(V.validateRequest(Object.assign({}, GOOD, { buyer_name: 'A' })).ok, false);
  assert.equal(V.validateRequest(Object.assign({}, GOOD, { recipient_name: 'R' })).values.recipient_name, '');
  assert.equal(V.validateRequest(Object.assign({}, GOOD, { recipient_name: 'Ra' })).values.recipient_name, 'Ra');
});

test('fingerprint: moving a character from one box to the next makes a different request', () => {
  const a = { amount: 100, buyer_email: '0a@b.com', recipient_name: '', recipient_email: '', message: '' };
  const b = { amount: 1000, buyer_email: 'a@b.com', recipient_name: '', recipient_email: '', message: '' };
  assert.notEqual(V.fingerprint(a), V.fingerprint(b));
});

test('codeKey: a very long text is never read, even with a good code hidden inside', () => {
  assert.equal(V.codeKey('GV-ABCD-EFGH-JKMN'), 'GVABCDEFGHJKMN');
  assert.equal(V.codeKey('GV' + '-'.repeat(60) + 'ABCDEFGHJKMN'), '');
  assert.equal(V.codeKey('GV-ABCD-EFGH-JKMN' + ' '.repeat(23)), 'GVABCDEFGHJKMN', 'exactly 40 letters is still read');
  assert.equal(V.codeKey('GV-ABCD-EFGH-JKMN' + ' '.repeat(24)), '', '41 is too long');
});

test('texts: the exact words customers read', () => {
  assert.deepEqual(Object.assign({}, V.REDEEM_TEXT), {
    NOT_FOUND: 'We could not find that voucher code. Please check it and try again.', NOT_READY: 'This voucher is not ready to use yet.', USED: 'This voucher has already been used.',
    VOID: 'This voucher was cancelled. Please contact us if you think this is a mistake.', EXPIRED: 'This voucher has expired.', NO_CUSTOMER: 'Please log in first, then try again.',
    FAILED: 'We could not add the amount to your wallet just now. Nothing was used. Please try again in a minute.'
  });
  assert.deepEqual(Object.assign({}, V.PAY_TEXT), {
    INVALID_UTR: 'Please type the UTR or reference number from your payment (8 to 22 letters and numbers).', DUPLICATE_UTR: 'This payment reference was already used. Please check it, or contact us.',
    NOT_FOUND: 'We could not find this voucher.', NOT_WAITING: 'This voucher is not waiting for a payment any more.'
  });
});

test('e-mails: quotes, names and messages are written safely, the last day is the real one, and no message leaves no empty box', () => {
  const v = { amount: 500, buyer_name: "O'Brien", recipient_name: '<i>Ravi</i>', message: '', code: 'GV-ABCD-EFGH-JKMN', code_key: 'GVABCDEFGHJKMN', expires_at: '2027-12-18T10:00:00.000Z', activated_at: '2026-12-18T10:00:00.000Z', utr: '<b>X</b>', buyer_email: 'a@b.co', buyer_phone: '9876543210' };
  const ctx = { siteName: "Ann's Shop", redeemUrl: 'https://shop.test/gift-vouchers/redeem' };
  const b = V.buyerEmail(v, ctx);
  assert.ok(b.html.includes('Hi O&#39;Brien,') && b.html.includes('&lt;i&gt;Ravi&lt;/i&gt;') && !b.html.includes('<i>Ravi'), 'names are written safely');
  assert.ok(!b.html.includes('<blockquote'), 'no message, no quote box');
  assert.ok(b.html.includes('GV-ABCD-EFGH-JKMN') && !b.html.includes('GVABCDEFGHJKMN'), 'the code is shown with its dashes');
  assert.ok(b.html.includes('18 Dec 2027') && !b.html.includes('18 Dec 2026'), 'the last day is the expiry day');
  assert.ok(V.buyerEmail(Object.assign({}, v, { message: 'Hi' }), ctx).html.includes('<blockquote'));
  assert.ok(V.recipientEmail(Object.assign({}, v, { message: '' }), ctx).html.indexOf('<blockquote') === -1);
  const o = V.ownerEmail(v, 'S');
  assert.ok(o.html.includes('&lt;b&gt;X&lt;/b&gt;') && !o.html.includes('<b>X</b>'), 'the owner e-mail writes the reference safely too');
});

test('submitPayment: a voucher that is no longer waiting is told so before anything else is looked at', async () => {
  reset();
  const v = await made();
  assert.ok((await V.submitPayment(v.token, 'FIRSTUTR1234', { now: NOW })).ok);
  mongo.seed('manual_payments', [{ _id: 'mp_1', order_code: 'KKA-1', utr_lock: 'ORDERUTR1234', status: 'verified' }]);
  const r = await V.submitPayment(v.token, 'ORDERUTR1234', { now: NOW });
  assert.equal(r.reason, 'NOT_WAITING'); assert.equal(col()[0].utr, 'FIRSTUTR1234');
});

test('markPaid: an error about some other unique field is thrown, not hidden by trying more codes', async () => {
  reset(); await made();
  const real = mongo.db.getDB;
  let tries = 0;
  const wrapped = async () => { const d = await real(); return { collection: (name) => { const c = d.collection(name); if (name !== 'gift_vouchers') return c;
    return Object.assign({}, c, { updateOne: async () => { tries += 1; throw Object.assign(new Error('E11000 duplicate key error collection: gift_vouchers index: utr_lock_1'), { code: 11000, keyPattern: { utr_lock: 1 } }); } }); } }; };
  const mdb = await wrapped();
  await assert.rejects(() => V.markPaid(idOf(col()[0]), 'owner', '', { now: NOW, mdb }), /utr_lock_1/);
  assert.equal(tries, 1); assert.equal(col()[0].status, 'awaiting_payment');
});

test('redeem: if the new balance cannot be read afterwards the money is still added and the customer is told it worked', async () => {
  reset(); const v = await paid();
  const real = mongo.db.getDB;
  const wrapped = async () => { const d = await real(); return { collection: (name) => { const c = d.collection(name); if (name !== 'customers') return c;
    return Object.assign({}, c, { findOne: async () => { throw new Error('the read failed'); } }); } }; };
  const r = await V.redeem(v.code, CUSTOMER, { now: NOW, mdb: await wrapped() });
  assert.equal(r.ok, true); assert.equal(r.balance, null); assert.equal(wallet(), 1100); assert.equal(col()[0].status, 'redeemed');
});

test('no write is even tried when the answer is already known (a used, expired, cancelled or already paid voucher)', async () => {
  reset();
  const v = await paid();
  const before = mongo.calls.length;
  assert.equal((await V.markPaid(idOf(v), 'owner', '', { now: NOW })).reason, 'ALREADY_DONE');
  assert.equal(mongo.calls.length, before, 'marking an already paid voucher tries no write');
  const expiry = Date.parse(v.expires_at);
  assert.equal((await V.redeem(v.code, CUSTOMER, { now: expiry + 1000 })).reason, 'EXPIRED');
  assert.equal((await V.redeem(v.code, CUSTOMER, { now: expiry })).reason, 'EXPIRED', 'at the very last moment it is already over');
  assert.equal(mongo.calls.length, before, 'an expired voucher tries no write');
  assert.equal((await V.redeem(v.code, CUSTOMER, { now: expiry - 1000 })).ok, true, 'one second before the end it still works');
  const used = mongo.calls.length;
  assert.equal((await V.redeem(v.code, OTHER, { now: NOW })).reason, 'USED');
  assert.equal(mongo.calls.length, used, 'a used voucher tries no write');
  const second = await made({ buyer_email: 'two@example.com' });
  const w = (await V.markPaid(idOf(col().find((x) => x.token === second.token)), 'owner', '', { now: NOW })).voucher;
  assert.ok((await V.voidVoucher(idOf(w), 'owner', 'refund', { now: NOW })).ok);
  const voided = mongo.calls.length;
  assert.equal((await V.redeem(w.code, CUSTOMER, { now: NOW })).reason, 'VOID');
  assert.equal(mongo.calls.length, voided, 'a cancelled voucher tries no write');
});
