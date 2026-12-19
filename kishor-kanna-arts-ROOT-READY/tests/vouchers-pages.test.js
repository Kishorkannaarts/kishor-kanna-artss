// Gift vouchers: the website pages, the owner's page, the e-mails and the menu/dashboard/footer links.
//   * everything is hidden (a normal "page not found") until the owner turns Gift Vouchers on
//   * a buyer asks, pays by UPI, types the reference and waits; the owner checks the bank and presses one button; the code is e-mailed
//   * whoever types the code (signed in) gets wallet credit; wrong, used, expired and cancelled codes are refused with plain words
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boot } = require('./route-harness');
const { render } = require('./mini-ejs');

const H = boot(['routes/vouchers', 'routes/admin/vouchers']);
const { mongo, call, mail, ADMIN } = H;
const V = require('../services/vouchers');
const mailer = require('../mailer');
const dashboard = require('../services/dashboard');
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
// A page with the shop's header, footer and menu taken out (they need the whole site's data), drawn with the tiny EJS reader.
function drawPage(file, locals) {
  const src = read(file).replace(/<%- include\('partials\/(header|footer|sidebar|page-help)'\) %>/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kka-voucher-page-'));
  const f = path.join(dir, 'page.ejs'); fs.writeFileSync(f, src);
  try { return render(f, locals); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const CUSTOMER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const GOOD = { amount: '1000', buyer_name: 'Meera Rao', buyer_email: 'meera@example.com', buyer_phone: '9876543210' };
const UPI = { _id: 'upi', value: { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna' } };
const col = () => mongo.all('gift_vouchers');
const ON = () => mongo.settings({ site_name: 'KKA', gift_vouchers: 'on' });
const user = { customerId: CUSTOMER };
const body = (r) => r.rendered && r.rendered.data;
const setting = () => require('../db').getSetting('gift_vouchers');

function reset(on) {
  mongo.reset(); mail.length = 0;
  mongo.unique('gift_vouchers', 'token', 'code_key', 'utr_lock');
  mongo.seed('customers', [{ _id: CUSTOMER, name: 'Asha', email: 'asha@example.com', wallet_balance: 50 }]);
  mongo.seed('payment_config', [UPI]);
  if (on !== false) ON(); else mongo.settings({ site_name: 'KKA' });
  delete process.env.NOTIFY_EMAIL;
  process.env.SITE_URL = 'https://shop.test';
}
// A voucher in a chosen state (a 24-letter id so the admin links work).
let n = 0;
const seedVoucher = (over) => {
  n += 1;
  const base = { _id: 'bbbbbbbbbbbbbbbbbbbb' + String(1000 + n), token: ('0123456789abcdef0123' + String(1000 + n)).slice(0, 24), ref: 'V-ABC' + (10 + n), status: 'awaiting_payment', amount: 1000, buyer_name: 'Meera Rao', buyer_email: 'meera@example.com', buyer_phone: '9876543210',
    recipient_name: '', recipient_email: '', message: '', send_to_recipient: false, created_at: '2026-12-18T09:00:00.000Z', history: [] };
  const v = Object.assign(base, over || {});
  mongo.seed('gift_vouchers', col().concat([v]));
  return v;
};
const live = (over) => seedVoucher(Object.assign({ status: 'active', code: 'GV-ABCD-EFGH-JKMN', code_key: 'GVABCDEFGHJKMN', activated_at: '2026-12-18T10:00:00.000Z', expires_at: '2099-12-18T10:00:00.000Z' }, over || {}));

// ---------------------------------------------------------------- off by default
test('everything is hidden until the owner turns gift vouchers on', async () => {
  reset(false);
  const v = seedVoucher({ status: 'active', code: 'GV-ABCD-EFGH-JKMN', code_key: 'GVABCDEFGHJKMN', expires_at: '2099-12-18T10:00:00.000Z' });
  const gets = [['GET /gift-vouchers', {}], ['GET /gift-vouchers/pay/:token', { params: { token: v.token } }], ['GET /gift-vouchers/redeem', { session: user }]];
  for (const [key, opts] of gets) { const r = await call(key, opts); assert.equal(r.rendered.view, '404', key); assert.equal(r.status, 404, key); }
  const posts = [['POST /gift-vouchers', { body: GOOD }], ['POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: 'UTR12345678' } }], ['POST /gift-vouchers/redeem', { session: user, body: { code: v.code } }]];
  for (const [key, opts] of posts) { const r = await call(key, opts); assert.equal(r.rendered.view, '404', key); assert.equal(r.status, 404, key); }
  assert.equal(col().length, 1, 'nothing was created'); assert.equal(col()[0].status, 'active', 'the code was not used'); assert.equal(mongo.all('customers')[0].wallet_balance, 50);
});

test('"off" and a wrong switch value both mean hidden', async () => {
  for (const value of ['off', '', 'yes', 'ON', 'true', 1, null]) { reset(false); mongo.settings({ gift_vouchers: value }); const r = await call('GET /gift-vouchers'); assert.equal(r.status, 404, JSON.stringify(value)); }
});

// ---------------------------------------------------------------- asking for a voucher
test('the page opens with the usual amounts, the limits, and the form ready', async () => {
  reset();
  const r = await call('GET /gift-vouchers');
  assert.equal(r.rendered.view, 'gift-vouchers'); assert.equal(r.status, 200);
  const d = body(r);
  assert.deepEqual(d.presets, [500, 1000, 2000, 5000]); assert.equal(d.min, 500); assert.equal(d.max, 20000); assert.equal(d.validDays, 365); assert.equal(d.messageMax, 300); assert.equal(d.csrfToken, 'tok'); assert.equal(d.error, null);
});

test('a good request is saved and the buyer is sent to their private payment page', async () => {
  reset();
  const r = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { recipient_name: 'Ravi', message: 'Hi' }) });
  assert.equal(col().length, 1);
  assert.equal(r.redirected, '/gift-vouchers/pay/' + col()[0].token); assert.equal(r.redirectStatus, 303, 'the browser is sent on with a GET');
  assert.match(col()[0].token, /^[a-f0-9]{24}$/); assert.equal(col()[0].status, 'awaiting_payment'); assert.equal(col()[0].amount, 1000);
});

test('a request with a mistake shows the same form again with a plain message and what was typed', async () => {
  reset();
  const r = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { buyer_email: 'oops', buyer_name: 'Meera', message: 'Hello there' }) });
  assert.equal(r.status, 400); assert.equal(r.rendered.view, 'gift-vouchers');
  assert.equal(body(r).error, 'Please type a correct email address. We send the voucher there.'); assert.equal(body(r).typed.buyer_name, 'Meera'); assert.equal(body(r).typed.message, 'Hello there');
  assert.equal(col().length, 0);
});

test('the amount always comes from the allowed range, whatever the form says', async () => {
  reset();
  for (const amount of ['1', '499', '20001', '99999999', '-5', 'abc', '']) { const r = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { amount }) }); assert.equal(r.status, 400, amount); }
  assert.equal((await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { amount: 'other', custom_amount: '2,750' }) })).status, 200);
  assert.equal(col().length, 1); assert.equal(col()[0].amount, 2750);
});

test('a robot that fills the hidden box gets no voucher and no message', async () => {
  reset();
  const r = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { website: 'http://spam.example' }) });
  assert.equal(r.redirected, '/gift-vouchers'); assert.equal(r.redirectStatus, 303); assert.equal(col().length, 0);
});

test('pressing the button twice makes one request', async () => {
  reset();
  const a = await call('POST /gift-vouchers', { body: GOOD }); const b = await call('POST /gift-vouchers', { body: GOOD });
  assert.equal(col().length, 1); assert.equal(a.redirected, b.redirected);
});

test('odd things in the form never reach the database as anything but text', async () => {
  reset();
  const r = await call('POST /gift-vouchers', { body: { amount: { $gt: '' }, buyer_name: { $ne: '' }, buyer_email: ['a@b.com'], buyer_phone: { x: 1 } } });
  assert.equal(r.status, 400); assert.equal(col().length, 0);
  const t = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { message: { $where: 'x' }, recipient_name: ['A'], recipient_email: { a: 1 } }) });
  assert.equal(t.status, 200); assert.equal(col()[0].message, ''); assert.equal(col()[0].recipient_name, ''); assert.equal(col()[0].recipient_email, '');
});

// ---------------------------------------------------------------- the buyer's page
test('the payment page shows how to pay, with the exact amount and the payment note, and never the code or the phone', async () => {
  reset(); const v = seedVoucher({ amount: 2000, recipient_name: 'Ravi' });
  const r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(r.rendered.view, 'gift-voucher-pay');
  const d = body(r);
  assert.equal(d.voucher.status, 'awaiting_payment'); assert.equal(d.voucher.amount, 2000); assert.equal(d.voucher.recipient_name, 'Ravi'); assert.equal(d.voucher.ref, v.ref); assert.equal(d.voucher.code, '');
  assert.ok(d.pay && d.pay.upi_id === 'kishor@okhdfcbank' && d.pay.payee_name === 'Kishor Kanna' && d.pay.amountMinor === 200000);
  assert.ok(d.pay.upiUri.startsWith('upi://pay?') && d.pay.upiUri.includes('am=2000.00') && d.pay.upiUri.includes('tn=' + v.ref) && d.pay.upiUri.includes('pa=kishor%40okhdfcbank'));
  assert.ok(/^<svg/.test(d.pay.qrSvg), 'a QR picture'); assert.ok(d.pay.upiApps.length >= 1);
  assert.equal(d.token, v.token); assert.equal(d.csrfToken, 'tok');
  const leaked = JSON.stringify(d.voucher);
  for (const secret of ['9876543210', 'meera@example.com', v.token, 'history', 'utr_lock', 'fingerprint']) assert.ok(!leaked.includes(secret), secret + ' is not on the page data');
  assert.ok(d.voucher.buyer_email_masked.startsWith('me') && d.voucher.buyer_email_masked.includes('*') && d.voucher.buyer_email_masked.endsWith('@example.com'));
  assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow'); assert.equal(r.headers['referrer-policy'], 'no-referrer'); assert.equal(d.noindexPage, true);
});

test('the payment page says so when the shop has not set up UPI yet (no payment details are made up)', async () => {
  reset(); mongo.seed('payment_config', []); const v = seedVoucher();
  const r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(body(r).pay, null);
  assert.match(drawPage('views/gift-voucher-pay.ejs', body(r)), /Online payment is not ready on this website yet/);
});

test('an unknown or odd private link finds nothing', async () => {
  reset(); seedVoucher();
  for (const token of ['', 'abc', '0'.repeat(24), 'ZZZZ'.repeat(6), '$ne', 'a'.repeat(300)]) { const r = await call('GET /gift-vouchers/pay/:token', { params: { token } }); assert.equal(r.status, 404, token); assert.equal(r.rendered.view, '404'); assert.equal(r.headers['cache-control'], 'no-store'); }
});

test('the payment reference is saved, the owner is told, and the page says it is being checked', async () => {
  reset(); process.env.NOTIFY_EMAIL = 'owner@example.com'; const v = seedVoucher({ amount: 2000 });
  const r = await call('POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: 'utr 4123 4567 8901' } });
  assert.equal(r.rendered.view, 'gift-voucher-pay'); assert.equal(r.status, 200);
  assert.equal(body(r).success, 'Thank you! We are checking your payment. This usually takes a few hours. Your voucher code will be e-mailed to you as soon as it is confirmed.'); assert.equal(body(r).voucher.status, 'payment_submitted'); assert.equal(body(r).voucher.utr, 'UTR412345678901'); assert.equal(body(r).pay, null);
  assert.equal(col()[0].status, 'payment_submitted'); assert.equal(col()[0].utr_lock, 'UTR412345678901');
  assert.equal(mail.length, 1); assert.equal(mail[0].to, 'owner@example.com'); assert.equal(mail[0].subject, 'Gift voucher payment to check - ₹2,000'); assert.ok(mail[0].html.includes('UTR412345678901'));
});

test('no e-mail to the owner is needed for the buyer to go on, and a failing mailer never stops them', async () => {
  reset(); const v = seedVoucher();
  assert.equal((await call('POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: 'UTR12345678' } })).status, 200);
  assert.equal(mail.length, 0, 'NOTIFY_EMAIL is not set');
  reset(); process.env.NOTIFY_EMAIL = 'owner@example.com'; const w = seedVoucher();
  const real = mailer.sendMail; mailer.sendMail = async () => { throw new Error('mail is down'); };
  const quiet = console.error; console.error = () => {};
  try { const r = await call('POST /gift-vouchers/pay/:token', { params: { token: w.token }, body: { utr: 'UTR12345678' } }); assert.equal(r.status, 200); assert.equal(col()[0].status, 'payment_submitted'); }
  finally { mailer.sendMail = real; console.error = quiet; }
});

test('a wrong reference, a used reference, a second try and an unknown link each get a plain answer', async () => {
  reset(); const v = seedVoucher(); const w = seedVoucher({ amount: 500 });
  let r = await call('POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: '123' } });
  assert.equal(r.status, 400); assert.equal(body(r).error, V.PAY_TEXT.INVALID_UTR); assert.equal(body(r).voucher.status, 'awaiting_payment'); assert.ok(body(r).pay, 'the payment details are still shown');
  r = await call('POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: 'SAMEUTR12345' } }); assert.equal(r.status, 200);
  r = await call('POST /gift-vouchers/pay/:token', { params: { token: w.token }, body: { utr: 'SAMEUTR12345' } });
  assert.equal(r.status, 400); assert.equal(body(r).error, V.PAY_TEXT.DUPLICATE_UTR);
  r = await call('POST /gift-vouchers/pay/:token', { params: { token: v.token }, body: { utr: 'OTHERUTR12345' } });
  assert.equal(r.status, 409); assert.equal(body(r).error, V.PAY_TEXT.NOT_WAITING); assert.equal(col().find((d) => d.token === v.token).utr, 'SAMEUTR12345');
  r = await call('POST /gift-vouchers/pay/:token', { params: { token: '1'.repeat(24) }, body: { utr: 'UTR12345678' } }); assert.equal(r.status, 404);
  for (const odd of [{ $ne: '' }, ['UTR12345678'], 12345678, undefined]) { const x = await call('POST /gift-vouchers/pay/:token', { params: { token: w.token }, body: { utr: odd } }); assert.equal(x.status, 400, JSON.stringify(odd)); }
});

test('after the owner marks it paid the buyer sees the code; once used it is no longer shown', async () => {
  reset(); const v = live({ amount: 2000, message: 'Enjoy!' });
  let r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(body(r).voucher.code, 'GV-ABCD-EFGH-JKMN'); assert.equal(body(r).voucher.expires_day, '18 Dec 2099'); assert.equal(body(r).pay, null);
  mongo.seed('gift_vouchers', [Object.assign({}, v, { status: 'redeemed' })]);
  r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(body(r).voucher.code, ''); assert.equal(body(r).voucher.expires_day, '');
  mongo.seed('gift_vouchers', [Object.assign({}, v, { status: 'void' })]);
  r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } }); assert.equal(body(r).voucher.code, '');
});

test('a payment the owner could not find is shown to the buyer so they can send the reference again', async () => {
  reset(); const v = seedVoucher({ last_reject_note: 'The amount was different' });
  const r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(body(r).voucher.reject_note, 'The amount was different');
  const page = drawPage('views/gift-voucher-pay.ejs', body(r));
  assert.match(page, /We could not find your payment\.<\/b> The amount was different Please check the reference number and send it again\./);
  assert.ok(page.includes('name="utr"'), 'the box to type the reference is there again');
});

// ---------------------------------------------------------------- using a code
test('using a code needs a signed-in customer; a visitor is sent to log in and brought back', async () => {
  reset();
  const r = await call('GET /gift-vouchers/redeem', {});
  assert.equal(r.redirected, '/account/login?next=' + encodeURIComponent('/gift-vouchers/redeem'));
  const p = await call('POST /gift-vouchers/redeem', { body: { code: 'GV-ABCD-EFGH-JKMN' } });
  assert.match(String(p.redirected), /^\/account\/login/);
});

test('the page for using a code opens for a signed-in customer and is kept private', async () => {
  reset();
  const r = await call('GET /gift-vouchers/redeem', { session: user });
  assert.equal(r.rendered.view, 'gift-voucher-redeem'); assert.equal(r.status, 200); assert.equal(body(r).success, null); assert.equal(body(r).error, null);
  assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(body(r).noindexPage, true);
});

test('a good code adds the amount to the wallet and the page says how much is there now', async () => {
  reset(); live({ amount: 2000 });
  const r = await call('POST /gift-vouchers/redeem', { session: user, body: { code: ' gv abcd-efgh jkmn ' } });
  assert.equal(r.status, 200); assert.equal(body(r).success, true); assert.equal(body(r).amount, 2000); assert.equal(body(r).balance, 2050);
  assert.equal(mongo.all('customers')[0].wallet_balance, 2050); assert.equal(col()[0].status, 'redeemed'); assert.equal(col()[0].redeemed_by, CUSTOMER);
  const page = drawPage('views/gift-voucher-redeem.ejs', body(r));
  assert.match(page, /✓ ₹2,000 was added to your wallet\./); assert.match(page, /Your wallet balance is now <b>₹2,050<\/b>/); assert.match(page, /tick "Use my wallet balance" at checkout/); assert.ok(!page.includes('name="code"'), 'no box once it worked');
});

test('a code cannot be used twice, even by another customer', async () => {
  reset(); live({ amount: 2000 });
  mongo.seed('customers', mongo.all('customers').concat([{ _id: 'aaaaaaaaaaaaaaaaaaaaaaa2', name: 'Ravi', wallet_balance: 0 }]));
  assert.equal((await call('POST /gift-vouchers/redeem', { session: user, body: { code: 'GV-ABCD-EFGH-JKMN' } })).status, 200);
  const again = await call('POST /gift-vouchers/redeem', { session: { customerId: 'aaaaaaaaaaaaaaaaaaaaaaa2' }, body: { code: 'GV-ABCD-EFGH-JKMN' } });
  assert.equal(again.status, 400); assert.equal(body(again).error, V.REDEEM_TEXT.USED);
  assert.equal(mongo.all('customers').find((c) => c._id === 'aaaaaaaaaaaaaaaaaaaaaaa2').wallet_balance, 0); assert.equal(mongo.all('customers')[0].wallet_balance, 2050);
});

test('every reason a code is refused is told in plain words, and the typed code is kept (cleaned)', async () => {
  reset(); live({ code: 'GV-USED-USED-USED', code_key: 'GVUSEDUSEDUSED', status: 'redeemed' }); live({ code: 'GV-EXPD-EXPD-EXPD', code_key: 'GVEXPDEXPDEXPD', expires_at: '2020-01-01T00:00:00.000Z' }); live({ code: 'GV-CANC-CANC-CANC', code_key: 'GVCANCCANCCANC', status: 'void' });
  const tries = [['GV-NOPE-NOPE-NOPE', 'NOT_FOUND'], ['hello', 'NOT_FOUND'], ['', 'NOT_FOUND'], ['GV-USED-USED-USED', 'USED'], ['GV-EXPD-EXPD-EXPD', 'EXPIRED'], ['GV-CANC-CANC-CANC', 'VOID']];
  for (const [code, reason] of tries) {
    const r = await call('POST /gift-vouchers/redeem', { session: user, body: { code } });
    assert.equal(r.status, 400, code); assert.equal(body(r).error, V.REDEEM_TEXT[reason], code); assert.equal(body(r).success, null);
  }
  assert.equal(mongo.all('customers')[0].wallet_balance, 50, 'no money moved');
  const r = await call('POST /gift-vouchers/redeem', { session: user, body: { code: 'bad <script>alert(1)</script> code' } });
  assert.ok(!body(r).typedCode.includes('<') && !body(r).typedCode.includes('>') && body(r).typedCode.length <= 20);
  const odd = await call('POST /gift-vouchers/redeem', { session: user, body: { code: { $ne: '' } } }); assert.equal(odd.status, 400); assert.equal(body(odd).error, V.REDEEM_TEXT.NOT_FOUND);
});

// ---------------------------------------------------------------- the owner's page
test('the owner\'s page is for the signed-in owner only', async () => {
  reset(false); const v = seedVoucher({ status: 'payment_submitted' });
  for (const key of ['GET /admin/vouchers', 'POST /admin/vouchers/switch', 'POST /admin/vouchers/:id/paid', 'POST /admin/vouchers/:id/resend', 'POST /admin/vouchers/:id/not-received', 'POST /admin/vouchers/:id/void']) {
    const r = await call(key, { params: { id: v._id }, body: { on: '1', note: 'x' } });
    assert.match(String(r.redirected), /\/admin\/login/, key);
  }
  assert.equal(await setting(), undefined, 'the switch was not touched by a visitor'); assert.equal(col()[0].status, 'payment_submitted', 'no voucher was changed by a visitor'); assert.equal(mail.length, 0);
});

test('the list: payments to check first, then unpaid, ready, used, cancelled; counts for the chips; the switch state', async () => {
  reset();
  seedVoucher({ status: 'void', created_at: '2026-12-18T06:00:00.000Z' }); seedVoucher({ status: 'redeemed', created_at: '2026-12-18T05:30:00.000Z' }); live({ created_at: '2026-12-18T05:00:00.000Z' });
  seedVoucher({ status: 'awaiting_payment', created_at: '2026-12-18T04:00:00.000Z' }); seedVoucher({ status: 'payment_submitted', utr: 'U1', created_at: '2026-12-18T02:00:00.000Z' }); seedVoucher({ status: 'payment_submitted', utr: 'U2', created_at: '2026-12-18T03:00:00.000Z' });
  const r = await call('GET /admin/vouchers', { session: ADMIN });
  assert.equal(r.rendered.view, 'admin/vouchers'); const d = body(r);
  assert.deepEqual(d.vouchers.map((v) => v.status), ['payment_submitted', 'payment_submitted', 'awaiting_payment', 'active', 'redeemed', 'void'], 'grouped by what needs the owner first, not by time');
  assert.deepEqual(d.vouchers.slice(0, 2).map((v) => v.utr), ['U2', 'U1'], 'newest first inside a group');
  assert.deepEqual(d.counts, { check: 2, unpaid: 1, active: 1, used: 1, cancelled: 1 });
  assert.equal(d.show, 'all'); assert.equal(d.enabled, true); assert.equal(d.siteUrlSet, true); assert.equal(d.active, 'vouchers');
  assert.deepEqual(d.vouchers.map((v) => v.label), ['Payment to check', 'Payment to check', 'Not paid yet', 'Ready', 'Used', 'Cancelled']);
  assert.deepEqual(d.vouchers.map((v) => v.badge), ['badge-new', 'badge-new', 'badge-new', 'badge-ok', 'badge-ok', 'badge-new']);
  assert.deepEqual(d.vouchers.map((v) => v.step), [V.nextStep({ status: 'payment_submitted' }), V.nextStep({ status: 'payment_submitted' }), V.nextStep({ status: 'awaiting_payment' }), V.nextStep({ status: 'active', expires_at: '2099-12-18T10:00:00.000Z' }), V.nextStep({ status: 'redeemed' }), 'Cancelled.']);
});

test('the list: a chip shows one kind only; an odd value shows all', async () => {
  reset(); seedVoucher({ status: 'payment_submitted' }); seedVoucher({ status: 'void' }); live();
  const show = async (s) => body(await call('GET /admin/vouchers', { session: ADMIN, query: { show: s } }));
  assert.deepEqual((await show('check')).vouchers.map((v) => v.status), ['payment_submitted']);
  assert.deepEqual((await show('cancelled')).vouchers.map((v) => v.status), ['void']);
  assert.deepEqual((await show('active')).vouchers.map((v) => v.status), ['active']);
  assert.equal((await show('used')).vouchers.length, 0); assert.equal((await show('unpaid')).vouchers.length, 0);
  for (const odd of ['nonsense', '__proto__', 'constructor', ['check'], { a: 1 }, undefined]) { const d = await show(odd); assert.equal(d.show, 'all', JSON.stringify(odd)); assert.equal(d.vouchers.length, 3); }
});

test('the list marks a ready voucher whose e-mail did not go, a used one with no wallet note, and an expired one', async () => {
  reset();
  live({ emails: { buyer: 'failed', recipient: 'none' } }); live({ code_key: 'GVAAAAAAAAAAAA', code: 'GV-AAAA-AAAA-AAAA', emails: { buyer: 'sent', recipient: 'none' }, expires_at: '2020-01-01T00:00:00.000Z' });
  seedVoucher({ status: 'redeemed', emails: { buyer: 'failed', recipient: 'none' } }); seedVoucher({ status: 'redeemed', credited_at: '2026-12-18T11:00:00.000Z' });
  seedVoucher({ status: 'awaiting_payment' }); seedVoucher({ status: 'void' });
  const d = body(await call('GET /admin/vouchers', { session: ADMIN }));
  const by = (f) => d.vouchers.filter(f);
  assert.deepEqual(by((v) => v.emailProblem).map((v) => v.status), ['active'], 'only a ready voucher can have an e-mail problem');
  assert.deepEqual(by((v) => v.expired).map((v) => v.code), ['GV-AAAA-AAAA-AAAA']); assert.deepEqual(by((v) => v.stuck).map((v) => v.status), ['redeemed']);
  assert.equal(by((v) => v.stuck)[0].credited_at, undefined);
});

test('the owner page: OFF when never switched on; a long notice is cut; only warn=1 warns', async () => {
  reset(false);
  const r = await call('GET /admin/vouchers', { session: ADMIN, query: { notice: 'x'.repeat(1000), warn: '0' } });
  assert.equal(body(r).enabled, false); assert.equal(body(r).notice.length, 400); assert.equal(body(r).noticeWarn, false);
  assert.equal(body(await call('GET /admin/vouchers', { session: ADMIN, query: { notice: 'a', warn: '1' } })).noticeWarn, true);
  assert.equal(body(await call('GET /admin/vouchers', { session: ADMIN, query: {} })).notice, '');
  assert.equal(body(await call('GET /admin/vouchers', { session: ADMIN, query: { notice: ['a', 'b'] } })).notice, 'a,b'.slice(0, 400), 'a list is turned into text, never an error');
});

test('the switch turns the whole feature on or off and is noted in the activity log', async () => {
  reset(false);
  let r = await call('POST /admin/vouchers/switch', { session: ADMIN, body: { on: '1' } });
  assert.match(decodeURIComponent(r.redirected), /^\/admin\/vouchers\?notice=Gift vouchers are now ON/);
  assert.equal(await setting(), 'on'); assert.equal((await call('GET /gift-vouchers')).status, 200);
  r = await call('POST /admin/vouchers/switch', { session: ADMIN, body: { on: '0' } });
  assert.match(decodeURIComponent(r.redirected), /now OFF/); assert.equal(await setting(), 'off'); assert.equal((await call('GET /gift-vouchers')).status, 404);
  await call('POST /admin/vouchers/switch', { session: ADMIN, body: { on: 'maybe' } }); assert.equal(await setting(), 'off', 'anything but the exact 1 means off');
  const log = mongo.all('audit_log').filter((a) => a.action === 'vouchers.switch'); assert.equal(log.length, 3);
  assert.deepEqual(log.map((a) => a.details.on), [true, false, false]); assert.equal(log[0].actor, 'kishor'); assert.equal(log[0].entity_id, 'gift_vouchers');
});

test('payment received: the voucher gets its code and the e-mail goes to the buyer; the notice says so', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted', utr: 'UTR12345678', utr_lock: 'UTR12345678', amount: 2000 });
  const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: { note: 'checked HDFC' } });
  const d = col()[0];
  assert.equal(d.status, 'active'); assert.match(d.code, /^GV-/); assert.equal(d.paid_by, 'kishor'); assert.equal(d.paid_note, 'checked HDFC');
  assert.equal(mail.length, 1); assert.equal(mail[0].to, 'meera@example.com'); assert.equal(mail[0].subject, 'Your gift voucher is ready - KKA'); assert.ok(mail[0].html.includes(d.code) && mail[0].html.includes('₹2,000'));
  assert.ok(mail[0].html.includes('href="https://shop.test/gift-vouchers/redeem"'));
  const notice = decodeURIComponent(r.redirected);
  assert.ok(notice.includes('₹2,000 voucher is ready (' + d.code + ')') && notice.includes('The code was e-mailed to the buyer.') && !/warn=1/.test(notice));
  assert.deepEqual(d.emails, { buyer: 'sent', recipient: 'none' }); assert.ok(d.emailed_at);
  assert.equal(mongo.all('audit_log').filter((a) => a.action === 'vouchers.paid').length, 1);
});

test('payment received: the person it is for gets their own e-mail when the buyer asked for that', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted', recipient_name: 'Ravi', recipient_email: 'ravi@example.com', send_to_recipient: true, message: 'Enjoy!' });
  const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
  assert.deepEqual(mail.map((m) => m.to), ['meera@example.com', 'ravi@example.com']);
  assert.equal(mail[1].subject, 'Meera Rao sent you a gift voucher - KKA'); assert.ok(mail[1].html.includes('Enjoy!') && mail[1].html.includes(col()[0].code));
  assert.match(decodeURIComponent(r.redirected), /e-mailed to the buyer and to the person it is for\./); assert.deepEqual(col()[0].emails, { buyer: 'sent', recipient: 'sent' });
  reset(); const w = seedVoucher({ status: 'payment_submitted', recipient_name: 'Ravi', recipient_email: 'ravi@example.com', send_to_recipient: false });
  await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: w._id }, body: {} });
  assert.deepEqual(mail.map((m) => m.to), ['meera@example.com'], 'not asked for, so not sent');
});

test('payment received: if the e-mail does not go the voucher is still ready, the owner is told, and the buyer can see the code on their page', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted' });
  const real = mailer.sendMail; mailer.sendMail = async () => ({ error: 'smtp down' });
  const quiet = console.error; console.error = () => {};
  try {
    const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
    assert.equal(col()[0].status, 'active'); assert.deepEqual(col()[0].emails, { buyer: 'failed', recipient: 'none' });
    const notice = decodeURIComponent(r.redirected);
    assert.ok(notice.includes('the e-mail to the buyer did not go (it failed)') && notice.includes('Send e-mail again') && notice.includes('&warn=1'));
    const page = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } }); assert.equal(body(page).voucher.code, col()[0].code);
    mailer.sendMail = async () => ({ skipped: true });
    const w = seedVoucher({ status: 'payment_submitted' });
    const r2 = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: w._id }, body: {} });
    assert.ok(decodeURIComponent(r2.redirected).includes('(e-mail is not set up)'));
    mailer.sendMail = async () => { throw new Error('boom'); };
    const x = seedVoucher({ status: 'payment_submitted', recipient_email: 'r@x.com', send_to_recipient: true });
    const r3 = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: x._id }, body: {} });
    assert.equal(col().find((d) => d._id === x._id).status, 'active'); assert.deepEqual(col().find((d) => d._id === x._id).emails, { buyer: 'failed', recipient: 'failed' }); assert.ok(r3.redirected);
  } finally { mailer.sendMail = real; console.error = quiet; }
});

test('payment received twice makes one code and one e-mail', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted' });
  await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
  const code = col()[0].code;
  const second = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
  assert.match(decodeURIComponent(second.redirected), /already marked as paid\. Nothing was changed\./); assert.match(second.redirected, /warn=1/);
  assert.equal(col()[0].code, code); assert.equal(mail.length, 1);
});

test('payment received: a voucher that is not there, or a damaged link, is told plainly', async () => {
  reset();
  for (const id of ['bbbbbbbbbbbbbbbbbbbb9999', 'junk', '', 'x'.repeat(30), '$ne']) {
    const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id }, body: {} });
    assert.match(decodeURIComponent(r.redirected), /That voucher was not found\./, id); assert.match(r.redirected, /warn=1/);
  }
  assert.equal(mail.length, 0);
});

test('send e-mail again: only for a ready voucher', async () => {
  reset(); const v = live({ emails: { buyer: 'failed', recipient: 'none' } }); const w = seedVoucher({ status: 'payment_submitted' });
  const r = await call('POST /admin/vouchers/:id/resend', { session: ADMIN, params: { id: v._id }, body: {} });
  assert.equal(mail.length, 1); assert.ok(mail[0].html.includes('GV-ABCD-EFGH-JKMN')); assert.match(decodeURIComponent(r.redirected), /The code was e-mailed to the buyer\./); assert.deepEqual(col()[0].emails, { buyer: 'sent', recipient: 'none' });
  const no = await call('POST /admin/vouchers/:id/resend', { session: ADMIN, params: { id: w._id }, body: {} });
  assert.match(decodeURIComponent(no.redirected), /Only a voucher that is ready can be e-mailed again\./); assert.equal(mail.length, 1);
  assert.match(decodeURIComponent((await call('POST /admin/vouchers/:id/resend', { session: ADMIN, params: { id: 'nope' }, body: {} })).redirected), /not found/);
});

test('payment not found: needs a reason, goes back to waiting, and the buyer sees the reason', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted', utr: 'WRONGUTR1234', utr_lock: 'WRONGUTR1234' });
  const none = await call('POST /admin/vouchers/:id/not-received', { session: ADMIN, params: { id: v._id }, body: { note: '  ' } });
  assert.match(decodeURIComponent(none.redirected), /Please write what the buyer should check/); assert.equal(col()[0].status, 'payment_submitted');
  const r = await call('POST /admin/vouchers/:id/not-received', { session: ADMIN, params: { id: v._id }, body: { note: 'Amount was ₹900' } });
  assert.match(decodeURIComponent(r.redirected), /The buyer will see that the payment was not found/); assert.equal(col()[0].status, 'awaiting_payment'); assert.equal('utr_lock' in col()[0], false);
  assert.equal(body(await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } })).voucher.reject_note, 'Amount was ₹900');
  const again = await call('POST /admin/vouchers/:id/not-received', { session: ADMIN, params: { id: v._id }, body: { note: 'x' } });
  assert.match(decodeURIComponent(again.redirected), /not waiting for a payment check any more/);
  const lost = await call('POST /admin/vouchers/:id/not-received', { session: ADMIN, params: { id: 'bbbbbbbbbbbbbbbbbbbb9999' }, body: { note: 'x' } });
  assert.match(decodeURIComponent(lost.redirected), /That voucher was not found\./); assert.match(lost.redirected, /warn=1/);
});

test('cancel: needs a reason, works before use, never after', async () => {
  reset(); const a = live(); const u = seedVoucher({ status: 'redeemed', code_key: 'GVUSEDUSEDUSED', code: 'GV-USED-USED-USED' });
  const none = await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: a._id }, body: {} });
  assert.match(decodeURIComponent(none.redirected), /Please write why you are cancelling this voucher\./); assert.equal(col()[0].status, 'active');
  const r = await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: a._id }, body: { note: 'Refunded' } });
  assert.match(decodeURIComponent(r.redirected), /The voucher was cancelled\. If the buyer paid, please refund them yourself\./); assert.equal(col()[0].status, 'void'); assert.equal(col()[0].void_reason, 'Refunded');
  const used = await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: u._id }, body: { note: 'oops' } });
  assert.match(decodeURIComponent(used.redirected), /can no longer be cancelled/); assert.equal(col()[1].status, 'redeemed');
  const lost = await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: 'bbbbbbbbbbbbbbbbbbbb9999' }, body: { note: 'x' } });
  assert.match(decodeURIComponent(lost.redirected), /That voucher was not found\./); assert.match(lost.redirected, /warn=1/);
  const noMoney = await call('POST /gift-vouchers/redeem', { session: user, body: { code: 'GV-ABCD-EFGH-JKMN' } });
  assert.equal(body(noMoney).error, V.REDEEM_TEXT.VOID); assert.equal(mongo.all('customers')[0].wallet_balance, 50);
});

// ---------------------------------------------------------------- the whole story, end to end
test('the whole story: ask, pay, check, e-mail, use, and it cannot be used again', async () => {
  reset(); process.env.NOTIFY_EMAIL = 'owner@example.com';
  const ask = await call('POST /gift-vouchers', { body: Object.assign({}, GOOD, { amount: 'other', custom_amount: '3000', recipient_name: 'Ravi', recipient_email: 'ravi@example.com', send_to_recipient: '1', message: 'Happy birthday' }) });
  const token = ask.redirected.split('/').pop();
  await call('POST /gift-vouchers/pay/:token', { params: { token }, body: { utr: 'UTR998877665544' } });
  assert.equal(mail.length, 1, 'the owner was told');
  const id = String(col()[0]._id).length === 24 ? col()[0]._id : null;
  mongo.seed('gift_vouchers', col().map((d) => Object.assign({}, d, { _id: 'cccccccccccccccccccc0001' })));
  await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: 'cccccccccccccccccccc0001' }, body: {} });
  const code = col()[0].code;
  assert.deepEqual(mail.slice(1).map((m) => m.to), ['meera@example.com', 'ravi@example.com']);
  const used = await call('POST /gift-vouchers/redeem', { session: user, body: { code } });
  assert.equal(body(used).amount, 3000); assert.equal(body(used).balance, 3050); assert.equal(mongo.all('customers')[0].wallet_balance, 3050);
  const twice = await call('POST /gift-vouchers/redeem', { session: user, body: { code } });
  assert.equal(body(twice).error, V.REDEEM_TEXT.USED); assert.equal(mongo.all('customers')[0].wallet_balance, 3050);
  assert.equal(id === null || id.length === 24, true);
  const history = col()[0].history.map((h) => h.action);
  assert.deepEqual(history.filter((a) => ['requested', 'payment-submitted', 'paid', 'emailed', 'redeemed'].includes(a)), ['requested', 'payment-submitted', 'paid', 'emailed', 'redeemed']);
});

// ---------------------------------------------------------------- the pages themselves
test('the buy page: amounts, the boxes, the hidden trap, the safe writing of what was typed', () => {
  const page = drawPage('views/gift-vouchers.ejs', { presets: V.PRESETS, min: 500, max: 20000, validDays: 365, messageMax: 300, csrfToken: 'tok123', error: null, typed: {} });
  assert.ok(page.includes('<input type="hidden" name="_csrf" value="tok123">') && page.includes('method="POST" action="/gift-vouchers"'));
  assert.ok(/\.gv-trap \{ position: absolute; left: -9999px;/.test(page) || /\.gv-trap \{ position: absolute; left: -9999px;/.test(read('views/gift-vouchers.ejs')), 'the trap box is moved out of sight');
  assert.ok(/@media \(min-width: 560px\) \{ \.gv-pills \{ grid-template-columns: repeat\(5,/.test(read('views/gift-vouchers.ejs')), 'all five amounts in one row on a laptop');
  for (const n of [500, 1000, 2000, 5000]) assert.ok(page.includes('name="amount" value="' + n + '"'), String(n));
  assert.ok(page.includes('name="amount" value="1000" checked'), '₹1,000 is chosen to start with'); assert.equal((page.match(/<input[^>]* checked/g) || []).length, 1);
  for (const label of ['₹500', '₹1,000', '₹2,000', '₹5,000', 'Other amount (₹500 to ₹20,000)', 'Valid for 12 months']) assert.ok(page.includes(label), label);
  for (const name of ['custom_amount', 'buyer_name', 'buyer_phone', 'buyer_email', 'recipient_name', 'recipient_email', 'send_to_recipient', 'message', 'website']) assert.ok(page.includes('name="' + name + '"'), name);
  assert.ok(/class="gv-trap" aria-hidden="true"/.test(page) && /name="website" tabindex="-1" autocomplete="off"/.test(page), 'the hidden trap box');
  assert.ok(page.includes('maxlength="300"') && page.includes('Continue to payment'));
  assert.ok(/Wallet credit pays for the artwork; any delivery charge is paid separately\./.test(page));
  assert.ok(!page.includes('class="gv-error"'));
});

test('the buy page: a mistake keeps everything typed, shows the message, and writes it all safely', () => {
  const typed = { amount: 'other', custom_amount: '3500', buyer_name: '"><script>x</script>', buyer_email: 'a@b.com', buyer_phone: '98765', recipient_name: 'Ravi', recipient_email: 'r@x.com', message: 'Hi <b>there</b> & "you"', send_to_recipient: '1' };
  const page = drawPage('views/gift-vouchers.ejs', { presets: V.PRESETS, min: 500, max: 20000, validDays: 365, messageMax: 300, csrfToken: 't', error: 'Please type your name.', typed });
  assert.ok(page.includes('<div class="gv-error" role="alert">Please type your name.</div>'));
  assert.ok(page.includes('name="amount" value="other" id="gvOther" checked') && page.includes('value="3500"') && !/name="amount" value="1000" checked/.test(page), 'other amount stays chosen');
  assert.ok(page.includes('name="send_to_recipient" value="1" checked'));
  assert.ok(page.includes('value="a@b.com"') && page.includes('value="98765"') && page.includes('value="Ravi"') && page.includes('value="r@x.com"'), 'every box is filled in again');
  assert.ok(!page.includes('<script>x') && !page.includes('<b>there</b>'), 'nothing typed can run');
  assert.ok(page.includes('&lt;script&gt;x&lt;/script&gt;'));
  const odd = drawPage('views/gift-vouchers.ejs', { presets: V.PRESETS, min: 500, max: 20000, validDays: 365, messageMax: 300, csrfToken: 't', error: null, typed: { amount: '77' } });
  assert.ok(odd.includes('name="amount" value="1000" checked'), 'an amount that is not a pill falls back to ₹1,000');
});

test('the payment page in each state', () => {
  const base = { error: null, success: null, token: '0123456789abcdef01234567', csrfToken: 'tok9', redeemUrl: '/gift-vouchers/redeem', pay: null };
  const voucher = (o) => Object.assign({ status: 'awaiting_payment', amount: 2000, ref: 'V-ABC12', recipient_name: 'Ravi', message: '', send_to_recipient: false, buyer_email_masked: 'me***@example.com', recipient_email_masked: '', code: '', expires_day: '', reject_note: '', utr: '' }, o);
  const pay = { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna', amountMinor: 200000, upiUri: 'upi://pay?pa=kishor%40okhdfcbank&am=2000.00', upiApps: [{ name: 'PhonePe', href: 'phonepe://x' }, { name: 'GPay', href: 'tez://y' }], qrSvg: '<svg id="qr"></svg>', instructions: 'Pay and keep the receipt', note: 'V-ABC12' };
  const wait = drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher(), pay }));
  for (const bit of ['Gift voucher for Ravi', '₹2,000', '<svg id="qr"></svg>', 'kishor@okhdfcbank', 'Kishor Kanna', 'Pay exactly <b>₹2,000</b> to <b>Kishor Kanna</b>', 'Payment note: <b>V-ABC12</b>', 'href="upi://pay?pa=kishor%40okhdfcbank&amp;am=2000.00"', 'Pay ₹2,000 with my UPI app', 'action="/gift-vouchers/pay/0123456789abcdef01234567"', 'name="utr"', 'value="tok9"', 'PhonePe', 'GPay', 'I have paid']) assert.ok(wait.includes(bit), bit);
  assert.ok(!wait.includes('Pay and keep the receipt'), 'the shop\'s order payment sentence ("Order ID", "order page") is not shown to a voucher buyer; this page has its own steps');
  assert.ok(/<p class="gvp-note" id="gvpApps" hidden>/.test(wait) && /\.gvp-wrap \.card-body > p\[hidden\]\s*\{\s*display:\s*none;/.test(read('views/gift-voucher-pay.ejs')), 'the iPhone-only line stays hidden for everybody else');
  assert.ok(!/GV-[A-Z]/.test(wait), 'no code before payment');
  const checking = drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher({ status: 'payment_submitted', utr: 'UTR12345678', send_to_recipient: true, recipient_email_masked: 'ra***@x.com' }) }));
  assert.ok(checking.includes('We are checking your payment.') && checking.includes('UTR12345678') && checking.includes('<b>me***@example.com</b> and to <b>ra***@x.com</b>') && !checking.includes('name="utr"'));
  const ready = drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher({ status: 'active', code: 'GV-ABCD-EFGH-JKMN', expires_day: '18 Dec 2027', message: 'Enjoy <3' }) }));
  assert.ok(ready.includes('GV-ABCD-EFGH-JKMN') && ready.includes('Use it before <b>18 Dec 2027</b>') && ready.includes('Enjoy &lt;3') && ready.includes('href="/gift-vouchers/redeem"') && ready.includes('id="gvpPrint"') && ready.includes('<p class="no-print"><a class="btn btn-gold" href="/gift-vouchers/redeem">Use this voucher now</a>') && ready.includes('tick "Use my wallet balance" at checkout'));
  assert.ok(!ready.includes('name="utr"'));
  assert.ok(drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher({ status: 'redeemed' }) })).includes('This voucher has been used.'));
  assert.ok(drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher({ status: 'void' }) })).includes('This voucher was cancelled.'));
  const msg = drawPage('views/gift-voucher-pay.ejs', Object.assign({}, base, { voucher: voucher(), pay, error: 'Bad <b>ref</b>', success: 'Thanks' }));
  assert.ok(msg.includes('class="gvp-msg err" role="alert">Bad &lt;b&gt;ref&lt;/b&gt;') && msg.includes('class="gvp-msg ok" role="status">Thanks'));
});

test('the page for using a code', () => {
  const base = { error: null, success: null, typedCode: '', amount: 0, balance: null, csrfToken: 'tokR' };
  const form = drawPage('views/gift-voucher-redeem.ejs', base);
  assert.ok(form.includes('action="/gift-vouchers/redeem"') && form.includes('name="code"') && form.includes('value="tokR"') && form.includes('Add to my wallet') && form.includes('GV-XXXX-XXXX-XXXX'));
  const err = drawPage('views/gift-voucher-redeem.ejs', Object.assign({}, base, { error: 'This voucher has already been used.', typedCode: 'GV-AB<' }));
  assert.ok(err.includes('class="gvr-msg err" role="alert">This voucher has already been used.') && err.includes('value="GV-AB&lt;"'));
  const ok = drawPage('views/gift-voucher-redeem.ejs', Object.assign({}, base, { success: true, amount: 1000, balance: null }));
  assert.ok(ok.includes('✓ ₹1,000 was added to your wallet.') && !ok.includes('Your wallet balance is now') && ok.includes('href="/order"'));
});

test('the pages follow the site: light and dark colours, a phone first layout, no inline click handlers', () => {
  for (const f of ['views/gift-vouchers.ejs', 'views/gift-voucher-pay.ejs', 'views/gift-voucher-redeem.ejs']) {
    const v = read(f);
    assert.ok(!/\son(click|change|submit|input|load)=/.test(v), f + ' has no inline handlers'); assert.deepEqual(ejsProblems(v), [], f);
    assert.ok(/<%- include\('partials\/header'\) %>/.test(v) && /<%- include\('partials\/footer'\) %>/.test(v), f);
    assert.ok(/\[data-theme="dark"\]/.test(v), f + ' has dark colours for its message boxes');
    const css = v.slice(v.indexOf('<style>'), v.indexOf('</style>'));
    if (f.includes('redeem')) assert.ok(/class="card track-card/.test(v) && /class="btn btn-gold"/.test(v) && /class="form-group"/.test(v), f + ' uses the site\'s own cards, buttons and form boxes (they follow light and dark)');
    else assert.ok(/var\(--text-primary/.test(css) && /var\(--border/.test(css) && /var\(--bg-/.test(css), f + ' uses the site colours');
    assert.equal((v.match(/<%-/g) || []).length, f.includes('pay') ? 3 : 2, f + ' writes raw only the header, footer' + (f.includes('pay') ? ' and the QR picture' : ''));
  }
  assert.ok(/grid-template-columns: minmax\(0, 1fr\);[^}]*\}/.test(read('views/gift-vouchers.ejs')) && /@media \(min-width: 560px\)/.test(read('views/gift-vouchers.ejs')), 'one column on a phone, more on a laptop');
});

test('the owner\'s page: every state shows the right buttons, each one asks first', () => {
  const row = (o) => Object.assign({ id: 'bbbbbbbbbbbbbbbbbbbb1001', status: 'awaiting_payment', amount: 1000, buyer_name: 'Meera <b>R</b>', buyer_phone: '9876543210', buyer_email: 'm@x.com', recipient_name: '', recipient_email: '', message: '', send_to_recipient: false, created_at: '2026-12-18T09:00:00.000Z',
    ref: 'V-ABC12', label: 'Not paid yet', badge: 'badge-new', step: 'Waiting for the buyer to pay.', expired: false, emailProblem: false, stuck: false }, o);
  const draw = (vs, extra) => drawPage('views/admin/vouchers.ejs', Object.assign({ vouchers: vs, show: 'all', counts: { check: 1, unpaid: 1, active: 1, used: 1, cancelled: 1 }, enabled: true, siteUrlSet: true, inr: V.inr, notice: '', noticeWarn: false }, extra || {}));
  const forms = (html) => (html.match(/<form [^>]*action="[^"]+"/g) || []).map((f) => /action="([^"]+)"/.exec(f)[1]);
  const unpaid = draw([row()]);
  assert.deepEqual(forms(unpaid).filter((a) => a !== '/admin/vouchers/switch'), ['/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/paid', '/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/void']);
  const check = draw([row({ status: 'payment_submitted', label: 'Payment to check', utr: 'UTR12345678' })]);
  assert.deepEqual(forms(check).filter((a) => a !== '/admin/vouchers/switch'), ['/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/paid', '/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/not-received', '/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/void']);
  assert.ok(check.includes('UTR: <b>UTR12345678</b>') && check.includes('Payment received - send voucher') && check.includes('Payment not found') && check.includes('Cancel voucher'));
  const ready = draw([row({ status: 'active', label: 'Ready', badge: 'badge-ok', code: 'GV-ABCD-EFGH-JKMN', expires_at: '2099-12-18T10:00:00.000Z', emailProblem: true })]);
  assert.deepEqual(forms(ready).filter((a) => a !== '/admin/vouchers/switch'), ['/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/resend', '/admin/vouchers/bbbbbbbbbbbbbbbbbbbb1001/void']);
  assert.ok(ready.includes('GV-ABCD-EFGH-JKMN') && ready.includes('E-mail did not go') && !ready.includes('(expired)'));
  assert.ok(draw([row({ status: 'active', code: 'GV-A', expires_at: '2020-01-01T00:00:00.000Z', expired: true })]).includes('(expired)'));
  const done = draw([row({ status: 'redeemed', label: 'Used', stuck: true }), row({ status: 'void', label: 'Cancelled', void_reason: 'Refunded <i>' })]);
  assert.deepEqual(forms(done).filter((a) => a !== '/admin/vouchers/switch'), [], 'a used or cancelled voucher has no buttons');
  assert.ok(done.includes('Check wallet') && done.includes('Reason: Refunded &lt;i&gt;'));
  assert.ok(unpaid.includes('Meera &lt;b&gt;R&lt;/b&gt;'), 'names are written safely');
  for (const html of [unpaid, check, ready]) assert.ok(/<form [^>]*data-confirm="[^"]+"/.test(html) && (html.match(/<form /g) || []).length === (html.match(/data-confirm=/g) || []).length, 'every button asks first');
  assert.ok(draw([]).includes('No vouchers here yet.'));
  assert.ok(/name="note" maxlength="200" required placeholder="What should they check\?"/.test(check) && /name="note" maxlength="200" required placeholder="Why cancel\?"/.test(check), 'a reason must be written');
  assert.ok(/name="note" maxlength="200" placeholder="Note \(optional\)"/.test(check) && !/Note \(optional\)"[^>]*required/.test(check), 'the paid note is optional');
  assert.ok(draw([row({ status: 'redeemed', stuck: true })]).includes('Check wallet') && !draw([row({ status: 'redeemed', stuck: false })]).includes('Check wallet'), 'the wallet badge only for a voucher that needs a look');
  assert.ok(draw([row({ status: 'active', code: 'GV-A', emailProblem: false })]).indexOf('E-mail did not go') === -1);
  assert.ok(draw([row({ status: 'awaiting_payment', last_reject_note: 'Wrong amount' })]).includes('Last note to buyer: Wrong amount'));
});

test('the owner\'s page: the switch, the chips, the notice and the website-address warning', () => {
  const draw = (extra) => drawPage('views/admin/vouchers.ejs', Object.assign({ vouchers: [], show: 'all', counts: { check: 3, unpaid: 0, active: 0, used: 0, cancelled: 0 }, enabled: true, siteUrlSet: true, inr: V.inr, notice: '', noticeWarn: false }, extra || {}));
  const on = draw();
  assert.ok(on.includes('Gift vouchers on your website: ON') && on.includes('name="on" value="0"') && on.includes('Turn OFF') && on.includes('Turn gift vouchers OFF?'));
  const off = draw({ enabled: false });
  assert.ok(off.includes('Gift vouchers on your website: OFF') && off.includes('name="on" value="1"') && off.includes('Turn ON') && off.includes('Turn gift vouchers ON?'));
  assert.ok(on.includes('Payment to check <b>3</b>') && /class="chip on" href="\/admin\/vouchers">All/.test(on));
  assert.ok(/class="chip on" href="\/admin\/vouchers\?show=check">/.test(draw({ show: 'check' })));
  assert.ok(draw({ notice: 'Done <b>1</b>' }).includes('class="alert alert-success" style="margin-bottom:12px;">Done &lt;b&gt;1&lt;/b&gt;') && draw({ notice: 'Oops', noticeWarn: true }).includes('class="alert alert-error"'));
  assert.ok(draw({ siteUrlSet: false }).includes('SITE_URL') && !on.includes('SITE_URL'));
  const src = read('views/admin/vouchers.ejs');
  assert.ok(/href="\/public\/css\/admin\.css\?v=5"/.test(src) && /src="\/public\/js\/admin-theme\.js\?v=1"/.test(src));
  assert.ok(!/\sonclick=/.test(src) && !/<%-/.test(src.replace(/<%- include\('partials\/(sidebar|page-help)'\) %>/g, '')));
  assert.deepEqual(ejsProblems(src), []);
});


// ---------------------------------------------------------------- found by breaking the pages on purpose
test('the buyer\'s page data: each detail appears only in the state where it belongs', async () => {
  reset();
  const base = { recipient_name: 'Ravi', recipient_email: 'ravi@example.com', send_to_recipient: true, last_reject_note: 'Old note', utr: 'UTR12345678' };
  const get = async (status, extra) => { const v = seedVoucher(Object.assign({ status }, base, extra || {})); return body(await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } })).voucher; };
  const waiting = await get('awaiting_payment');
  assert.deepEqual([waiting.reject_note, waiting.utr, waiting.code], ['Old note', '', '']);
  const checking = await get('payment_submitted');
  assert.deepEqual([checking.reject_note, checking.utr, checking.code], ['', 'UTR12345678', ''], 'an old "payment not found" note is not shown once a new reference was sent');
  const ready = await get('active', { code: 'GV-ABCD-EFGH-JKMN', code_key: 'GVABCDEFGHJKMN', expires_at: '2099-12-18T10:00:00.000Z' });
  assert.deepEqual([ready.reject_note, ready.utr, ready.code], ['', '', 'GV-ABCD-EFGH-JKMN']);
  const used = await get('redeemed', { code: 'GV-ABCD-EFGH-JKMN' });
  assert.deepEqual([used.reject_note, used.utr, used.code, used.expires_day], ['', '', '', '']);
  for (const x of [waiting, checking, ready, used]) {
    assert.ok(x.recipient_email_masked.includes('*') && !x.recipient_email_masked.includes('ravi@') && x.recipient_email_masked.endsWith('@example.com'), 'the e-mail of the person it is for is hidden');
    assert.ok(x.buyer_email_masked.includes('*') && !x.buyer_email_masked.includes('meera@'));
  }
  assert.equal((await get('awaiting_payment', { recipient_email: '' })).recipient_email_masked, '');
});

test('the QR code carries the exact amount and the payment note; broken QR or payment settings never break the page', async () => {
  reset(); const v = seedVoucher({ amount: 2000 });
  const qr = require('../services/qr'); const cfg = require('../services/paymentconfig');
  const realEncode = qr.encode, realGet = cfg.getConfig;
  const seen = [];
  qr.encode = (text, o) => { seen.push(text); return realEncode(text, o); };
  try {
    const r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
    assert.equal(seen.length, 1); assert.ok(seen[0].startsWith('upi://pay?') && seen[0].includes('am=2000.00') && seen[0].includes('tn=' + v.ref) && seen[0].includes('pa=kishor%40okhdfcbank'), seen[0]);
    assert.ok(body(r).pay.qrSvg.startsWith('<svg'));
    qr.encode = () => { throw new Error('the QR maker broke'); };
    const noQr = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
    assert.equal(noQr.status, 200); assert.equal(body(noQr).pay.qrSvg, ''); assert.ok(body(noQr).pay.upiUri.startsWith('upi://pay?'), 'the UPI id and the link are still there');
    cfg.getConfig = async () => { throw new Error('settings broke'); };
    const noCfg = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
    assert.equal(noCfg.status, 200); assert.equal(body(noCfg).pay, null);
  } finally { qr.encode = realEncode; cfg.getConfig = realGet; }
});

test('your own uploaded QR picture is shown (with a warning to type the amount) when that mode is chosen', async () => {
  reset(); mongo.seed('payment_config', [{ _id: 'upi', value: { upi_id: 'kishor@okhdfcbank', payee_name: 'Kishor Kanna', qr_mode: 'static', qr_url: 'https://res.cloudinary.com/x/qr.png' } }]);
  const v = seedVoucher({ amount: 1500 });
  const r = await call('GET /gift-vouchers/pay/:token', { params: { token: v.token } });
  assert.equal(body(r).pay.qrSvg, ''); assert.equal(body(r).pay.qr_url, 'https://res.cloudinary.com/x/qr.png');
  const page = drawPage('views/gift-voucher-pay.ejs', body(r));
  assert.ok(page.includes('<img src="https://res.cloudinary.com/x/qr.png" alt="UPI QR code for Kishor Kanna">'));
  assert.ok(page.includes('<b>Important:</b> this QR code does not include the amount. After scanning, type exactly ₹1,500 and write ' + v.ref + ' in the note.'));
  assert.ok(page.includes('Or pay using UPI ID') && !page.includes('The amount is already filled in.'));
  assert.ok(/\.gvp-qr img \{ display: block; width: 100%;/.test(read('views/gift-voucher-pay.ejs')));
});

test('using a code always credits the signed-in customer, whatever else the form says', async () => {
  reset(); live({ amount: 2000 });
  mongo.seed('customers', mongo.all('customers').concat([{ _id: 'aaaaaaaaaaaaaaaaaaaaaaa2', name: 'Ravi', wallet_balance: 0 }]));
  const r = await call('POST /gift-vouchers/redeem', { session: user, body: { code: 'GV-ABCD-EFGH-JKMN', customer_id: 'aaaaaaaaaaaaaaaaaaaaaaa2', customerId: 'aaaaaaaaaaaaaaaaaaaaaaa2' } });
  assert.equal(body(r).success, true);
  assert.equal(mongo.all('customers').find((c) => c._id === 'aaaaaaaaaaaaaaaaaaaaaaa2').wallet_balance, 0); assert.equal(mongo.all('customers')[0].wallet_balance, 2050);
  assert.equal(col()[0].redeemed_by, CUSTOMER);
});

test('the e-mail button uses SITE_URL, else the Render address, else there is no button', async () => {
  const run = async (site, render) => {
    reset(); if (site === undefined) delete process.env.SITE_URL; else process.env.SITE_URL = site;
    if (render === undefined) delete process.env.RENDER_EXTERNAL_URL; else process.env.RENDER_EXTERNAL_URL = render;
    const v = seedVoucher({ status: 'payment_submitted' });
    const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
    return { html: mail[0].html, siteUrlSet: body(await call('GET /admin/vouchers', { session: ADMIN })).siteUrlSet, notice: decodeURIComponent(r.redirected) };
  };
  try {
    const a = await run('https://shop.test/', undefined);
    assert.ok(a.html.includes('href="https://shop.test/gift-vouchers/redeem"') && a.siteUrlSet, 'the trailing slash is dropped');
    const b = await run(undefined, 'https://kka.onrender.com');
    assert.ok(b.html.includes('href="https://kka.onrender.com/gift-vouchers/redeem"') && b.siteUrlSet);
    const c = await run(undefined, undefined);
    assert.ok(!c.html.includes('<a href') && !c.siteUrlSet && c.html.includes('GV-'), 'no button, but the code is in the e-mail');
    const d = await run('', 'https://kka.onrender.com');
    assert.ok(d.html.includes('href="https://kka.onrender.com/gift-vouchers/redeem"'), 'an empty SITE_URL falls back to the Render address');
  } finally { process.env.SITE_URL = 'https://shop.test'; delete process.env.RENDER_EXTERNAL_URL; }
});

test('the person it is for is only e-mailed when there is an address and the buyer asked', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted', send_to_recipient: true, recipient_email: '' });
  await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
  assert.deepEqual(mail.map((m) => m.to), ['meera@example.com']); assert.deepEqual(col()[0].emails, { buyer: 'sent', recipient: 'none' });
});

test('if the e-mail to the person it is for fails, the owner is told exactly that', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted', send_to_recipient: true, recipient_email: 'ravi@example.com' });
  const real = mailer.sendMail; let n = 0;
  mailer.sendMail = async (m) => { n += 1; if (m.to === 'ravi@example.com') return { error: 'bounced' }; H.mail.push(m); return { sent: true }; };
  try {
    const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
    const notice = decodeURIComponent(r.redirected);
    assert.ok(notice.includes('The code was e-mailed to the buyer. The e-mail to the person it is for did not go.'), notice);
    assert.ok(!notice.includes('and to the person it is for.')); assert.deepEqual(col()[0].emails, { buyer: 'sent', recipient: 'failed' }); assert.equal(n, 2);
    assert.ok(!/warn=1/.test(r.redirected), 'the buyer got it, so this is not shown as an error');
  } finally { mailer.sendMail = real; }
});

test('sending the e-mail again still works when the note about it cannot be saved, and every owner button is written in the activity log', async () => {
  reset(); const a = live({ emails: { buyer: 'failed', recipient: 'none' } });
  mongo.failNext('gift_vouchers', 'updateOne');
  const quiet = console.error; console.error = () => {};
  try {
    const r = await call('POST /admin/vouchers/:id/resend', { session: ADMIN, params: { id: a._id }, body: {} });
    assert.match(decodeURIComponent(r.redirected), /The code was e-mailed to the buyer\./); assert.equal(mail.length, 1);
  } finally { console.error = quiet; }
  await call('POST /admin/vouchers/:id/resend', { session: ADMIN, params: { id: a._id }, body: {} });
  const w = seedVoucher({ status: 'payment_submitted' }); const x = seedVoucher({ status: 'awaiting_payment', amount: 500 });
  await call('POST /admin/vouchers/:id/not-received', { session: ADMIN, params: { id: w._id }, body: { note: 'wrong amount' } });
  await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: x._id }, body: { note: 'refunded' } });
  const log = (action) => mongo.all('audit_log').filter((e) => e.action === action);
  assert.equal(log('vouchers.resend').length, 2); assert.equal(log('vouchers.resend')[0].entity_id, a._id); assert.equal(log('vouchers.resend')[0].actor, 'kishor');
  assert.equal(log('vouchers.not-received').length, 1); assert.equal(log('vouchers.not-received')[0].entity_id, w._id);
  assert.equal(log('vouchers.void').length, 1); assert.equal(log('vouchers.void')[0].entity_id, x._id); assert.equal(log('vouchers.void')[0].details.amount, 500);
  const none = await call('POST /admin/vouchers/:id/void', { session: ADMIN, params: { id: x._id }, body: { note: 'again' } });
  assert.equal(log('vouchers.void').length, 1, 'a refused cancel is not written down as done'); assert.ok(none.redirected);
});

test('a damaged voucher number never reaches the money rules, and a failed code is told as that', async () => {
  reset(); const v = seedVoucher({ status: 'payment_submitted' });
  const calls = []; const real = { paid: V.markPaid, nr: V.notReceived, vd: V.voidVoucher };
  V.markPaid = async (...a) => { calls.push('paid'); return real.paid(...a); }; V.notReceived = async (...a) => { calls.push('nr'); return real.nr(...a); }; V.voidVoucher = async (...a) => { calls.push('void'); return real.vd(...a); };
  try {
    for (const id of ['junk', '', 'bbbbbbbbbbbbbbbbbbbb1001zz', 'zz' + v._id, v._id.toUpperCase(), '$ne']) {
      for (const k of ['paid', 'not-received', 'void']) { const r = await call('POST /admin/vouchers/:id/' + k, { session: ADMIN, params: { id }, body: { note: 'x' } }); assert.match(decodeURIComponent(r.redirected), /That voucher was not found\./, k + ' ' + id); }
    }
    assert.deepEqual(calls, [], 'nothing was asked of the money rules');
    V.markPaid = async () => ({ ok: false, reason: 'CODE_FAILED' });
    const r = await call('POST /admin/vouchers/:id/paid', { session: ADMIN, params: { id: v._id }, body: {} });
    assert.match(decodeURIComponent(r.redirected), /The code could not be made\. Please try again\./); assert.match(r.redirected, /warn=1/);
  } finally { V.markPaid = real.paid; V.notReceived = real.nr; V.voidVoucher = real.vd; }
});

test('the owner buttons are all behind the admin login AND the form check', () => {
  const src = read('routes/admin/vouchers.js');
  assert.equal((src.match(/app\.post\('\/admin\/vouchers[^']*', requireAdmin, csrfCheck, ah\(/g) || []).length, 5);
  assert.equal((src.match(/app\.post\(/g) || []).length, 5); assert.equal((src.match(/app\.get\('\/admin\/vouchers', requireAdmin, ah\(/g) || []).length, 1);
  const pub = read('routes/vouchers.js');
  assert.ok(/app\.get\('\/gift-vouchers\/redeem', requireCustomer, ah\(/.test(pub) && /app\.post\('\/gift-vouchers\/redeem', requireCustomer, redeemLimiter, ah\(/.test(pub));
});

// ---------------------------------------------------------------- menu, dashboard, footer, rate limits
test('the menu has the page with a badge for payments to check, and the dashboard gets a card', () => {
  const side = read('views/admin/partials/sidebar.ejs');
  assert.ok(/\{ key: 'vouchers', href: '\/admin\/vouchers', icon: '🎫', label: 'Gift Vouchers', hint: '[^']+', badge: 'pendingVouchers' \}/.test(side));
  const core = read('routes/admin/core.js'), data = read('services/dashboard-data.js');
  assert.ok(/db\.count\('gift_vouchers', \{ status: 'payment_submitted' \}\)/.test(core) && /adminBadges = \{[^}]*pendingVouchers/.test(core));
  assert.ok(/safe\(db\.count\('gift_vouchers', \{ status: 'payment_submitted' \}\), 0\)/.test(data) && /extra = \{\s*pendingPayments, pendingVouchers,/.test(data));
  const base = { now: Date.parse('2026-12-18T10:00:00.000Z'), orders: [], ledgerRows: [], statuses: ['Received'], rangeOf: () => null };
  const hot = dashboard.buildDashboard(Object.assign({}, base, { extra: { pendingVouchers: 2 } })).hot.find((c) => c.key === 'vouchers');
  assert.deepEqual([hot.n, hot.title, hot.href], [2, 'Gift voucher payments to check', '/admin/vouchers?show=check']);
  const quiet = dashboard.buildDashboard(Object.assign({}, base, { extra: {} }));
  assert.ok(quiet.quiet.some((c) => c.key === 'vouchers') && !quiet.hot.some((c) => c.key === 'vouchers'));
  assert.ok(/'vouchers': \{ what:/.test(read('views/admin/partials/page-help.ejs')));
});

// The site cuts every paragraph that sits straight inside a card to two lines (".card-body > p" in style.css). On a phone that cut the
// payment steps and the "how to use it" sentences in the middle, so the two pages that sit inside a card must switch the cut off.
test('the payment page and the use-a-voucher page show their sentences in full, not cut to two lines', () => {
  for (const [file, wrap] of [['views/gift-voucher-pay.ejs', 'gvp-wrap'], ['views/gift-voucher-redeem.ejs', 'gvr-wrap']]) {
    const css = read(file).slice(read(file).indexOf('<style>'), read(file).indexOf('</style>'));
    const rule = (css.match(new RegExp('\\.' + wrap + ' \\.card-body > p\\s*\\{[^}]*\\}')) || [''])[0];
    assert.ok(rule, file + ' has a rule for the paragraphs inside its card, as strong as the site rule');
    assert.ok(/-webkit-line-clamp:\s*unset/.test(rule) && /overflow:\s*visible/.test(rule) && /display:\s*block/.test(rule), file);
  }
});

test('the footer shows the link only while vouchers are on', () => {
  const foot = read('views/partials/footer.ejs');
  assert.ok(/<% if \(settings && settings\.gift_vouchers === 'on'\) \{ %><a href="\/gift-vouchers">Gift Vouchers<\/a><% \} %>/.test(foot));
});

test('the dashboard route and menu count a payment waiting to be checked', async () => {
  reset(); seedVoucher({ status: 'payment_submitted' }); seedVoucher({ status: 'payment_submitted' }); seedVoucher();
  assert.equal(await require('../db').count('gift_vouchers', { status: 'payment_submitted' }), 2);
});

test('rate limits guard asking, paying and trying codes; the routes are registered with them', () => {
  const lim = read('services/limiters.js');
  assert.ok(/voucherLimiter = rateLimit\(\{ windowMs: 60 \* 60 \* 1000, max: 12/.test(lim) && /redeemLimiter = rateLimit\(\{ windowMs: 15 \* 60 \* 1000, max: 10/.test(lim));
  const src = read('routes/vouchers.js');
  assert.ok(/app\.post\('\/gift-vouchers', voucherLimiter,/.test(src) && /app\.post\('\/gift-vouchers\/pay\/:token', voucherLimiter,/.test(src) && /app\.post\('\/gift-vouchers\/redeem', requireCustomer, redeemLimiter,/.test(src));
  const srv = read('server.js');
  assert.ok(srv.includes("require('./routes/vouchers')(app);") && srv.includes("require('./routes/admin/vouchers')(app);"));
  const idx = read('db.js');
  for (const ix of ['{ token: 1 }, { unique: true, background: true }', '{ code_key: 1 }, { unique: true, sparse: true, background: true }', '{ utr_lock: 1 }, { unique: true, sparse: true, background: true }']) assert.ok(idx.includes("collection('gift_vouchers').createIndex(" + ix + ')'), ix);
});
