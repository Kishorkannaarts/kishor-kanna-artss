// Admin: verify manual UPI payments. Nothing is ever approved automatically; the admin checks the real
// bank credit, types the amount actually received, and approves or rejects. Screenshots are admin-only.
const audit = require('../../services/audit');
const db = require('../../db');
const payments = require('../../services/payments');
const M = require('../../services/manualpay');
const { ah, requireAdmin } = require('../../services/helpers');

module.exports = function registerPaymentVerifyRoutes(app) {
  const view = async (req, res, tpl, data) => res.render(tpl, Object.assign({ csrfToken: (req.session && req.session.csrfToken) || res.locals.csrfToken, rupees: payments.rupees, flash: req.query.msg || '', flashType: req.query.type || 'ok' }, data));
  const back = (res, id, msg, type) => res.redirect(`/admin/verify-payments${id ? '/' + id : ''}?type=${type || 'ok'}&msg=${encodeURIComponent(msg)}`);

  app.get('/admin/verify-payments', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const pending = await mdb.collection('manual_payments').find({ status: 'awaiting_verification' }).sort({ submitted_at: 1 }).toArray();
    const recent = await mdb.collection('manual_payments').find({ status: { $in: ['approved', 'rejected'] } }).sort({ verified_at: -1 }).limit(50).toArray();
    const map = (p) => Object.assign({}, p, { id: String(p._id) });
    await view(req, res, 'admin/payment-verify', { pending: pending.map(map), recent: recent.map(map) });
  }));

  app.get('/admin/verify-payments/:id', requireAdmin, ah(async (req, res) => {
    const p = await payments.getPayment(req.params.id);
    if (!p) return back(res, '', 'Payment not found.', 'warn');
    const order = db.normalize(await db.findById('orders', p.order_id));
    const siblings = await payments.listForOrder(p.order_id);
    const total = M.orderTotalMinor(order);
    await view(req, res, 'admin/payment-review', { p, order, siblings, totalMinor: total, netPaid: await payments.netPaidMinor(p.order_id) });
  }));

  // Private: only a logged-in admin can ever load a screenshot. Type comes from the file signature, never the upload.
  app.get('/admin/verify-payments/:id/screenshot', requireAdmin, ah(async (req, res) => {
    const s = await payments.getScreenshot(req.params.id);
    if (!s) return res.status(404).send('No screenshot');
    res.set({ 'Content-Type': s.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" });
    res.send(s.buffer);
  }));

  app.post('/admin/verify-payments/:id/approve', requireAdmin, ah(async (req, res) => {
    const verifiedMinor = M.parseRupeesToMinor(req.body.verified_amount);
    if (req.body.bank_checked !== 'yes') return back(res, req.params.id, 'Please tick the box to confirm you checked the actual bank credit.', 'warn');
    const r = await payments.approve({ id: req.params.id, verifiedMinor, note: req.body.note });
    if (r.error) return back(res, req.params.id, r.error, 'warn');
    audit.log(req, 'payment.approved', 'manual_payment', req.params.id, { verified_minor: verifiedMinor, outcome: r.outcome, synced: r.synced });

    const p = await payments.getPayment(req.params.id);
    const order = db.normalize(await db.findById('orders', p.order_id));
    const s = res.locals.settings || {};
    const siteUrl = res.locals.siteUrl || `${req.protocol}://${req.get('host')}`;
    const stageLabel = p.stage === 'advance' ? 'advance' : 'balance';
    if (order && r.synced) {
      if (order.advance_paid && p.stage === 'advance' || order.balance_paid && p.stage === 'balance') {
        await payments.queueSimple({ order, kind: 'pay_' + p.stage + '_approved', dedupeKey: 'pay_approved:' + p.id, siteName: s.site_name,
          wa: { event: p.stage === 'advance' ? 'advance_paid' : 'balance_paid', data: { name: order.name, order_code: order.order_code, amount: verifiedMinor / 100 } },
          subject: p.stage === 'advance' ? `Advance payment confirmed - ${order.order_code}` : `Payment complete - ${order.order_code}`,
          body: `<p>We verified your ${stageLabel} payment of <b>${payments.rupees(verifiedMinor)}</b>. ${p.stage === 'advance' ? 'Your artwork is now going into production.' : 'Your order is fully paid and will be dispatched soon.'}</p>` });
      } else if (r.outcome === 'short') {
        const left = p.expected_minor - verifiedMinor;
        await payments.queueSimple({ order, kind: 'pay_short', dedupeKey: 'pay_short:' + p.id, siteName: s.site_name,
          wa: { event: 'pay_partial', data: { name: order.name, order_code: order.order_code, amount_text: payments.rupees(verifiedMinor), left_text: payments.rupees(left), pay_url: payments.payUrl(siteUrl, order) } },
          subject: `Part of your payment was received - ${order.order_code}`,
          body: `<p>We verified <b>${payments.rupees(verifiedMinor)}</b>, which is less than the amount due. Please pay the remaining <b>${payments.rupees(left)}</b> and submit the new UTR here: <a href="${payments.payUrl(siteUrl, order)}">${payments.payUrl(siteUrl, order)}</a></p>` });
      }
    }
    const msg = !r.synced ? 'Approved, but updating the order failed. Press "Retry order update" below.' :
      r.outcome === 'over' ? 'Approved. The customer paid MORE than due. The order is flagged for a refund of the extra.' :
      r.outcome === 'short' ? 'Approved as a PARTIAL payment. The customer was asked to pay the shortfall.' : 'Approved.';
    back(res, req.params.id, msg, r.synced ? 'ok' : 'warn');
  }));

  app.post('/admin/verify-payments/:id/reject', requireAdmin, ah(async (req, res) => {
    const r = await payments.reject({ id: req.params.id, note: req.body.note });
    if (r.error) return back(res, req.params.id, r.error, 'warn');
    audit.log(req, 'payment.rejected', 'manual_payment', req.params.id, { note: String(req.body.note || '').slice(0, 200) });
    const s = res.locals.settings || {};
    const siteUrl = res.locals.siteUrl || `${req.protocol}://${req.get('host')}`;
    if (r.order) {
      await payments.queueSimple({ order: r.order, kind: 'pay_rejected', dedupeKey: 'pay_rejected:' + req.params.id, siteName: s.site_name,
        wa: { event: 'pay_rejected', data: { name: r.order.name, order_code: r.order.order_code, stage_label: r.stage === 'advance' ? 'advance' : 'balance', reason: String(req.body.note || '').slice(0, 200), pay_url: payments.payUrl(siteUrl, r.order) } },
        subject: `Payment could not be verified - ${r.order.order_code}`,
        body: `<p>We could not verify your payment. Reason: <b>${payments.esc(req.body.note)}</b></p><p>Please check the details and submit them again: <a href="${payments.payUrl(siteUrl, r.order)}">${payments.payUrl(siteUrl, r.order)}</a></p>` });
    }
    back(res, req.params.id, 'Rejected. The customer was told why and can submit again.');
  }));

  app.post('/admin/verify-payments/:id/resync', requireAdmin, ah(async (req, res) => {
    const r = await payments.resync(req.params.id);
    back(res, req.params.id, r.ok ? 'Order updated.' : 'Still failing: ' + r.error, r.ok ? 'ok' : 'warn');
  }));
};
