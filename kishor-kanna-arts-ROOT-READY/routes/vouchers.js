// Gift vouchers, customer side (the money rules are in services/vouchers.js).
//   GET/POST /gift-vouchers              the page where a buyer picks an amount and says who it is for
//   GET/POST /gift-vouchers/pay/:token   the buyer's private page: how to pay by UPI, the payment reference, and later the voucher itself
//   GET/POST /gift-vouchers/redeem       a logged-in customer types a code; the amount goes into their wallet
// All of it is off (a normal "page not found") until the owner turns Gift Vouchers on in the admin panel.
const db = require('../db');
const mailer = require('../mailer');
const vouchers = require('../services/vouchers');
const upi = require('../services/upi');
const qr = require('../services/qr');
const paymentConfig = require('../services/paymentconfig');
const trackauth = require('../services/trackauth');
const { ah, requireCustomer } = require('../services/helpers');
const { voucherLimiter, redeemLimiter } = require('../services/limiters');

const enabled = async () => (await db.getSetting('gift_vouchers')) === 'on';
const notFound = (res) => res.status(404).render('404');
const privateHeaders = (res) => res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
const siteBase = () => String(process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');

// What the buyer's page may show about a voucher: never the phone, the payment reference of someone else, or the history.
function publicView(v) {
  return {
    status: v.status, amount: v.amount, ref: v.ref || '', recipient_name: v.recipient_name || '', message: v.message || '', send_to_recipient: !!v.send_to_recipient,
    buyer_email_masked: trackauth.maskEmail(v.buyer_email), recipient_email_masked: v.recipient_email ? trackauth.maskEmail(v.recipient_email) : '',
    code: v.status === vouchers.STATUS.ACTIVE ? v.code : '', expires_day: v.status === vouchers.STATUS.ACTIVE ? vouchers.day(v.expires_at) : '',
    reject_note: v.status === vouchers.STATUS.AWAITING ? (v.last_reject_note || '') : '', utr: v.status === vouchers.STATUS.CHECKING ? (v.utr || '') : ''
  };
}

// The way to pay for this voucher (only while it is waiting for a payment): QR and UPI id with the exact amount and the payment note.
async function payBlock(v) {
  let info = null;
  try { info = upi.publicPaymentInfo(await paymentConfig.getConfig()); } catch (e) { info = null; }
  if (!info) return null;
  const amountMinor = v.amount * 100;
  const upiUri = upi.buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor, orderCode: v.ref });
  const text = upi.paymentQrText(info, amountMinor, v.ref);
  let qrSvg = '';
  try { qrSvg = text ? qr.toSvg(qr.encode(text, { level: 'M' }), { label: 'UPI QR code' }) : ''; } catch (e) { qrSvg = ''; }
  return Object.assign({}, info, { amountMinor, upiUri, upiApps: upi.appLinks(upiUri), qrSvg, note: v.ref });
}

module.exports = function registerVoucherRoutes(app) {
  // ---------------------------------------------------------------- buy
  const showForm = (res, extra) => res.render('gift-vouchers', Object.assign({
    error: null, typed: {}, presets: vouchers.PRESETS, min: vouchers.MIN_AMOUNT, max: vouchers.MAX_AMOUNT, validDays: vouchers.VALID_DAYS, messageMax: vouchers.MESSAGE_MAX, csrfToken: res.locals.csrfToken
  }, extra || {}));

  app.get('/gift-vouchers', ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    showForm(res);
  }));

  app.post('/gift-vouchers', voucherLimiter, ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    if (req.body && req.body.website) return res.redirect(303, '/gift-vouchers');   // a hidden box that only a robot fills in: no answer
    const r = vouchers.validateRequest(req.body);
    if (!r.ok) return res.status(400).render('gift-vouchers', { error: r.error, typed: r.typed, presets: vouchers.PRESETS, min: vouchers.MIN_AMOUNT, max: vouchers.MAX_AMOUNT, validDays: vouchers.VALID_DAYS, messageMax: vouchers.MESSAGE_MAX, csrfToken: res.locals.csrfToken });
    const made = await vouchers.create(r.values);
    res.redirect(303, '/gift-vouchers/pay/' + made.voucher.token);
  }));

  // ---------------------------------------------------------------- pay
  async function showPay(req, res, v, extra) {
    privateHeaders(res);
    const view = publicView(v);
    const pay = v.status === vouchers.STATUS.AWAITING ? await payBlock(v) : null;
    res.render('gift-voucher-pay', Object.assign({ voucher: view, pay, error: null, success: null, token: v.token, noindexPage: true, csrfToken: res.locals.csrfToken, redeemUrl: '/gift-vouchers/redeem' }, extra || {}));
  }

  app.get('/gift-vouchers/pay/:token', ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    const v = await vouchers.byToken(req.params.token);
    if (!v) { privateHeaders(res); return notFound(res); }
    await showPay(req, res, v);
  }));

  app.post('/gift-vouchers/pay/:token', voucherLimiter, ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    const b = req.body || {};
    const v = await vouchers.byToken(req.params.token);
    if (!v) { privateHeaders(res); return notFound(res); }
    const r = await vouchers.submitPayment(req.params.token, typeof b.utr === 'string' ? b.utr : '');
    if (!r.ok) {
      const fresh = r.voucher || v;
      privateHeaders(res);
      return res.status(r.reason === 'NOT_WAITING' ? 409 : 400).render('gift-voucher-pay', { voucher: publicView(fresh), pay: fresh.status === vouchers.STATUS.AWAITING ? await payBlock(fresh) : null,
        error: vouchers.PAY_TEXT[r.reason] || 'Something went wrong. Please try again.', success: null, token: fresh.token, noindexPage: true, csrfToken: res.locals.csrfToken, redeemUrl: '/gift-vouchers/redeem' });
    }
    // Tell the owner there is a payment to check. A failed e-mail never stops the buyer.
    if (process.env.NOTIFY_EMAIL) {
      try { const s = await db.getAllSettings(); const m = vouchers.ownerEmail(r.voucher, s.site_name); await mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: m.subject, html: m.html }); }
      catch (e) { console.error('[vouchers] owner e-mail failed:', e && e.message); }
    }
    await showPay(req, res, r.voucher, { success: 'Thank you! We are checking your payment. This usually takes a few hours. Your voucher code will be e-mailed to you as soon as it is confirmed.' });
  }));

  // ---------------------------------------------------------------- use a code
  const redeemPage = (res, extra, status) => {
    privateHeaders(res);
    res.status(status || 200).render('gift-voucher-redeem', Object.assign({ error: null, success: null, typedCode: '', amount: 0, balance: null, noindexPage: true, csrfToken: res.locals.csrfToken }, extra || {}));
  };

  app.get('/gift-vouchers/redeem', requireCustomer, ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    redeemPage(res);
  }));

  app.post('/gift-vouchers/redeem', requireCustomer, redeemLimiter, ah(async (req, res) => {
    if (!(await enabled())) return notFound(res);
    const typed = req.body && typeof req.body.code === 'string' ? req.body.code.slice(0, 40) : '';
    const r = await vouchers.redeem(typed, req.session.customerId);
    if (!r.ok) return redeemPage(res, { error: vouchers.REDEEM_TEXT[r.reason] || vouchers.REDEEM_TEXT.FAILED, typedCode: typed.replace(/[^A-Za-z0-9 -]/g, '').slice(0, 20) }, 400);
    redeemPage(res, { success: true, amount: r.amount, balance: r.balance });
  }));
};
