// [P1] Custom quote workflow: quote_requested -> quote_sent -> quote_accepted -> payment_pending -> (webhook) production.
// Acceptance locks the approved price and scope as a snapshot; nothing is guessed automatically.
const crypto = require('crypto');
const db = require('../db');
const razorpay = require('../razorpay');
const audit = require('../services/audit');
const outbox = require('../services/outbox');
const { trackLimiter } = require('../services/limiters');
const { ah, csrfCheck, escapeHtml, requireAdmin } = require('../services/helpers');

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const inr = (rupees) => '₹' + Number(rupees).toLocaleString('en-IN');
const OPEN = ['quote_requested', 'quote_sent', 'quote_accepted', 'payment_pending'];

module.exports = function registerQuoteRoutes(app) {

  // ---------- Admin ----------
  app.get('/admin/quotes', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    // The Dashboard card "Price requests to answer" opens ?stage=requested, so the card's number matches the rows shown here.
    const onlyRequests = req.query.stage === 'requested';
    const orders = await mdb.collection('orders').find({ quote_status: onlyRequests ? 'quote_requested' : { $in: OPEN } }).sort({ created_at: -1 }).limit(100).toArray();
    res.render('admin/ops-log', {
      active: 'quotes', title: 'Custom Quotes', flash: req.query.msg || '',
      intro: 'Orders that need a price from you. Send a quote with the exact scope; the customer accepts online, which locks the price and creates the payment link.',
      formHtml: `<p>Show: ${onlyRequests ? '<a href="/admin/quotes">all open quotes</a> · <strong>only price requests to answer</strong>' : '<strong>all open quotes</strong> · <a href="/admin/quotes?stage=requested">only price requests to answer</a>'}</p>`,
      cols: ['Order', 'Customer', 'Request', 'Status', 'Quote'],
      rows: orders.map(o => [o.order_code, `${o.name || ''} ${o.phone || ''}`, `${o.art_type || ''} / ${o.size || ''} / faces ${o.faces_count || 1} / ${o.frame || 'No Frame'} — ${(o.notes || '').slice(0, 100)}`, o.quote_status,
        o.quote_status === 'quote_requested' || o.quote_status === 'quote_sent'
          ? { html: `<form method="POST" action="/admin/orders/${o._id}/quote" style="display:flex;gap:4px;flex-wrap:wrap;">
              <input name="amount" placeholder="Price ₹" value="${o.quote ? Math.round(o.quote.amount_minor / 100) : ''}" required style="width:90px;padding:5px;">
              <input name="scope" placeholder="Exactly what is included (size, faces, frame, finish)" value="${escapeHtml((o.quote && o.quote.scope) || '')}" required minlength="10" style="min-width:220px;padding:5px;">
              <input name="valid_days" value="7" style="width:50px;padding:5px;" title="Valid for (days)">
              <button class="btn btn-primary btn-sm">${o.quote_status === 'quote_sent' ? 'Re-send quote' : 'Send quote'}</button></form>` }
          : (o.quote ? `${inr(o.quote.amount_minor / 100)} (locked)` : '')])
    });
  }));

  app.post('/admin/orders/:id/quote', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/quotes?msg=' + encodeURIComponent('Order not found.'));
    if (!['quote_requested', 'quote_sent'].includes(order.quote_status)) return res.redirect('/admin/quotes?msg=' + encodeURIComponent('This quote is already accepted, so the price and scope are locked.'));
    const amount = Math.round(parseFloat(String(req.body.amount || '').replace(/[^0-9.]/g, '')));
    const scope = String(req.body.scope || '').trim().slice(0, 600);
    const validDays = Math.min(30, Math.max(1, parseInt(req.body.valid_days, 10) || 7));
    if (!(amount > 0) || scope.length < 10) return res.redirect('/admin/quotes?msg=' + encodeURIComponent('Enter a price and a clear scope (at least 10 characters).'));
    const token = crypto.randomBytes(24).toString('hex');
    const quote = {
      amount_minor: amount * 100, scope,
      snapshot: { art_type: order.art_type, size: order.size, frame: order.frame || 'No Frame', faces_count: order.faces_count || 1, country: order.country || 'India', notes: order.notes || '' },
      token_hash: hashToken(token), sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + validDays * 86400000).toISOString()
    };
    await db.updateById('orders', order.id, { quote, quote_status: 'quote_sent' });
    audit.log(req, 'quote.sent', 'order', order.id, { amount, validDays });
    const url = `${res.locals.siteUrl}/quote/${token}`;
    if (order.email) await outbox.enqueueMail({ to: order.email, kind: 'quote', dedupeKey: `quote:${order.id}:${quote.token_hash.slice(0, 12)}`,
      subject: `Your quote for order ${order.order_code}`,
      html: `<p>Hi ${escapeHtml(order.name || '')},</p><p>Your quote is ${inr(amount)}.</p><p><b>Included:</b> ${escapeHtml(scope)}</p><p><a href="${url}">Review and accept your quote</a> (valid for ${validDays} days).</p>` });
    res.redirect('/admin/quotes?msg=' + encodeURIComponent(order.email ? 'Quote emailed.' : 'Quote saved. Customer has no email: share this link: ' + url));
  }));

  // ---------- Customer ----------
  async function loadQuote(token) {
    const mdb = await db.getDB();
    const order = await mdb.collection('orders').findOne({ 'quote.token_hash': hashToken(token) });
    return order ? db.normalize(order) : null;
  }
  const page = (req, res, order, extra) => {
    const expired = order && order.quote_status === 'quote_sent' && new Date(order.quote.expires_at) < new Date();
    res.render('quote', Object.assign({ order, expired, token: req.params.token, inr }, extra || {}));
  };

  app.get('/quote/:token', trackLimiter, ah(async (req, res) => { page(req, res, await loadQuote(req.params.token)); }));

  app.post('/quote/:token/accept', trackLimiter, csrfCheck, ah(async (req, res) => {
    const order = await loadQuote(req.params.token);
    if (!order) return page(req, res, null);
    const mdb = await db.getDB();
    // Atomic: only a live, unexpired, still-"sent" quote can be accepted, and only once.
    const r = await mdb.collection('orders').updateOne(
      { _id: new db.ObjectId(order.id), quote_status: 'quote_sent', 'quote.expires_at': { $gt: new Date().toISOString() } },
      { $set: { quote_status: 'quote_accepted', 'quote.accepted_at': new Date().toISOString(), estimated_price: String(order.quote.amount_minor / 100), quote_locked: true } });
    if (r.modifiedCount !== 1) return page(req, res, await loadQuote(req.params.token));
    const s = res.locals.settings;
    const pct = parseFloat(s.checkout_advance_percent); const percent = isNaN(pct) ? 100 : pct;
    const payAmount = Math.round(order.quote.amount_minor / 100 * percent / 100);
    // Manual UPI is the active payment method: the admin confirms the order, then the customer pays on /pay.
    const ONLINE_GATEWAY_CHECKOUT = false;
    if (ONLINE_GATEWAY_CHECKOUT && payAmount > 0 && razorpay.isConfigured()) {
      try {
        const link = await razorpay.createPaymentLink({ amount: String(payAmount), description: `${percent >= 100 ? 'Payment' : 'Advance payment'} - ${order.order_code}`,
          name: order.name, phone: order.phone, email: order.email, referenceId: `${order.order_code}-quote-${Date.now()}`,
          callbackUrl: `${res.locals.siteUrl}/track-order?order_code=${encodeURIComponent(order.order_code)}` });
        if (link) {
          await db.updateById('orders', order.id, { status: 'Confirmed', payment_status: 'pending', quote_status: 'payment_pending', advance_amount: String(payAmount), advance_payment_link: link.short_url, advance_payment_link_id: link.id, advance_paid: false });
          return res.redirect(link.short_url);
        }
      } catch (e) { console.error('[quote] payment link failed:', req.id, e.message); }
    }
    page(req, res, await loadQuote(req.params.token), { notice: 'Quote accepted. We will confirm your order and send you the payment details shortly.' });
  }));

  app.post('/quote/:token/decline', trackLimiter, csrfCheck, ah(async (req, res) => {
    const order = await loadQuote(req.params.token);
    if (!order) return page(req, res, null);
    const mdb = await db.getDB();
    await mdb.collection('orders').updateOne({ _id: new db.ObjectId(order.id), quote_status: 'quote_sent' }, { $set: { quote_status: 'quote_declined' } });
    page(req, res, await loadQuote(req.params.token), { notice: 'Thanks for letting us know. Contact us if you would like a different scope.' });
  }));
};
