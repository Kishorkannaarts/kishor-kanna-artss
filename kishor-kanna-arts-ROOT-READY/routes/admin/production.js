// [P1] Production queue: what to paint next, what is overdue, and a QC checklist before packing.
const db = require('../../db');
const audit = require('../../services/audit');
const { ah, csrfCheck, requireAdmin } = require('../../services/helpers');
const dashboard = require('../../services/dashboard');

const STAGES = ['Not started', 'Sketching', 'Painting', 'Detailing', 'Finishing / drying', 'Ready for QC', 'QC passed'];
const QC_ITEMS = [
  ['likeness', 'Likeness / details match the reference'],
  ['colour', 'Colours checked in daylight'],
  ['edges', 'Edges, borders and signature clean'],
  ['dry', 'Fully dry, no smudges'],
  ['photo', 'Final photo taken for customer'],
  ['frame', 'Frame / packing material ready']
];
const DONE = ['Delivered', 'Cancelled', 'Shipped'];

module.exports = function registerProductionRoutes(app) {

  app.get('/admin/production', requireAdmin, ah(async (req, res) => {
    const all = db.normalize(await db.find('orders', { advance_paid: true }, { created_at: -1 }));
    const today = dashboard.istDay(new Date());   // India's today (the server clock runs on UTC), same as the Dashboard's "Running late" card
    const active = all.filter(o => !DONE.includes(o.status) && o.order_type !== 'original').map(o => {
      const due = o.due_date || o.delivery_date || '';
      return Object.assign({}, o, { _due: due, _overdue: !!due && due < today, _stage: o.production_stage || 'Not started' });
    });
    active.sort((a, b) => (a._overdue === b._overdue ? ((a._due || '9999') < (b._due || '9999') ? -1 : 1) : (a._overdue ? -1 : 1)));
    res.render('admin/production', { orders: active, STAGES, QC_ITEMS, msg: req.query.msg || '' });
  }));

  app.post('/admin/orders/:id/production', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/production');
    // Work is only recorded on an order whose advance payment has been verified (the queue lists no other orders; this stops a hand-made request too).
    if (!order.advance_paid) return res.redirect('/admin/production?msg=' + encodeURIComponent(order.order_code + ': production can start only after the advance payment is verified.'));
    const stage = STAGES.includes(req.body.production_stage) ? req.body.production_stage : (order.production_stage || 'Not started');
    const checks = {};
    QC_ITEMS.forEach(([k]) => { checks[k] = req.body['qc_' + k] === '1'; });
    const allChecked = QC_ITEMS.every(([k]) => checks[k]);
    const due = /^\d{4}-\d{2}-\d{2}$/.test(req.body.due_date || '') ? req.body.due_date : (order.due_date || '');
    const update = {
      production_stage: stage, due_date: due,
      assigned_to: String(req.body.assigned_to || '').slice(0, 80),
      planned_start: /^\d{4}-\d{2}-\d{2}$/.test(req.body.planned_start || '') ? req.body.planned_start : (order.planned_start || ''),
      actual_completion: /^\d{4}-\d{2}-\d{2}$/.test(req.body.actual_completion || '') ? req.body.actual_completion : (order.actual_completion || ''),
      delay_reason: String(req.body.delay_reason || '').slice(0, 300),
      production_notes: String(req.body.production_notes || '').slice(0, 1000),
      qc_checks: checks, qc_passed: allChecked && (stage === 'QC passed' || stage === 'Ready for QC' || order.qc_passed === true),
      qc_checked_at: new Date().toISOString()
    };
    // QC can only be "passed" when every item is ticked - the stage is corrected if it isn't.
    if (stage === 'QC passed' && !allChecked) { update.production_stage = 'Ready for QC'; update.qc_passed = false; }
    if (update.production_stage === 'QC passed' && allChecked) update.qc_passed = true;
    await db.updateById('orders', req.params.id, update);
    audit.log(req, 'order.production', 'order', req.params.id, { stage: update.production_stage, qc_passed: update.qc_passed, due_date: due });
    const warn = (stage === 'QC passed' && !allChecked) ? 'Tick every QC item before marking QC passed.' : 'Saved.';
    res.redirect('/admin/production?msg=' + encodeURIComponent(order.order_code + ': ' + warn));
  }));

  // Authorised dispatch override: allowed, but never silent - reason and time are stored and audited.
  app.post('/admin/orders/:id/dispatch-override', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/production');
    const reason = String(req.body.override_reason || '').trim().slice(0, 300);
    if (reason.length < 5) return res.redirect('/admin/production?msg=' + encodeURIComponent('Give a reason (at least 5 characters) for the override.'));
    await db.updateById('orders', req.params.id, { dispatch_override: { reason, at: new Date().toISOString(), by: 'admin' } });
    audit.log(req, 'order.dispatch_override', 'order', req.params.id, { reason });
    res.redirect('/admin/production?msg=' + encodeURIComponent(order.order_code + ': dispatch override recorded.'));
  }));
};
