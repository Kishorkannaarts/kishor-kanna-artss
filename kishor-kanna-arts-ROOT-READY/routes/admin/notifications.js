// Admin: delivery status of customer messages. Email and WhatsApp are shown separately for every message.
const audit = require('../../services/audit');
const notifier = require('../../services/notifier');
const { ah, requireAdmin } = require('../../services/helpers');

const STATUS_LABEL = { sent: 'Sent (accepted by service)', failed: 'Failed', not_configured: 'Not set up', no_recipient: 'No address', pending: 'Waiting', sending: 'Sending' };
const EVENT_LABEL = { advance_instructions: 'Order confirmed + advance instructions', payment_submitted: 'Payment details received', payment_verified: 'Payment verified',
  payment_rejected: 'Payment rejected', production_started: 'Artwork production started', balance_request: 'Artwork completed + balance request',
  final_payment: 'Final payment confirmed', shipped: 'Order shipped', delivered: 'Order delivered', invoice: 'Invoice emailed',
  quote_reminder: 'Quote reminder (automatic)', payment_reminder: 'Payment reminder (automatic)', review_invite: 'Review request (automatic)' };

// One row per message with its email and WhatsApp results side by side.
function groupMessages(rows) {
  const map = new Map();
  rows.forEach(r => {
    const k = String(r.dedupe_key || r._id).replace(/:(email|whatsapp)$/, '');
    if (!map.has(k)) map.set(k, { key: k, order_id: r.order_id, order_code: r.order_code, event: r.event, created_at: r.created_at, email: null, whatsapp: null });
    map.get(k)[r.channel] = r;
  });
  return Array.from(map.values()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

module.exports = function registerNotificationRoutes(app) {
  app.get('/admin/notifications', requireAdmin, ah(async (req, res) => {
    const db = require('../../db');
    const mdb = await db.getDB();
    const onlyProblems = req.query.show === 'problems';
    const q = String(req.query.q || '').trim();
    const filter = q ? { order_code: q } : {};
    let rows = await mdb.collection('notification_log').find(filter).toArray();
    let groups = groupMessages(rows);
    const bad = (r) => r && (r.status === 'failed' || r.status === 'not_configured');
    if (onlyProblems) groups = groups.filter(g => bad(g.email) || bad(g.whatsapp));
    res.render('admin/notifications', { groups: groups.slice(0, 200), STATUS_LABEL, EVENT_LABEL, onlyProblems, q,
      ok: req.query.ok || '', err: req.query.err || '', csrfToken: res.locals.csrfToken,
      emailReady: require('../../mailer').isConfigured(), waReady: require('../../whatsapp').isConfigured() });
  }));

  app.post('/admin/notifications/:id/retry', requireAdmin, ah(async (req, res) => {
    const r = await notifier.retry(req.params.id);
    audit.log(req, 'notification.retry', 'notification', req.params.id, { result: r.status || r.error });
    const back = String(req.body.back || '/admin/notifications');
    const safeBack = back.startsWith('/admin/') ? back : '/admin/notifications';
    const sep = safeBack.indexOf('?') === -1 ? '?' : '&';
    res.redirect(safeBack + sep + (r.status === 'sent' ? 'ok=' + encodeURIComponent('Message sent.') : 'err=' + encodeURIComponent(r.error || 'The service did not accept the message. See the reason in the list.')));
  }));
};
module.exports.groupMessages = groupMessages;
