// Gift vouchers: a customer pays an amount by UPI, the owner checks the money in the bank and presses one button, and a secret code is e-mailed.
// Whoever types the code (logged in) gets that amount as WALLET CREDIT, which the order form already spends ("Use my wallet balance").
//
// The money rules, in one place:
//   * a voucher has NO code until the owner marks it paid (nothing to leak or guess before that);
//   * a code is 12 random letters and digits (about 59 bits), from an alphabet without look-alike characters;
//   * a voucher can be used ONCE: the database change "active -> redeemed" is made only if it is still active (two people pressing at the same
//     moment cannot both win), and the wallet is credited only by whoever won;
//   * if the wallet cannot be credited, the voucher goes back to "active" so nothing is lost;
//   * an e-mail that fails never loses a voucher: the owner can send it again.
//
// The first half of this file is pure (no database); the second half takes the database as `mdb` (or uses the site's own).

const crypto = require('crypto');
const { normalizeUtr, isValidUtr } = require('./manualpay');

const MIN_AMOUNT = 500;            // rupees
const MAX_AMOUNT = 20000;
const PRESETS = [500, 1000, 2000, 5000];
const VALID_DAYS = 365;            // how long a paid voucher can be redeemed
const MESSAGE_MAX = 300;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0 O 1 I L
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const STATUS = Object.freeze({ AWAITING: 'awaiting_payment', CHECKING: 'payment_submitted', ACTIVE: 'active', REDEEMED: 'redeemed', VOID: 'void' });
const PAYABLE = [STATUS.AWAITING, STATUS.CHECKING];   // states from which the owner can mark a voucher paid

// ---------------------------------------------------------------- the rules (pure)
const inr = (n) => '₹' + (Number(n) || 0).toLocaleString('en-IN');

// "2000", "2,000" and 2000 are all 2000. Anything else (letters, decimals, minus, too small, too large) is 0.
function parseAmount(raw) {
  const s = typeof raw === 'number' ? String(raw) : (typeof raw === 'string' ? raw : '');
  const t = s.replace(/[\s,]/g, '');
  if (!/^\d{1,6}$/.test(t)) return 0;
  const n = parseInt(t, 10);
  return n >= MIN_AMOUNT && n <= MAX_AMOUNT ? n : 0;
}
// The form has pills for the usual amounts and an "other amount" box.
const amountFrom = (body) => (body && body.amount === 'other' ? parseAmount(body.custom_amount) : parseAmount(body && body.amount));

// A short plain piece of text: no control characters or < >, one space between words, at most `max` letters. Not text gives ''.
function text(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
const cleanEmail = (v) => {
  const e = text(v, 120).toLowerCase();
  return /^[^\s@"]+@[^\s@"]+\.[^\s@"]{2,}$/.test(e) ? e : '';
};
const cleanPhone = (v) => {
  const p = text(v, 30).replace(/[\s\-()]/g, '');
  return /^\+?\d{7,15}$/.test(p) ? p : '';
};
const cleanMessage = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]+/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, MESSAGE_MAX) : '');

// Checks the buyer's form. { ok: true, values } or { ok: false, error, typed } (typed = what to put back in the boxes).
function validateRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const typed = {
    amount: typeof b.amount === 'string' ? b.amount.slice(0, 10) : '', custom_amount: typeof b.custom_amount === 'string' ? b.custom_amount.slice(0, 10) : '',
    buyer_name: text(b.buyer_name, 80), buyer_email: text(b.buyer_email, 120), buyer_phone: text(b.buyer_phone, 30),
    recipient_name: text(b.recipient_name, 80), recipient_email: text(b.recipient_email, 120), message: cleanMessage(b.message), send_to_recipient: b.send_to_recipient === '1' ? '1' : ''
  };
  const fail = (error) => ({ ok: false, error, typed });
  const amount = amountFrom(b);
  if (!amount) return fail('Please choose an amount between ' + inr(MIN_AMOUNT) + ' and ' + inr(MAX_AMOUNT) + '.');
  if (typed.buyer_name.length < 2) return fail('Please type your name.');
  const buyerEmail = cleanEmail(b.buyer_email);
  if (!buyerEmail) return fail('Please type a correct email address. We send the voucher there.');
  const buyerPhone = cleanPhone(b.buyer_phone);
  if (!buyerPhone) return fail('Please type a correct phone number.');
  let recipientName = typed.recipient_name;
  if (recipientName && recipientName.length < 2) recipientName = '';
  let recipientEmail = '';
  if (typed.recipient_email) {
    recipientEmail = cleanEmail(b.recipient_email);
    if (!recipientEmail) return fail('The email address of the person you are gifting looks wrong. You can leave it empty.');
  }
  return { ok: true, values: {
    amount, buyer_name: typed.buyer_name, buyer_email: buyerEmail, buyer_phone: buyerPhone, recipient_name: recipientName, recipient_email: recipientEmail,
    message: typed.message, send_to_recipient: !!(recipientEmail && typed.send_to_recipient === '1')
  } };
}

// The same request sent twice (a double tap) has the same fingerprint.
const fingerprint = (v) => crypto.createHash('sha256').update([v.amount, v.buyer_email, v.recipient_name, v.recipient_email, v.message].join('|')).digest('hex');

// GV-XXXX-XXXX-XXXX. `pick(n)` gives a random whole number below n (the tests give their own).
function newCode(pick) {
  const rnd = pick || ((n) => crypto.randomInt(n));
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[rnd(ALPHABET.length)];
  return 'GV-' + s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12);
}
// What the database keeps and looks up: the code without dashes. '' when what was typed cannot be a code (too short, a wrong letter, ...).
function codeKey(raw) {
  if (typeof raw !== 'string' || raw.length > 40) return '';
  let k = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (k.length === 12) k = 'GV' + k;
  if (k.length !== 14 || k.slice(0, 2) !== 'GV') return '';
  return k.slice(2).split('').every((ch) => ALPHABET.indexOf(ch) !== -1) ? k : '';
}
const formatKey = (k) => (k && k.length === 14 ? 'GV-' + k.slice(2, 6) + '-' + k.slice(6, 10) + '-' + k.slice(10, 14) : '');

// A short reference for the buyer's payment note (not secret), for example V-7K2QX. It only helps the owner match a payment to a voucher.
function newRef(pick) {
  const rnd = pick || ((n) => crypto.randomInt(n));
  let s = '';
  for (let i = 0; i < 5; i++) s += ALPHABET[rnd(ALPHABET.length)];
  return 'V-' + s;
}

const isToken = (t) => typeof t === 'string' && /^[a-f0-9]{24}$/.test(t);
const expiryFrom = (nowMs) => new Date(nowMs + VALID_DAYS * 86400000).toISOString();

// A day in India, for e-mails and pages ("5 Dec 2027").
const day = (iso) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

// What the customer is told when a code cannot be used.
const REDEEM_TEXT = Object.freeze({
  NOT_FOUND: 'We could not find that voucher code. Please check it and try again.',
  NOT_READY: 'This voucher is not ready to use yet.',
  USED: 'This voucher has already been used.',
  VOID: 'This voucher was cancelled. Please contact us if you think this is a mistake.',
  EXPIRED: 'This voucher has expired.',
  NO_CUSTOMER: 'Please log in first, then try again.',
  FAILED: 'We could not add the amount to your wallet just now. Nothing was used. Please try again in a minute.'
});
const PAY_TEXT = Object.freeze({
  INVALID_UTR: 'Please type the UTR or reference number from your payment (8 to 22 letters and numbers).',
  DUPLICATE_UTR: 'This payment reference was already used. Please check it, or contact us.',
  NOT_FOUND: 'We could not find this voucher.',
  NOT_WAITING: 'This voucher is not waiting for a payment any more.'
});

// ---------------------------------------------------------------- e-mails (pure)
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const BUTTON = 'background:#b8860b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;';
const button = (url, label) => (/^https?:\/\/\S+$/i.test(String(url || '')) ? '<p><a href="' + esc(url) + '" style="' + BUTTON + '">' + esc(label) + '</a></p>' : '');
const card = (v) => '<table style="border:1px solid #e6dcc8;border-radius:8px;padding:12px 16px;margin:12px 0;background:#faf7f0;" cellpadding="4">' +
  '<tr><td>Amount</td><td><b>' + esc(inr(v.amount)) + '</b></td></tr>' +
  '<tr><td>Code</td><td><b style="font-size:1.15em;letter-spacing:1px;">' + esc(v.code) + '</b></td></tr>' +
  '<tr><td>Use it before</td><td>' + esc(day(v.expires_at)) + '</td></tr></table>';
const howTo = (siteName) => '<p><b>How to use it:</b> log in (or make a free account) on ' + esc(siteName) + ', open the gift voucher page and type the code. The amount is added to your wallet. ' +
  'When you order, tick "Use my wallet balance" at checkout.</p>';
const quote = (m) => (m ? '<blockquote style="margin:12px 0;padding:8px 14px;border-left:3px solid #b8860b;color:#444;white-space:pre-line;">' + esc(m) + '</blockquote>' : '');

// ctx: { siteName, redeemUrl } (redeemUrl '' when the website address is not set up: the button is then left out).
function buyerEmail(v, ctx) {
  const siteName = (ctx && ctx.siteName) || 'our shop';
  return {
    subject: 'Your gift voucher is ready - ' + siteName,
    html: '<p>Hi ' + esc(v.buyer_name) + ',</p><p>Thank you! Your payment is confirmed and your gift voucher is ready.' +
      (v.recipient_name ? ' It is for <b>' + esc(v.recipient_name) + '</b>.' : '') + '</p>' + card(v) + quote(v.message) +
      '<p>You can give this code to the person you are gifting. Whoever uses it first gets the credit, so please keep it private.</p>' + howTo(siteName) + button(ctx && ctx.redeemUrl, 'Use my voucher') + '<p>- ' + esc(siteName) + '</p>'
  };
}
function recipientEmail(v, ctx) {
  const siteName = (ctx && ctx.siteName) || 'our shop';
  return {
    subject: v.buyer_name + ' sent you a gift voucher - ' + siteName,
    html: '<p>Hi ' + esc(v.recipient_name || 'there') + ',</p><p><b>' + esc(v.buyer_name) + '</b> sent you a gift voucher for ' + esc(siteName) + '.</p>' + card(v) + quote(v.message) + howTo(siteName) + button(ctx && ctx.redeemUrl, 'Use my voucher') + '<p>- ' + esc(siteName) + '</p>'
  };
}
function ownerEmail(v, siteName) {
  return {
    subject: 'Gift voucher payment to check - ' + inr(v.amount),
    html: '<h2>A gift voucher was paid for</h2><p><b>Amount:</b> ' + esc(inr(v.amount)) + '</p><p><b>UTR / reference:</b> ' + esc(v.utr) + '</p><p><b>Buyer:</b> ' + esc(v.buyer_name) + ' (' + esc(v.buyer_email) + ', ' + esc(v.buyer_phone) + ')</p>' +
      '<p>Check your bank or UPI app for this payment. If it is there, open Gift Vouchers in your admin panel and press "Payment received - send voucher". The code is then e-mailed.</p><p>- ' + esc(siteName || 'your website') + '</p>'
  };
}

// ---------------------------------------------------------------- the database
const getMdb = async (mdb) => mdb || require('../db').getDB();
const oid = (id) => new (require('../db').ObjectId)(String(id));
const stamp = (ms) => new Date(ms).toISOString();
const nowMsOf = (opts) => (opts && opts.now !== undefined ? Number(opts.now) : Date.now());

// A new request from the buyer's form (values come from validateRequest). The same form sent twice within 10 minutes is the same request.
async function create(values, opts) {
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const now = nowMsOf(opts), fp = fingerprint(values);
  const same = await col.findOne({ fingerprint: fp, status: STATUS.AWAITING, created_at: { $gte: stamp(now - DUPLICATE_WINDOW_MS) } });
  if (same) return { voucher: same, repeated: true };
  const doc = Object.assign({}, values, { token: crypto.randomBytes(12).toString('hex'), ref: newRef(), status: STATUS.AWAITING, fingerprint: fp, created_at: stamp(now),
    history: [{ at: stamp(now), action: 'requested', by: 'customer', note: '' }] });
  await col.insertOne(doc);
  return { voucher: doc, repeated: false };
}

async function byToken(token, opts) {
  if (!isToken(token)) return null;
  return (await getMdb(opts && opts.mdb)).collection('gift_vouchers').findOne({ token });
}

// The buyer typed the UTR of their payment. Only a voucher that is still waiting for a payment takes it, and a reference can be used once.
async function submitPayment(token, utrRaw, opts) {
  const utr = typeof utrRaw === 'string' ? normalizeUtr(utrRaw) : '';
  if (!isValidUtr(utr)) return { ok: false, reason: 'INVALID_UTR' };
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const v = await byToken(token, opts);
  if (!v) return { ok: false, reason: 'NOT_FOUND' };
  if (v.status !== STATUS.AWAITING) return { ok: false, reason: 'NOT_WAITING', voucher: v };
  // A reference that already paid for an order can never pay for a voucher.
  if (await mdb.collection('manual_payments').findOne({ utr_lock: utr })) return { ok: false, reason: 'DUPLICATE_UTR' };
  const at = stamp(nowMsOf(opts));
  let r;
  try {
    r = await col.updateOne({ _id: v._id, status: STATUS.AWAITING },
      { $set: { status: STATUS.CHECKING, utr, utr_lock: utr, payment_submitted_at: at }, $push: { history: { at, action: 'payment-submitted', by: 'customer', note: utr } } });
  } catch (e) {
    if (e && e.code === 11000) return { ok: false, reason: 'DUPLICATE_UTR' };
    throw e;
  }
  if (!r || r.matchedCount !== 1) return { ok: false, reason: 'NOT_WAITING', voucher: await col.findOne({ _id: v._id }) };
  return { ok: true, voucher: await col.findOne({ _id: v._id }) };
}

// The owner checked the bank. This makes the voucher real: it gets its code and its last day. Done once, whoever presses first.
async function markPaid(id, by, note, opts) {
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const v = await col.findOne({ _id: oid(id) });
  if (!v) return { ok: false, reason: 'NOT_FOUND' };
  if (PAYABLE.indexOf(v.status) === -1) return { ok: false, reason: 'ALREADY_DONE', voucher: v };
  const now = nowMsOf(opts), at = stamp(now), who = text(by, 60) || 'admin', why = text(note, 300);
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = (opts && opts.makeCode ? opts.makeCode() : newCode());
    const key = codeKey(code);
    let r;
    try {
      r = await col.updateOne({ _id: v._id, status: { $in: PAYABLE } },
        { $set: { status: STATUS.ACTIVE, code: formatKey(key), code_key: key, activated_at: at, expires_at: expiryFrom(now), paid_by: who, paid_note: why },
          $push: { history: { at, action: 'paid', by: who, note: why } } });
    } catch (e) {
      if (e && e.code === 11000 && /code_key/.test(String(e.message || '') + JSON.stringify(e.keyPattern || {}))) continue;   // that code already exists: make another
      throw e;
    }
    if (!r || r.matchedCount !== 1) return { ok: false, reason: 'ALREADY_DONE', voucher: await col.findOne({ _id: v._id }) };
    return { ok: true, voucher: await col.findOne({ _id: v._id }) };
  }
  return { ok: false, reason: 'CODE_FAILED' };
}

// "I did not receive this payment": back to waiting, the reference is free again so the buyer can correct a typing mistake.
async function notReceived(id, by, note, opts) {
  const why = text(note, 300);
  if (!why) return { ok: false, reason: 'REASON_REQUIRED' };
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const v = await col.findOne({ _id: oid(id) });
  if (!v) return { ok: false, reason: 'NOT_FOUND' };
  const at = stamp(nowMsOf(opts)), who = text(by, 60) || 'admin';
  const r = await col.updateOne({ _id: v._id, status: STATUS.CHECKING },
    { $set: { status: STATUS.AWAITING, last_reject_note: why }, $unset: { utr_lock: '' }, $push: { history: { at, action: 'payment-not-received', by: who, note: why } } });
  if (!r || r.matchedCount !== 1) return { ok: false, reason: 'ALREADY_DONE', voucher: await col.findOne({ _id: v._id }) };
  return { ok: true, voucher: await col.findOne({ _id: v._id }) };
}

// Cancel a voucher that has not been used (a refund, a mistake). A used voucher can never be cancelled.
async function voidVoucher(id, by, note, opts) {
  const why = text(note, 300);
  if (!why) return { ok: false, reason: 'REASON_REQUIRED' };
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const v = await col.findOne({ _id: oid(id) });
  if (!v) return { ok: false, reason: 'NOT_FOUND' };
  const at = stamp(nowMsOf(opts)), who = text(by, 60) || 'admin';
  const r = await col.updateOne({ _id: v._id, status: { $in: [STATUS.AWAITING, STATUS.CHECKING, STATUS.ACTIVE] } },
    { $set: { status: STATUS.VOID, void_reason: why, voided_at: at, voided_by: who }, $unset: { utr_lock: '' }, $push: { history: { at, action: 'void', by: who, note: why } } });
  if (!r || r.matchedCount !== 1) return { ok: false, reason: 'ALREADY_DONE', voucher: await col.findOne({ _id: v._id }) };
  return { ok: true, voucher: await col.findOne({ _id: v._id }) };
}

// A signed-in customer types a code. The voucher is claimed first (only an active, unexpired voucher can be claimed, and only once), then the
// wallet is credited. A failure after the claim hands the voucher back.
async function redeem(rawCode, customerId, opts) {
  const key = codeKey(rawCode);
  if (!key) return { ok: false, reason: 'NOT_FOUND' };
  if (typeof customerId !== 'string' || !/^[a-f0-9]{24}$/i.test(customerId)) return { ok: false, reason: 'NO_CUSTOMER' };
  const mdb = await getMdb(opts && opts.mdb), col = mdb.collection('gift_vouchers');
  const now = nowMsOf(opts), at = stamp(now), who = String(customerId);
  const v = await col.findOne({ code_key: key });
  if (!v) return { ok: false, reason: 'NOT_FOUND' };
  const why = (x) => (x.status === STATUS.REDEEMED ? 'USED' : x.status === STATUS.VOID ? 'VOID' : x.status === STATUS.ACTIVE && String(x.expires_at || '') <= at ? 'EXPIRED' : x.status === STATUS.ACTIVE ? 'FAILED' : 'NOT_READY');
  if (v.status !== STATUS.ACTIVE || String(v.expires_at || '') <= at) return { ok: false, reason: why(v) };
  const claimed = await col.updateOne({ _id: v._id, status: STATUS.ACTIVE, expires_at: { $gt: at } },
    { $set: { status: STATUS.REDEEMED, redeemed_by: who, redeemed_at: at }, $push: { history: { at, action: 'redeemed', by: 'customer', note: who } } });
  if (!claimed || claimed.matchedCount !== 1) { const now2 = await col.findOne({ _id: v._id }); return { ok: false, reason: now2 ? why(now2) : 'NOT_FOUND' }; }
  try {
    const credited = await mdb.collection('customers').updateOne({ _id: oid(who) }, { $inc: { wallet_balance: v.amount } });
    if (!credited || credited.matchedCount !== 1) throw new Error('NO_SUCH_CUSTOMER');
  } catch (e) {
    await col.updateOne({ _id: v._id, status: STATUS.REDEEMED, redeemed_by: who },
      { $set: { status: STATUS.ACTIVE }, $unset: { redeemed_by: '', redeemed_at: '' }, $push: { history: { at, action: 'redeem-undone', by: 'system', note: String(e && e.message || e).slice(0, 120) } } }).catch(() => {});
    return { ok: false, reason: 'FAILED' };
  }
  await col.updateOne({ _id: v._id }, { $set: { credited_at: at } }).catch(() => {});
  await mdb.collection('wallet_transactions').insertOne({ customer_id: who, type: 'credit', amount: v.amount, reason: 'gift_voucher', voucher_id: String(v._id), created_at: at }).catch(() => {});
  let balance = null;
  try { const c = await mdb.collection('customers').findOne({ _id: oid(who) }); balance = c ? Number(c.wallet_balance) || 0 : null; } catch (e) { balance = null; }
  return { ok: true, amount: v.amount, balance, voucher: v };
}

// One short line for the owner's list: what to do next with this voucher.
function nextStep(v, nowMs) {
  switch (v && v.status) {
    case STATUS.CHECKING: return 'Check your bank for this payment, then press "Payment received".';
    case STATUS.AWAITING: return 'Waiting for the buyer to pay.';
    case STATUS.ACTIVE: return String(v.expires_at || '') <= stamp(nowMs === undefined ? Date.now() : nowMs) ? 'Expired. It can no longer be used.' : 'Ready. Waiting for the code to be used.';
    case STATUS.REDEEMED: return v.credited_at ? 'Used. The amount is in the customer\'s wallet.' : 'Used, but the wallet credit was not confirmed. Please check this customer\'s wallet.';
    case STATUS.VOID: return 'Cancelled.';
    default: return '';
  }
}

module.exports = {
  MIN_AMOUNT, MAX_AMOUNT, PRESETS, VALID_DAYS, MESSAGE_MAX, ALPHABET, STATUS, PAYABLE, REDEEM_TEXT, PAY_TEXT,
  inr, parseAmount, amountFrom, text, cleanEmail, cleanPhone, cleanMessage, validateRequest, fingerprint, newCode, newRef, codeKey, formatKey, isToken, expiryFrom, day,
  buyerEmail, recipientEmail, ownerEmail, nextStep,
  create, byToken, submitPayment, markPaid, notReceived, voidVoucher, redeem
};
