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
const audit = require('../services/audit');
const { ah, cleanPhone, csrfCheck, memoryUpload } = require('../services/helpers');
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
  const find = async (code, phone) => db.normalize(await db.findOne('orders', { order_code: String(code || '').trim(), phone: cleanPhone(phone) }));

  async function view(res, order, extra) {
    const base = { order: null, flow: '', statusText: '', pay: null, error: null, success: null, form: {}, csrfToken: res.locals.csrfToken, presetCode: '', legacy: false, rejectNote: '', waiting: false };
    if (!order) return res.render('pay', Object.assign(base, extra || {}));
    if (!order.flow_status) return res.render('pay', Object.assign(base, { order, legacy: true }, extra || {}));
    const flow = wf.deriveFlowStatus(order);
    const stage = wf.stageForStatus(flow, order.rejected_stage);
    let pay = null;
    if (stage && wf.canSubmitPayment(flow, stage, order.rejected_stage)) {
      const info = upi.publicPaymentInfo(await paymentConfig.getConfig());
      const due = await orderflow.dueFor(order, stage);
      if (info && due > 0) pay = Object.assign({}, info, { stage, dueMinor: due, upiUri: upi.buildUpiUri({ upiId: info.upi_id, payeeName: info.payee_name, amountMinor: due, orderCode: order.order_code }) });
    }
    res.render('pay', Object.assign(base, { order, flow, statusText: CUSTOMER_STATUS_TEXT[flow] || '', pay, rejectNote: flow === 'Payment Rejected' ? (order.last_reject_note || '') : '',
      waiting: wf.stageForStatus(flow) && (flow.indexOf('Verification') !== -1) }, extra || {}));
  }

  app.get('/pay', (req, res) => view(res, null, { presetCode: String(req.query.order_code || '').slice(0, 40) }));

  app.post('/pay', trackLimiter, ah(async (req, res) => {
    const order = await find(req.body.order_code, req.body.phone);
    if (!order) return view(res, null, { presetCode: String(req.body.order_code || '').slice(0, 40), error: 'We could not find an order with that Order ID and phone number.' });
    await view(res, order, { form: { phone: cleanPhone(req.body.phone) } });
  }));

  app.post('/pay/submit', uploadLimiter, (req, res, next) => {
    memoryUpload.single('screenshot')(req, res, (err) => {
      if (err) return view(res, null, { error: err.message === 'INVALID_FILE_TYPE' ? 'The screenshot must be a JPG, PNG or WebP image.' : 'We could not read that file. Please try a smaller image.' });
      next();
    });
  }, csrfCheck, ah(async (req, res) => {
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
        NOT_ACCEPTING: e.userMessage, NOTHING_DUE: e.userMessage, STATE_CHANGED: e.userMessage, BAD_TRANSITION: e.userMessage }[e.code];
      if (msg) return view(res, order, { form, error: msg });
      throw e;
    }
    audit.log(req, 'flow.payment_submitted', 'order', order.id, { stage });
    const fresh = await find(req.body.order_code, req.body.phone);
    await view(res, fresh, { form, success: 'Thank you! We received your payment details and will confirm once we see the money in our bank.' });
  }));
};
