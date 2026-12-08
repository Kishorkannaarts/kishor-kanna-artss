// Customer payment page for the manual-UPI flow. No account needed: the customer proves it is their order with
// Order ID + the phone number used at checkout (same as order tracking). UPI details are shown ONLY here, only
// while the order is actually waiting for a payment, never through any public API.
const db = require('../db');
const orderflow = require('../services/orderflow');
const manualpay = require('../services/manualpay');
const wf = require('../services/workflow');
const upi = require('../services/upi');
const paymentConfig = require('../services/paymentconfig');
const privateUpload = require('../services/privateupload');
const originals = require('../services/originals');
const qr = require('../services/qr');
const qrlink = require('../services/qrlink');
const { istStamp } = require('../services/messages');
const audit = require('../services/audit');
const { ah, cleanPhone, csrfCheck, findOrderByCodeAndPhone, memoryUpload, usesUpload } = require('../services/helpers');
const { trackLimiter, uploadLimiter } = require('../services/limiters');

const CUSTOMER_STATUS_TEXT = {
  'Order Placed': 'We have your order.', 'Awaiting Admin Confirmation': 'We are reviewing your order. You will get payment details once it is confirmed.',
  'Advance Payment Pending': 'Please pay the advance to start your artwork.', 'Advance Payment Verification': 'We received your payment details and are checking our bank. This usually takes a short while.',
  'Advance Payment Confirmed': 'Your advance is confirmed. Your artwork will start soon.', 'Artwork in Production': 'Your artwork is being created.',
  'Artwork Completed': 'Your artwork is finished. The remaining balance request will follow.', 'Balance Payment Pending': 'Your artwork is finished. Please pay the remaining balance.',
  'Balance Payment Verification': 'We received your payment details and are checking our bank.', 'Fully Paid': 'Payment complete. Thank you! We will pack and dispatch your artwork.',
  'Packing': 'Your artwork is being packed.', 'Shipped': 'Your artwork is on its way.', 'Delivered': 'Delivered. We hope you love it!',
  'Order Cancelled': 'This order was cancelled.', 'Payment Rejected': 'We could not find your payment. Please check the details below and submit again.',
  'Refund Initiated': 'Your refund has been started.', 'Refund Completed': 'Your refund is complete.'
};

module.exports = function registerPayflowCustomerRoutes(app) {
  const find = (code, phone) => findOrderByCodeAndPhone(code, phone);   // code + phone together; the phone matches however it is written

  // The QR picture for the payment page: drawn here as a sharp SVG that already holds the amount and the order ID. '' if it cannot be drawn.
  const qrSvgFor = (text) => { try { return text ? qr.toSvg(qr.encode(text, { level: 'M' }), { label: 'UPI QR code' }) : ''; } catch (e) { return ''; } };

  async function view(res, order, extra) {
    const base = { order: null, flow: '', statusText: '', pay: null, error: null, success: null, form: {}, csrfToken: res.locals.csrfToken, presetCode: '', legacy: false, rejectNote: '', waiting: false, original: null, money: null };
    if (!order) return res.render('pay', Object.assign(base, extra || {}));
    if (!order.flow_status) return res.render('pay', Object.assign(base, { order, legacy: true }, extra || {}));
    const flow = wf.deriveFlowStatus(order);
    const stage = wf.stageForStatus(flow, order.rejected_stage);
    let pay = null;
    // A ready-made original is one of a kind: if it was sold or reserved for somebody else, the customer must NOT be shown how to pay for it.
    let original = null;
    if (originals.isOriginalOrder(order)) {
      original = { title: order.artwork_title || 'this original artwork', blocked: '', until: '' };
      const unpaid = ['Advance Payment Pending', 'Payment Rejected', 'Advance Payment Verification'].includes(flow);
      if (order.original_conflict) original.blocked = 'Sorry, this original artwork was sold to another customer, so we cannot go ahead with this order. We will contact you about a full refund of anything you paid.';
      else if (unpaid) {
        const a = await originals.availability(order);
        if (!a.ok) original.blocked = `${originals.messageFor(a)} Please do not pay for this order. Contact us if you have already paid.`;
        else { const h = await originals.holdOf(order); if (h.held && h.until) original.until = istStamp(h.until); }
      }
    }
    if (stage && wf.canSubmitPayment(flow, stage, order.rejected_stage) && !(original && original.blocked)) {
      const info = upi.publicPaymentInfo(await paymentConfig.getConfig());
      const due = await orderflow.dueFor(order, stage);
      if (info && due > 0) {
        const text = upi.paymentQrText(info, due, order.order_code);
        const upiUri = upi.buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor: due, orderCode: order.order_code });
        pay = Object.assign({}, info, { stage, dueMinor: due, qrSvg: qrSvgFor(text), upiUri, upiApps: upi.appLinks(upiUri) });
      }
    }
    // Order total, what we have verified so far, and what is still to pay (shown on the payment page).
    const totalMinor = orderflow.totalMinorOf(order);
    const money = totalMinor > 0 ? { totalMinor, receivedMinor: await orderflow.receivedMinor(order) } : null;
    if (money) money.remainingMinor = Math.max(0, money.totalMinor - money.receivedMinor);
    // What the status line tells the customer. A ready-made original is paid in full, and a piece they must not pay for gets no "please pay" line.
    let statusText = CUSTOMER_STATUS_TEXT[flow] || '';
    if (original) {
      if (original.blocked) statusText = '';
      else if (flow === 'Advance Payment Pending') statusText = 'Please pay the full amount to make this original artwork yours.';
      else if (flow === 'Advance Payment Verification') statusText = 'We received your payment details and are checking our bank. Your original artwork stays reserved for you meanwhile.';
    }
    res.render('pay', Object.assign(base, { order, flow, statusText, pay, original, money, rejectNote: flow === 'Payment Rejected' ? (order.last_reject_note || '') : '',
      waiting: wf.stageForStatus(flow) && (flow.indexOf('Verification') !== -1) }, extra || {}));
  }

  // The QR picture used in payment emails. The address carries a signature that only this website can make (services/qrlink.js), so it can
  // only ever draw the exact UPI payment link we put in that email. A wrong or edited address finds nothing.
  app.get('/pay/qr/:token', (req, res) => {
    const text = qrlink.textFrom(req.params.token);
    let png = null;
    if (text) { try { png = qr.toPng(qr.encode(text, { level: 'M' }), { scale: 8 }); } catch (e) { png = null; } }
    if (!png) return res.status(404).type('text/plain').send('Not found');
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin' });   // email programs on the web show the picture from another address
    res.send(png);
  });

  // The page behind the "Pay with UPI App" button in the payment emails: one tap on a phone opens the customer's UPI app with the amount and the
  // order ID already filled in (a computer sees the QR and the UPI ID instead). The address carries the same signature as the QR picture
  // (services/qrlink.js), so it can only ever open the exact payment that was put in that email and a wrong or edited address finds nothing.
  // It shows only what that email already shows: the amount, the UPI ID, the order ID. Nothing about the customer.
  app.get('/pay/open/:token', (req, res) => {
    const text = qrlink.textFrom(req.params.token);
    let q = null;
    try { q = text ? new URLSearchParams(text.slice('upi://pay?'.length)) : null; } catch (e) { q = null; }
    if (!q || !q.get('pa')) return res.status(404).type('text/plain').send('Not found');
    const rupees = parseFloat(q.get('am'));
    const code = String(q.get('tn') || '');
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.render('pay-open', {
      upiUri: text, upiApps: upi.appLinks(text), upiId: q.get('pa'), payee: q.get('pn') || '', orderCode: code,
      amountMinor: rupees > 0 ? Math.round(rupees * 100) : 0,
      qrSrc: qrlink.pathFor(text),
      payUrl: /^[A-Za-z0-9-]{3,40}$/.test(code) ? '/pay?order_code=' + encodeURIComponent(code) : '/pay'
    });
  });

  app.get('/pay', (req, res) => view(res, null, { presetCode: String(req.query.order_code || '').slice(0, 40) }));

  app.post('/pay', trackLimiter, ah(async (req, res) => {
    const order = await find(req.body.order_code, req.body.phone);
    if (!order) return view(res, null, { presetCode: String(req.body.order_code || '').slice(0, 40), error: 'We could not find an order with that Order ID and phone number.' });
    await view(res, order, { form: { phone: cleanPhone(req.body.phone) } });
  }));

  app.post('/pay/submit', uploadLimiter, usesUpload((req, res, next) => {
    memoryUpload.single('screenshot')(req, res, (err) => {
      if (err) return view(res, null, { error: err.message === 'INVALID_FILE_TYPE' ? 'The screenshot must be a JPG, PNG or WebP image.' : 'We could not read that file. Please try a smaller image.' });
      next();
    });
  }), csrfCheck, ah(async (req, res) => {
    const order = await find(req.body.order_code, req.body.phone);
    if (!order) return view(res, null, { error: 'We could not find an order with that Order ID and phone number.' });
    const form = { phone: cleanPhone(req.body.phone), utr: String(req.body.utr || '').slice(0, 40) };
    const flow = wf.deriveFlowStatus(order);
    const stage = wf.stageForStatus(flow, order.rejected_stage);
    if (!order.flow_status || !stage) return view(res, order, { form, error: 'This order is not waiting for a payment right now.' });

    const bad = privateUpload.validateScreenshot(req.file);
    if (bad) return view(res, order, { form, error: bad });
    if (!manualpay.isValidUtr(req.body.utr)) return view(res, order, { form, error: 'Please enter the UTR / reference number shown in your UPI app (usually 12 digits).' });

    let screenshotId;
    try { screenshotId = await privateUpload.uploadPaymentScreenshot(req.file); }
    catch (e) {
      console.error('[pay] screenshot upload failed:', e.message);
      return view(res, order, { form, error: 'We could not save your screenshot right now. Please try again in a few minutes. You have not been charged twice.' });
    }
    try {
      await orderflow.submitPayment(order, stage, { utr: req.body.utr, screenshotId, note: req.body.note }, { siteUrl: res.locals.siteUrl });
    } catch (e) {
      await privateUpload.deletePaymentScreenshot(screenshotId);   // do not keep a private image that is not attached to any payment
      const msg = { DUPLICATE_UTR: 'This UTR / reference number has already been used. Please check it and try again, or contact us.',
        INVALID_UTR: 'Please enter a valid UTR / reference number.', ALREADY_SUBMITTED: 'You have already submitted this payment. We are checking it.',
        NOT_ACCEPTING: e.userMessage, NOTHING_DUE: e.userMessage, STATE_CHANGED: e.userMessage, BAD_TRANSITION: e.userMessage,
        ORIGINAL_UNAVAILABLE: e.userMessage, ORIGINAL_CONFLICT: e.userMessage }[e.code];
      if (msg) return view(res, order, { form, error: msg });
      throw e;
    }
    audit.log(req, 'flow.payment_submitted', 'order', order.id, { stage });
    const fresh = await find(req.body.order_code, req.body.phone);
    await view(res, fresh, { form, success: 'Thank you! We received your payment details and will confirm once we see the money in our bank.' });
  }));
};
