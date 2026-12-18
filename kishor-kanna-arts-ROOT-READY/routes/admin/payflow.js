// Admin: per-order payment workflow page and actions (confirm order, verify/reject UPI payments, production,
// balance request, cancel). The cross-order "pending verifications" queue is built on top of the same service.
const db = require('../../db');
const audit = require('../../services/audit');
const orderflow = require('../../services/orderflow');
const manualpay = require('../../services/manualpay');
const wf = require('../../services/workflow');
const ledger = require('../../services/ledger');
const originals = require('../../services/originals');
const privateUpload = require('../../services/privateupload');
const notifier = require('../../services/notifier');
const artworkShare = require('../../services/artwork-share');
const paymentShare = require('../../services/payment-share');
const { groupMessages } = require('./notifications');
const { ah, requireAdmin } = require('../../services/helpers');

module.exports = function registerPayflowRoutes(app) {
  const back = (res, id, kind, text, to) => res.redirect(`${to && String(to).startsWith('/admin/') ? String(to) : '/admin/orders/' + id + '/flow'}?${kind}=${encodeURIComponent(text)}`);
  const loadOrder = async (id) => db.normalize(await db.findById('orders', id));
  const adminName = (req) => (req && req.session && req.session.adminUser) || process.env.ADMIN_USERNAME || 'admin';
  const money = (m) => '₹' + (m / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Runs a flow action, turning expected problems into a friendly message instead of an error page.
  const run = (fn, okText) => ah(async (req, res) => {
    const order = await loadOrder(req.params.id);
    if (!order) return res.redirect('/admin/orders');
    try {
      const out = await fn(order, req, { siteUrl: res.locals.siteUrl });
      audit.log(req, 'flow.' + (out && out.audit || 'action'), 'order', order.id, { to: out && out.to, conflict: !!(out && out.conflict) || undefined });
      // Money arrived for an original somebody else already owns: never shown as a success.
      if (out && out.conflict) return back(res, order.id, 'err', out.message || 'This original artwork is no longer available. Cancel this order to refund the customer.', req.body && req.body.back);
      return back(res, order.id, 'ok', typeof okText === 'function' ? okText(out) : okText, req.body && req.body.back);
    } catch (e) {
      if (e && e.userMessage) return back(res, order.id, 'err', e.userMessage, req.body && req.body.back);
      const known = { ALREADY_DECIDED: 'That payment was already decided.', NOT_FOUND: 'Payment record not found.', AMOUNT_REQUIRED: 'Enter the amount you actually received in the bank.', REASON_REQUIRED: 'Please write a reason for the customer.', MISMATCH: 'That payment does not belong to this order.',
        // typing in a UTR the customer sent on WhatsApp (the record-utr route below)
        INVALID_UTR: 'That does not look like a UTR number. A UTR is usually 12 digits (8 to 22 letters and numbers, no other signs).',
        DUPLICATE_UTR: 'This UTR was already used for another payment. Check the number and try again.',
        ALREADY_SUBMITTED: 'A payment is already waiting for your bank check on this order. Approve or reject it below first.' };
      if (e && known[e.code]) return back(res, order.id, 'err', known[e.code], req.body && req.body.back);
      throw e;
    }
  });

  app.get('/admin/orders/:id/flow', requireAdmin, ah(async (req, res) => {
    const order = await loadOrder(req.params.id);
    if (!order) return res.redirect('/admin/orders');
    const flow = wf.deriveFlowStatus(order);
    const total = orderflow.totalMinorOf(order);
    const received = await orderflow.receivedMinor(order);
    const payments = (await manualpay.listForOrder(order.id)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map(p => Object.assign({}, p, { screenshot_link: privateUpload.signedScreenshotUrl(p.screenshot_url) }));
    // Payment history: every verified payment and refund on record for this order, oldest first, from the ledger.
    const history = ledger.historyOf(await ledger.listForOrder(order.id));
    const stage = wf.stageForStatus(flow, order.rejected_stage);
    const stageDue = stage ? await orderflow.dueFor(order, stage) : 0;
    // A ready-made original: who has it reserved or sold, so the admin can see it before confirming or verifying.
    let original = null;
    if (originals.isOriginalOrder(order)) {
      const art = db.normalize(await db.findById('artworks', order.artwork_id));
      const holder = art && art.reserved_by_order ? String(art.reserved_by_order) : '';
      original = { title: order.artwork_title || (art && art.title) || 'Original artwork', missing: !art, status: art ? originals.statusOf(art) : 'missing',
        heldByThisOrder: !!holder && holder === order.id, until: art && art.reserved_until || null,
        soldToThisOrder: !!(art && art.sold && ((art.sold_to_order && String(art.sold_to_order) === order.id) || order.original_lock)),
        holderOrderCode: '' };
      if (holder && holder !== order.id) { const other = db.normalize(await db.findById('orders', holder)); original.holderOrderCode = other ? other.order_code : ''; }
    }
    res.render('admin/order-flow', {
      original, history, order, flow, total, received, balance: Math.max(0, total - received), money,
      advanceDue: order.advance_due_minor || 0, payments, messageGroups: groupMessages(await notifier.listForOrder(order.id)), stageDue,
      // The box for a UTR the customer sent on WhatsApp: only while the order is really waiting for that payment.
      canRecordUtr: !!(stage && wf.canSubmitPayment(flow, stage, order.rejected_stage) && stageDue > 0),
      next: wf.TRANSITIONS[flow] || [], ok: req.query.ok || '', err: req.query.err || '', csrfToken: res.locals.csrfToken,
      // "Send on WhatsApp": only while the customer is waiting to approve the photo that was sent (services/artwork-share.js).
      waArtwork: artworkShare.share(order, res.locals.settings && res.locals.settings.site_name),
      // "Send payment details": only while the customer owes the advance or the balance (services/payment-share.js).
      waPay: await paymentShare.share(order, { siteName: res.locals.settings && res.locals.settings.site_name })
    });
  }));

  app.post('/admin/orders/:id/flow/confirm', requireAdmin, run((o, req, c) => orderflow.confirmOrder(o, adminName(req), c).then(r => Object.assign(r, { audit: 'confirmed' })), 'Order confirmed. The customer can now pay the advance.'));
  app.post('/admin/orders/:id/flow/start-production', requireAdmin, run((o, req, c) => orderflow.startProduction(o, adminName(req), c).then(r => Object.assign(r, { audit: 'production_started' })), 'Artwork is now in production.'));
  app.post('/admin/orders/:id/flow/artwork-completed', requireAdmin, run((o, req, c) => orderflow.markArtworkCompleted(o, adminName(req), c).then(r => Object.assign(r, { audit: 'artwork_completed' })), 'Artwork marked as completed.'));
  app.post('/admin/orders/:id/flow/request-balance', requireAdmin, run((o, req, c) => orderflow.requestBalance(o, adminName(req), c).then(r => Object.assign(r, { audit: 'balance_requested' })), 'Balance requested. The customer can now pay it.'));

  // "The customer sent me the UTR on WhatsApp": the artist types it in. The payment message sent on WhatsApp has no website link, so this is how a
  // customer who paid from their own UPI app gets recorded. It is saved exactly like a UTR the customer typed on the website (services/orderflow.js
  // submitPayment): it waits for the bank check just below, and nothing is approved here.
  app.post('/admin/orders/:id/flow/record-utr', requireAdmin, run(async (o, req, c) => {
    const flow = wf.deriveFlowStatus(o);
    const stage = wf.stageForStatus(flow, o.rejected_stage);
    if (!stage || !wf.canSubmitPayment(flow, stage, o.rejected_stage)) { const e = new Error('NOT_ACCEPTING'); e.userMessage = 'This order is not waiting for a payment right now, so there is no UTR to save.'; throw e; }
    try { await orderflow.submitPayment(o, stage, { utr: req.body.utr, byAdmin: adminName(req) }, c); }
    catch (e) {
      // The refusal for a piece somebody else has is written for a customer ("please do not pay"). The artist is told what to do instead
      // (the Original artwork box at the top of this page says who has it).
      if (e && e.code === 'ORIGINAL_UNAVAILABLE') e.userMessage = 'This original artwork is no longer free for this customer (it was bought by, or is held for, another customer). The UTR was not saved. If the customer already paid, cancel this order to refund them.';
      throw e;
    }
    return { audit: 'utr_recorded', to: stage === 'advance' ? 'Advance Payment Verification' : 'Balance Payment Verification' };
  }, 'UTR saved. Now check your bank, then approve the payment below.'));

  app.post('/admin/orders/:id/flow/verify/:pid', requireAdmin, run(async (o, req, c) => {
    const verifiedMinor = ledger.toMinor(req.body.verified_amount);
    const r = await orderflow.verifySubmission(o, req.params.pid, { verifiedMinor, note: req.body.note, admin: adminName(req) }, c);
    r.audit = 'payment_verified';
    return r;
  }, (r) => r.overpaidMinor > 0 ? `Payment verified. The customer paid ${money(r.overpaidMinor)} too much: refund or credit it. Order is now: ${r.to}.` : `Payment verified. Order is now: ${r.to}.`));

  app.post('/admin/orders/:id/flow/reject/:pid', requireAdmin, run(async (o, req, c) => {
    const r = await orderflow.rejectSubmission(o, req.params.pid, { note: req.body.note, admin: adminName(req) }, c);
    return { audit: 'payment_rejected', to: 'Payment Rejected', r };
  }, 'Payment rejected. The customer can submit it again.'));

};
