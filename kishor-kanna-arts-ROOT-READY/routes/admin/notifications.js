// Admin: delivery log for customer messages. Email and WhatsApp are shown side by side with their own status,
// failures keep their error text, and any failed or skipped message can be retried.
const outbox = require('../../services/outbox');
const notify = require('../../notify');
const mailer = require('../../mailer');
const whatsapp = require('../../whatsapp');
const { ah, requireAdmin } = require('../../services/helpers');

module.exports = function registerNotificationRoutes(app) {
  const back = (res, query, msg, type) => res.redirect('/admin/notifications?' + (query ? query + '&' : '') + 'type=' + (type || 'ok') + '&msg=' + encodeURIComponent(msg));

  app.get('/admin/notifications', requireAdmin, ah(async (req, res) => {
    const orderCode = String(req.query.order || '').trim().slice(0, 40);
    const events = await outbox.listEvents({ orderCode: orderCode || undefined, onlyProblems: req.query.problems === '1', limit: 300 });
    res.render('admin/notifications', {
      events, orderCode, problems: req.query.problems === '1',
      csrfToken: (req.session && req.session.csrfToken) || res.locals.csrfToken,
      flash: req.query.msg || '', flashType: req.query.type || 'ok',
      emailReady: mailer.isConfigured(), waReady: whatsapp.isConfigured(),
      waWebhookReady: !!(process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_APP_SECRET),
      templates: notify.templateDocs()
    });
  }));

  app.post('/admin/notifications/:id/retry', requireAdmin, ah(async (req, res) => {
    const r = await outbox.retry(req.params.id);
    if (r.ok) outbox.kick();
    back(res, req.body.back || '', r.ok ? 'Queued again. It will be sent within a minute.' : r.error, r.ok ? 'ok' : 'warn');
  }));

  app.post('/admin/notifications/retry-all', requireAdmin, ah(async (req, res) => {
    const r = await outbox.retryAllFailed();
    if (r.count) outbox.kick();
    back(res, '', r.count ? `${r.count} failed message(s) queued again.` : 'There are no failed messages.', 'ok');
  }));
};
