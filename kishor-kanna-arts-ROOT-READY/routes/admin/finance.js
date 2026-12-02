// Admin: payments ledger + refunds, email queue (outbox), activity (audit) log
const db = require('../../db');
const audit = require('../../services/audit');
const ledger = require('../../services/ledger');
const { ah, csrfCheck, requireAdmin } = require('../../services/helpers');

const inr = (minor) => '₹' + ((minor || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (iso) => iso ? new Date(iso).toLocaleString('en-IN') : '';

module.exports = function registerFinanceRoutes(app) {

  app.get('/admin/payments', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rows = await mdb.collection('payment_transactions').find({}).sort({ created_at: -1 }).limit(300).toArray();
    const review = await mdb.collection('orders').find({ payment_review: true }).project({ order_code: 1 }).limit(50).toArray();
    res.render('admin/ops-log', {
      active: 'payments', title: 'Payments & Refunds',
      intro: review.length ? `⚠ Amount differs from what was requested on: ${review.map(o => o.order_code).join(', ')}` : 'Every payment and refund recorded for your orders. Refunds here are records only; send the money back through Razorpay or your bank, then log it.',
      flash: req.query.msg || '',
      formHtml: `<form method="POST" action="/admin/payments/refund" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;">
        <input name="order_code" placeholder="Order ID" required style="padding:8px;">
        <input name="amount" placeholder="Refund amount (₹)" required style="padding:8px;">
        <input name="reason" placeholder="Reason" style="padding:8px;flex:1;min-width:160px;">
        <button class="btn btn-primary btn-sm" type="submit">Log refund</button></form>`,
      cols: ['When', 'Order', 'Type', 'Stage / reason', 'Amount', 'Provider', 'Flag'],
      rows: rows.map(r => [when(r.created_at), r.order_code, r.type, r.type === 'refund' ? (r.reason || '') : (r.stage || ''), (r.type === 'refund' ? '−' : '') + inr(r.amount_minor), r.provider, r.amount_mismatch ? 'Amount mismatch' : ''])
    });
  }));

  app.post('/admin/payments/refund', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findOne('orders', { order_code: String(req.body.order_code || '').trim() }));
    if (!order) return res.redirect('/admin/payments?msg=' + encodeURIComponent('Order not found.'));
    try {
      await ledger.recordRefund({ order, amountMinor: ledger.toMinor(req.body.amount), reason: req.body.reason, method: 'manual', by: 'admin' });
      audit.log(req, 'payment.refund', 'order', order.id, { amount: req.body.amount, reason: req.body.reason });
      res.redirect('/admin/payments?msg=' + encodeURIComponent('Refund logged.'));
    } catch (e) { res.redirect('/admin/payments?msg=' + encodeURIComponent(e.message)); }
  }));

  app.get('/admin/outbox', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rows = await mdb.collection('outbox').find({}).sort({ created_at: -1 }).limit(200).toArray();
    res.render('admin/ops-log', {
      active: 'outbox', title: 'Email Queue', flash: req.query.msg || '',
      intro: 'Emails are queued, then sent in the background and retried automatically if the email provider fails. “failed” means all 5 tries were used.',
      formHtml: '',
      cols: ['Queued', 'To', 'Subject', 'Status', 'Tries', 'Last error', ''],
      rows: rows.map(r => [when(r.created_at), r.to, r.subject, r.status, String(r.attempts || 0), r.last_error || '',
        r.status === 'failed' ? { html: `<form method="POST" action="/admin/outbox/${r._id}/retry"><button class="btn btn-ghost btn-sm">Retry</button></form>` } : ''])
    });
  }));

  app.post('/admin/outbox/:id/retry', requireAdmin, csrfCheck, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('outbox').updateOne({ _id: new db.ObjectId(req.params.id), status: 'failed' }, { $set: { status: 'pending', attempts: 0, next_attempt_at: new Date().toISOString() } });
    audit.log(req, 'outbox.retry', 'outbox', req.params.id);
    res.redirect('/admin/outbox?msg=' + encodeURIComponent('Queued for retry.'));
  }));

  app.get('/admin/audit', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rows = await mdb.collection('audit_log').find({}).sort({ at: -1 }).limit(300).toArray();
    res.render('admin/ops-log', {
      active: 'audit', title: 'Activity Log', flash: '', formHtml: '',
      intro: 'A record of important admin actions: status changes, payments, refunds and artwork edits.',
      cols: ['When', 'Action', 'Record', 'Details', 'IP'],
      rows: rows.map(r => [when(r.at), r.action, `${r.entity || ''} ${r.entity_id || ''}`, r.details ? JSON.stringify(r.details) : '', r.ip || ''])
    });
  }));
};
