// Payment webhooks (Razorpay)
const db = require('../db');
const ledger = require('../services/ledger');
const outbox = require('../services/outbox');
const originals = require('../services/originals');
const mailer = require('../mailer');
const notify = require('../notify');
const razorpay = require('../razorpay');
const courseAccess = require('../services/courses');
const trackLink = require('../services/track-link');
const { ah, renderTemplate } = require('../services/helpers');
const { renderEmailTemplate } = require('../services/email-links');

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

    // [P0] Idempotency: record each provider event once. The event id is the _id, so a
    // replayed or concurrently-delivered webhook fails here with a duplicate-key error.
    const mdb = await db.getDB();
    const eventId = req.get('x-razorpay-event-id') || `${req.body.event}:${link.id}`;
    try {
      await mdb.collection('payment_events').insertOne({
        _id: eventId, event: req.body.event, payment_link_id: link.id,
        amount: link.amount_paid || link.amount || null, received_at: new Date().toISOString()
      });
    } catch (e) {
      if (e && e.code === 11000) return res.json({ ok: true, duplicate: true });
      throw e;
    }

    try {
      // Course purchases: match the paid link to a pending enrolment and unlock it.
      // (a student who changed batch or coupon got a newer link; a payment on any of their links still counts)
      const enrolment = await db.findOne('course_enrollments', { $or: [{ payment_link_id: link.id }, { payment_link_ids: link.id }] });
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
      const trackUrl = trackLink.urlFor(order, res.locals.siteUrl);
      const now = new Date().toISOString();

      // [P1] Ledger: record exactly what Razorpay says was paid (in paise) and flag any amount that
      // differs from what we asked for, so the owner can reconcile instead of trusting blindly.
      const paymentEntity = req.body.payload && req.body.payload.payment && req.body.payload.payment.entity;
      const expectedMinor = ledger.toMinor(stage === 'advance' ? order.advance_amount : order.balance_amount);
      await ledger.recordPayment({
        order, stage, amountMinor: Number(link.amount_paid || link.amount || 0), currency: link.currency || 'INR',
        provider: 'razorpay', providerEventId: 'rzp_' + eventId, providerRef: link.id,
        paymentId: paymentEntity ? paymentEntity.id : null, expectedMinor: expectedMinor || null
      });

      if (stage === 'advance') {
        // [P0] First verified payment wins the original. A later payer is flagged for refund.
        if (order.order_type === 'original' && order.artwork_id) {
          const claim = await originals.claimOriginal(order);
          if (!claim.ok) {
            await originals.flagConflict(order);
            if (process.env.NOTIFY_EMAIL) await outbox.enqueueMail({ to: process.env.NOTIFY_EMAIL, kind: 'original_conflict_admin', dedupeKey: `orig-conflict:${order.id}`,
              subject: `ACTION NEEDED: refund ${order.order_code} - original already sold`,
              html: `<p>Order <b>${order.order_code}</b> (${order.name}, ${order.phone || ''}) paid for "${order.artwork_title || 'an original artwork'}", but another customer had already paid for it.</p><p>Please refund this customer from Admin and let them know.</p>` });
            return res.json({ ok: true });
          }
        }
        // [P0] Conditional transition: only ONE delivery can flip advance_paid false -> true.
        const r = await mdb.collection('orders').updateOne(
          { _id: new db.ObjectId(order.id), advance_paid: { $ne: true } },
          { $set: { advance_paid: true, status: 'In Progress', payment_status: 'advance_paid', advance_paid_at: now } });
        if (r.modifiedCount === 1) {
          // A paid original is a sold original — take it off the shelf automatically.
          if (order.order_type === 'original' && order.artwork_id) await db.updateById('artworks', order.artwork_id, { sold: true });
          const data = { name: order.name, order_code: order.order_code, status: 'In Progress', amount: order.advance_amount, track_url: trackUrl, site_name: s.site_name };
          if (order.email) await outbox.enqueueMail({ to: order.email, kind: 'advance_paid_customer', dedupeKey: `adv-cust:${order.id}`, subject: renderTemplate(s.tmpl_status_update_subject, data), html: renderEmailTemplate(s.tmpl_status_update_body, data).replace(/\n/g, '<br>') });
          if (process.env.NOTIFY_EMAIL) await outbox.enqueueMail({ to: process.env.NOTIFY_EMAIL, kind: 'advance_paid_admin', dedupeKey: `adv-admin:${order.id}`, subject: renderTemplate(s.tmpl_advance_paid_admin_subject, data), html: renderTemplate(s.tmpl_advance_paid_admin_body, data).replace(/\n/g, '<br>') });
          notify.notifyOrder('advance_paid', order, data);
        }
      } else {
        const r = await mdb.collection('orders').updateOne(
          { _id: new db.ObjectId(order.id), balance_paid: { $ne: true } },
          { $set: { balance_paid: true, payment_status: 'paid', balance_paid_at: now } });
        if (r.modifiedCount === 1) {
          const data = { name: order.name, order_code: order.order_code, amount: order.balance_amount, site_name: s.site_name };
          if (process.env.NOTIFY_EMAIL) await outbox.enqueueMail({ to: process.env.NOTIFY_EMAIL, kind: 'balance_paid_admin', dedupeKey: `bal-admin:${order.id}`, subject: renderTemplate(s.tmpl_balance_paid_admin_subject, data), html: renderTemplate(s.tmpl_balance_paid_admin_body, data).replace(/\n/g, '<br>') });
          notify.notifyOrder('balance_paid', order, data);
        }
      }
    } catch (err) {
      // Free the event id so Razorpay's retry is processed instead of being skipped as a duplicate.
      await mdb.collection('payment_events').deleteOne({ _id: eventId }).catch(() => {});
      throw err;
    }

    res.json({ ok: true });
  }));};
