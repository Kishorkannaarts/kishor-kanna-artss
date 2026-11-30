// Payment webhooks (Razorpay)
const db = require('../db');
const mailer = require('../mailer');
const notify = require('../notify');
const razorpay = require('../razorpay');
const courseAccess = require('../services/courses');
const { ah, renderTemplate } = require('../services/helpers');

module.exports = function registerWebhooksRoutes(app) {


  // =========================================================
  // Payment Webhooks
  // =========================================================
  // Razorpay calls this the instant a payment link is paid, so an order flips
  // to "paid" automatically instead of waiting for the admin to notice and
  // click the manual "Mark Paid" button. Configure this URL
  // (https://yourdomain.com/webhooks/razorpay) under Razorpay Dashboard >
  // Settings > Webhooks, subscribed to the "payment_link.paid" event, and put
  // that webhook's secret in RAZORPAY_WEBHOOK_SECRET. See README "Payments Setup".
  app.post('/webhooks/razorpay', ah(async (req, res) => {
    const signature = req.get('x-razorpay-signature');
    if (!razorpay.verifyWebhookSignature(req.rawBody, signature)) {
      console.warn('[webhooks/razorpay] Invalid or missing signature - ignoring');
      return res.status(400).send('Invalid signature');
    }

    if (req.body.event !== 'payment_link.paid') return res.json({ ok: true }); // not an event we act on

    const link = req.body.payload && req.body.payload.payment_link && req.body.payload.payment_link.entity;
    if (!link) return res.json({ ok: true });

    // Course purchases: match the paid link to a pending enrolment and unlock it.
    const enrolment = await db.findOne('course_enrollments', { payment_link_id: link.id });
    if (enrolment) {
      await courseAccess.markEnrollmentPaid(enrolment, { siteName: res.locals.settings.site_name, siteUrl: res.locals.siteUrl });
      return res.json({ ok: true });
    }

    // We stored Razorpay's payment_link id on the order when we created it, so
    // we can match this webhook back to the right order and the right stage
    // (advance vs balance) without guessing from the amount alone.
    let order = db.normalize(await db.findOne('orders', { advance_payment_link_id: link.id }));
    let stage = 'advance';
    if (!order) {
      order = db.normalize(await db.findOne('orders', { balance_payment_link_id: link.id }));
      stage = 'balance';
    }
    if (!order) return res.json({ ok: true }); // not one of ours

    const s = res.locals.settings;
    const trackUrl = `${res.locals.siteUrl}/track-order`;

    if (stage === 'advance' && !order.advance_paid) {
      await db.updateById('orders', order.id, { advance_paid: true, status: 'In Progress' });
      // A paid original is a sold original — take it off the shelf automatically.
      if (order.order_type === 'original' && order.artwork_id) await db.updateById('artworks', order.artwork_id, { sold: true });
      const data = { name: order.name, order_code: order.order_code, status: 'In Progress', amount: order.advance_amount, track_url: trackUrl, site_name: s.site_name };
      if (order.email) await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_status_update_subject, data), html: renderTemplate(s.tmpl_status_update_body, data).replace(/\n/g, '<br>') });
      if (process.env.NOTIFY_EMAIL) mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_advance_paid_admin_subject, data), html: renderTemplate(s.tmpl_advance_paid_admin_body, data).replace(/\n/g, '<br>') });
      notify.notifyOrder('advance_paid', order, data);
    } else if (stage === 'balance' && !order.balance_paid) {
      await db.updateById('orders', order.id, { balance_paid: true });
      const data = { name: order.name, order_code: order.order_code, amount: order.balance_amount, site_name: s.site_name };
      if (process.env.NOTIFY_EMAIL) mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_balance_paid_admin_subject, data), html: renderTemplate(s.tmpl_balance_paid_admin_body, data).replace(/\n/g, '<br>') });
      notify.notifyOrder('balance_paid', order, data);
    }

    res.json({ ok: true });
  }));};
