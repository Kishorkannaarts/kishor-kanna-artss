// Customer payment page (no account needed): pay by UPI, then submit the UTR + screenshot.
// Access = the unguessable link we email/WhatsApp (?t=token), or Order ID + phone number (same as order tracking).
const crypto = require('crypto');
const multer = require('multer');
const db = require('../db');
const { ah, cleanPhone, csrfCheck } = require('../services/helpers');
const { trackLimiter, uploadLimiter } = require('../services/limiters');
const paymentConfig = require('../services/paymentconfig');
const payments = require('../services/payments');
const upi = require('../services/upi');
const M = require('../services/manualpay');

// Dedicated uploader: 5 MB, one file, memory only (the file is validated by signature before it is stored).
const screenshotUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: M.MAX_SCREENSHOT_BYTES, files: 1, fieldSize: 20000 } });

module.exports = function registerPaymentRoutes(app) {

  const tokenOk = (order, t) => {
    if (!order || !order.pay_token || !t) return false;
    const a = Buffer.from(String(t)), b = Buffer.from(String(order.pay_token));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const sessionOk = (req, code) => {
    const v = req.session && req.session.payVerified;
    return !!(v && v[code] && v[code] > Date.now());
  };
  const loadOrder = async (code) => db.normalize(await db.findOne('orders', { order_code: String(code || '') }));

  async function renderPage(req, res, order, extra) {
    const cfg = await paymentConfig.getConfig();
    const stage = M.openStage(order);
    const pays = await payments.listForOrder(order.id);
    const total = M.orderTotalMinor(order);
    const dueMinor = stage === 'advance' ? order.advance_due_minor : stage === 'balance' ? order.balance_due_minor : 0;
    const st = stage ? M.stageStatus(pays, stage, dueMinor) : null;
    const amountMinor = st ? st.outstandingMinor : 0;
    const info = upi.publicPaymentInfo(cfg);
    res.set('Cache-Control', 'no-store');
    res.render('pay', Object.assign({
      order, stage, amountMinor, totalMinor: total, st, info,
      upiUri: info && amountMinor > 0 ? upi.buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor, orderCode: order.order_code }) : '',
      history: pays.map((p) => ({ stage: p.stage, status: p.status, utr: p.utr, submitted_at: p.submitted_at, verified_minor: p.verified_minor, note: p.status === 'rejected' ? p.verify_note : '' })),
      token: req.query.t || '', error: null, ok: null, gate: false, rupees: payments.rupees
    }, extra || {}));
  }

  app.get('/pay/:code', trackLimiter, ah(async (req, res) => {
    const order = await loadOrder(req.params.code);
    if (!order || order.pay_flow !== 'manual_upi') return res.status(404).render('404');
    if (tokenOk(order, req.query.t) || sessionOk(req, order.order_code)) return renderPage(req, res, order, { ok: req.query.submitted === '1' ? 'Thank you. Your payment details were received and are waiting for verification.' : null });
    res.render('pay', { order: { order_code: order.order_code }, gate: true, error: null, ok: null, stage: null, info: null, history: [], token: '', amountMinor: 0, totalMinor: 0, st: null, upiUri: '', rupees: payments.rupees });
  }));

  // Phone check for people who open the page without the emailed link.
  app.post('/pay/:code/verify', trackLimiter, ah(async (req, res) => {
    const order = await loadOrder(req.params.code);
    const gateView = (error) => res.render('pay', { order: { order_code: req.params.code }, gate: true, error, ok: null, stage: null, info: null, history: [], token: '', amountMinor: 0, totalMinor: 0, st: null, upiUri: '', rupees: payments.rupees });
    if (!order || order.pay_flow !== 'manual_upi' || !order.phone || cleanPhone(req.body.phone) !== cleanPhone(order.phone)) return gateView('We could not match that phone number to this Order ID.');
    req.session.payVerified = Object.assign({}, req.session.payVerified, { [order.order_code]: Date.now() + 30 * 60000 });
    res.redirect('/pay/' + encodeURIComponent(order.order_code));
  }));

  app.post('/pay/:code/submit', uploadLimiter, (req, res, next) => {
    screenshotUpload.single('screenshot')(req, res, (err) => {
      if (!err) return next();
      req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'The screenshot is too large. Please upload an image under 5 MB.' : 'The screenshot could not be uploaded. Please try again.';
      next();
    });
  }, csrfCheck, ah(async (req, res) => {
    const order = await loadOrder(req.params.code);
    if (!order || order.pay_flow !== 'manual_upi') return res.status(404).render('404');
    if (!(tokenOk(order, req.body.t) || sessionOk(req, order.order_code))) return res.redirect('/pay/' + encodeURIComponent(order.order_code));
    if (req.uploadError) return renderPage(req, res, order, { error: req.uploadError, token: req.body.t });

    const stage = M.openStage(order);
    const r = stage ? await payments.submit({ order, stage, utrRaw: req.body.utr, file: req.file, payerNote: req.body.note }) : { error: 'There is nothing to pay on this order right now.' };
    if (r.error) return renderPage(req, res, order, { error: r.error, token: req.body.t });

    const s = res.locals.settings || {};
    await payments.queueSimple({ order, kind: 'pay_submitted', dedupeKey: 'pay_submitted:' + r.id, siteName: s.site_name,
      wa: { event: 'pay_received', data: { name: order.name, order_code: order.order_code, stage_label: stage === 'advance' ? 'advance' : 'balance', utr: r.utr } },
      subject: `We received your payment details - ${order.order_code}`,
      body: `<p>Thank you. We received your ${stage === 'advance' ? 'advance' : 'balance'} payment details (UTR <b>${payments.esc(r.utr)}</b>). We will check our bank account and confirm shortly. Your payment is <b>not</b> confirmed until we verify it.</p>` }).catch((e) => console.error('[pay] ack email queue failed:', e.message));
    res.redirect('/pay/' + encodeURIComponent(order.order_code) + '?submitted=1' + (req.body.t ? '&t=' + encodeURIComponent(req.body.t) : ''));
  }));
};
