// Meta WhatsApp Cloud API webhook: delivery receipts (delivered / read / failed) for messages we sent.
// Callback URL to register in the Meta app: https://YOUR-DOMAIN/webhooks/whatsapp
// Needs WHATSAPP_VERIFY_TOKEN (any secret string you choose) and WHATSAPP_APP_SECRET (Meta app secret).
const { ah } = require('../services/helpers');
const outbox = require('../services/outbox');
const wahook = require('../services/wahook');

module.exports = function registerWhatsAppWebhook(app) {
  // One-time subscription handshake.
  app.get('/webhooks/whatsapp', (req, res) => {
    const token = process.env.WHATSAPP_VERIFY_TOKEN;
    if (token && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === token) return res.status(200).send(String(req.query['hub.challenge'] || ''));
    res.sendStatus(403);
  });

  app.post('/webhooks/whatsapp', ah(async (req, res) => {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (!secret) { console.warn('[webhooks/whatsapp] WHATSAPP_APP_SECRET is not set - receipts ignored'); return res.sendStatus(503); }
    if (!wahook.verifySignature(req.rawBody, req.get('x-hub-signature-256'), secret)) {
      console.warn('[webhooks/whatsapp] Invalid or missing signature - ignoring');
      return res.sendStatus(401);
    }
    for (const st of wahook.extractStatuses(req.body)) {
      try { await outbox.applyWhatsAppStatus(st.id, st.status, st.errorText, st.at); }
      catch (e) { console.error('[webhooks/whatsapp] could not apply status:', e.message); }
    }
    res.sendStatus(200);
  }));
};
