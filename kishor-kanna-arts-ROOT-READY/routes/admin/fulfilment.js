// [P1] Cancellations, refund requests (reconciled to the ledger) and damaged/lost parcel claims.
const db = require('../../db');
const audit = require('../../services/audit');
const ledger = require('../../services/ledger');
const outbox = require('../../services/outbox');
const originals = require('../../services/originals');
const orderflow = require('../../services/orderflow');
const referral = require('../../referral');
const { computeRefund } = require('../../services/pure');
const { ah, csrfCheck, escapeHtml, requireAdmin } = require('../../services/helpers');

// OWNER DECISION NEEDED: these are placeholders until the cancellation policy is finalised.
const FREE_HOURS = parseFloat(process.env.CANCEL_FREE_HOURS || '24');   // free cancellation window after payment
const FEE_PERCENT = parseFloat(process.env.CANCEL_FEE_PERCENT || '20'); // fee once the window has passed or work has started
const inr = (m) => '₹' + ((m || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 });
const when = (i) => i ? new Date(i).toLocaleString('en-IN') : '';

module.exports = function registerFulfilmentRoutes(app) {

  // Release an original back to the shelf ONLY when it is safe: nothing paid, or every refund due has been processed.
  async function releaseOriginalIfSafe(order) {
    const mdb = await db.getDB();
    const { paid, refunded } = await ledger.totalsForOrder(order.id);
    const pending = await mdb.collection('refund_requests').countDocuments({ order_id: order.id, status: { $in: ['requested', 'approved'] } });
    if (pending > 0) return false;
    if (paid > 0 && refunded === 0) return false; // money held and no refund recorded: keep reserved
    if (order.original_conflict) return true;      // this buyer lost the race: the artwork belongs to the first payer, never relist it
    await originals.relistIfHolder(order);
    return true;
  }

  app.get('/admin/fulfilment', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const [refunds, claims] = await Promise.all([
      mdb.collection('refund_requests').find({}).sort({ created_at: -1 }).limit(100).toArray(),
      mdb.collection('parcel_claims').find({}).sort({ created_at: -1 }).limit(100).toArray()
    ]);
    const refundRows = refunds.map(r => [when(r.created_at), r.order_code, inr(r.amount_minor), 'fee ' + inr(r.fee_minor), r.status, r.reason || '',
      r.status === 'requested' ? { html: `<form method="POST" action="/admin/refund-requests/${r._id}/approve"><button class="btn btn-ghost btn-sm">Approve</button></form>` }
        : r.status === 'approved' ? { html: `<form method="POST" action="/admin/refund-requests/${r._id}/processed" style="display:flex;gap:4px;"><input name="provider_refund_id" placeholder="UPI refund UTR / reference" required style="padding:5px;"><button class="btn btn-primary btn-sm">Mark refunded</button></form>` }
          : (r.provider_refund_id || '')]);
    const claimRows = claims.map(c => [when(c.created_at), c.order_code, c.type, c.description || '', c.status, c.resolution || '',
      c.status === 'open' ? { html: `<form method="POST" action="/admin/claims/${c._id}/resolve" style="display:flex;gap:4px;"><input name="resolution" placeholder="Resolution" required style="padding:5px;"><button class="btn btn-primary btn-sm">Resolve</button></form>` } : '']);
    res.render('admin/fulfilment', { active: 'fulfilment', msg: req.query.msg || '', refundRows, claimRows, FREE_HOURS, FEE_PERCENT });
  }));

  // Cancel an order. Payment history is never erased; refundable amount comes from the ledger.
  app.post('/admin/orders/cancel', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findOne('orders', { order_code: String(req.body.order_code || '').trim() }));
    if (!order) return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Order not found.'));
    if (order.status === 'Cancelled') return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Order is already cancelled.'));
    if (order.flow_status) {
      // Orders on the UPI workflow follow the checked status rules (e.g. a parcel already packed or shipped is a claim, not a cancellation).
      try { await orderflow.transition(order, 'Order Cancelled', { by: (req.session && req.session.adminUser) || 'admin', note: String(req.body.reason || '').slice(0, 300) }); }
      catch (e) { if (e.userMessage) return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent(e.userMessage)); throw e; }
    }
    const mdb = await db.getDB();
    const { paid, refunded } = await ledger.totalsForOrder(order.id);
    const hoursSincePaid = order.advance_paid_at ? (Date.now() - new Date(order.advance_paid_at).getTime()) / 3600000 : 0;
    const started = !!order.production_stage && order.production_stage !== 'Not started';
    const feeApplies = paid > 0 && !order.original_conflict && (started || hoursSincePaid > FREE_HOURS);
    const calc = computeRefund({ paidMinor: paid, refundedMinor: refunded, feePercent: FEE_PERCENT, feeApplies });
    await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id) },
      { $set: { status: 'Cancelled', cancelled_at: new Date().toISOString(), cancel_reason: String(req.body.reason || '').slice(0, 300) } });
    if (calc.refundableMinor > 0) {
      await mdb.collection('refund_requests').insertOne({ order_id: order.id, order_code: order.order_code, amount_minor: calc.refundableMinor,
        fee_minor: calc.feeMinor, status: 'requested', reason: String(req.body.reason || '').slice(0, 300), created_at: new Date().toISOString() });
    }
    const released = await releaseOriginalIfSafe(order);
    // Give back what the order had taken: wallet credit to the customer, one use to the coupon (once only).
    let giveBack = '';
    try {
      const back = await referral.releaseOrderCredits(order);
      if (back.wallet) giveBack = ` Wallet credit of ${require('../../services/money').inr(back.wallet)} returned to the customer.`;
    } catch (e) {
      console.error('[order] could not give back wallet/coupon for', order.order_code + ':', e.message);
      giveBack = ' The wallet credit could not be returned automatically: please check this customer.';
    }
    audit.log(req, 'order.cancel', 'order', order.id, { paid, refunded, fee: calc.feeMinor, refundable: calc.refundableMinor, original_released: released, wallet_returned: Number(order.wallet_used) || 0 });
    if (order.email) await outbox.enqueueMail({ to: order.email, kind: 'cancelled', dedupeKey: `cancel:${order.id}`,
      subject: `Your order ${order.order_code} has been cancelled`,
      html: `<p>Hi ${escapeHtml(order.name || '')},</p><p>Your order ${escapeHtml(order.order_code)} has been cancelled.${calc.refundableMinor > 0 ? ` A refund of ${inr(calc.refundableMinor)} will be processed to your original payment method.` : ''}</p>` });
    res.redirect('/admin/fulfilment?msg=' + encodeURIComponent(`${order.order_code} cancelled. Refund due: ${inr(calc.refundableMinor)}${calc.feeMinor ? ` (fee kept ${inr(calc.feeMinor)})` : ''}.${giveBack}`));
  }));

  app.post('/admin/refund-requests/:id/approve', requireAdmin, csrfCheck, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rr0 = await mdb.collection('refund_requests').findOne({ _id: new db.ObjectId(req.params.id), status: 'requested' });
    await mdb.collection('refund_requests').updateOne({ _id: new db.ObjectId(req.params.id), status: 'requested' }, { $set: { status: 'approved', approved_at: new Date().toISOString() } });
    if (rr0) {
      const o0 = db.normalize(await db.findById('orders', rr0.order_id));
      if (o0 && o0.flow_status) await orderflow.transition(o0, 'Refund Initiated', { by: (req.session && req.session.adminUser) || 'admin', note: 'Refund approved' }).catch(e => console.error('[refund] status:', e.message));
    }
    audit.log(req, 'refund.approve', 'refund_request', req.params.id);
    res.redirect('/admin/fulfilment');
  }));

  app.post('/admin/refund-requests/:id/processed', requireAdmin, csrfCheck, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rr = await mdb.collection('refund_requests').findOne({ _id: new db.ObjectId(req.params.id), status: 'approved' });
    if (!rr) return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Refund request must be approved first.'));
    const order = db.normalize(await db.findById('orders', rr.order_id));
    try {
      await ledger.recordRefund({ order, amountMinor: rr.amount_minor, reason: rr.reason, method: order.flow_status ? 'upi_manual' : 'razorpay', by: (req.session && req.session.adminUser) || 'admin' });
    } catch (e) { return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent(e.message)); }
    await mdb.collection('refund_requests').updateOne({ _id: rr._id }, { $set: { status: 'processed', provider_refund_id: String(req.body.provider_refund_id || '').slice(0, 80), processed_at: new Date().toISOString() } });
    await releaseOriginalIfSafe(order);
    if (order.flow_status) {
      const o1 = db.normalize(await db.findById('orders', order.id));
      if (o1 && o1.flow_status === 'Refund Initiated') await orderflow.transition(o1, 'Refund Completed', { by: (req.session && req.session.adminUser) || 'admin', note: 'Refund paid' }).catch(e => console.error('[refund] status:', e.message));
    }
    audit.log(req, 'refund.processed', 'refund_request', req.params.id, { provider_refund_id: req.body.provider_refund_id, amount_minor: rr.amount_minor });
    if (order.email) await outbox.enqueueMail({ to: order.email, kind: 'refund_processed', dedupeKey: `refund:${rr._id}`,
      subject: `Refund processed for ${order.order_code}`, html: `<p>Hi ${escapeHtml(order.name || '')},</p><p>Your refund of ${inr(rr.amount_minor)} for order ${escapeHtml(order.order_code)} has been processed. It can take a few working days to show in your account.</p>` });
    res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Refund recorded.'));
  }));

  app.post('/admin/claims', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findOne('orders', { order_code: String(req.body.order_code || '').trim() }));
    if (!order) return res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Order not found.'));
    const type = ['damaged', 'lost'].includes(req.body.type) ? req.body.type : 'damaged';
    const mdb = await db.getDB();
    await mdb.collection('parcel_claims').insertOne({ order_id: order.id, order_code: order.order_code, type, description: String(req.body.description || '').slice(0, 500),
      photo_urls: String(req.body.photo_urls || '').split(/\s+/).filter(u => /^https?:\/\//.test(u)).slice(0, 6), status: 'open', created_at: new Date().toISOString() });
    audit.log(req, 'claim.open', 'order', order.id, { type });
    res.redirect('/admin/fulfilment?msg=' + encodeURIComponent('Claim opened.'));
  }));

  app.post('/admin/claims/:id/resolve', requireAdmin, csrfCheck, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('parcel_claims').updateOne({ _id: new db.ObjectId(req.params.id) }, { $set: { status: 'resolved', resolution: String(req.body.resolution || '').slice(0, 300), resolved_at: new Date().toISOString() } });
    audit.log(req, 'claim.resolve', 'parcel_claim', req.params.id);
    res.redirect('/admin/fulfilment');
  }));
};
