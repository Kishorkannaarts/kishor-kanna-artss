// Admin: orders, payments, shipping, customers, abandoned orders, gift reminders
const db = require('../../db');
const mailer = require('../../mailer');
const notify = require('../../notify');
const razorpay = require('../../razorpay');
const referral = require('../../referral');
const { ORDER_STATUSES, ah, csrfCheck, escapeHtml, memoryUpload, renderTemplate, requireAdmin, toCsv } = require('../../services/helpers');
const photoVault = require('../../services/photo-vault');   // the photos of an order are private (see the top of that file)
const { sendAbandonedReminder, sendGiftReminder } = require('../../services/cron');
const { renderEmailTemplate } = require('../../services/email-links');

const audit = require('../../services/audit');
const orderflow = require('../../services/orderflow');
const trackLink = require('../../services/track-link');
const artworkShare = require('../../services/artwork-share');
const paymentShare = require('../../services/payment-share');
const shippingShare = require('../../services/shipping-share');
const reviewShare = require('../../services/review-share');
const reviewLink = require('../../services/review-link');
const upiSvc = require('../../services/upi');
const paymentConfig = require('../../services/paymentconfig');
const ledger = require('../../services/ledger');
const originals = require('../../services/originals');
const reservations = require('../../services/reservations');
const { dispatchBlocked } = require('../../services/pure');
const dashboard = require('../../services/dashboard');
const invoiceSvc = require('../../services/invoice');
const notifier = require('../../services/notifier');
const { inr } = require('../../services/money');
const pricing = require('../../services/pricing');
const parcelLabel = require('../../services/label');
const couriers = require('../../services/couriers');
const arrival = require('../../services/arrival');
const orderNotes = require('../../services/order-notes');

// When a parcel is expected to arrive, as a short date range such as "23\u201327 Dec": the day it was sent plus the delivery days typed in
// Admin > Delivery & Extra Charges for the customer's country group. '' when none were typed (nothing is added to the message then) or the last day has passed.
// It can never fail the page or the shipping step it is part of.
function arrivalText(cfg, order, sentMs) {
  try { const due = arrival.expected(sentMs, pricing.deliveryRange(cfg, order.country)); return due ? due.label : ''; } catch (e) { return ''; }
}

// Which orders the Orders page is showing: the search box, the status, the month and the Dashboard card (?show=) all together.
// The list AND the "Download CSV" button use this, so the spreadsheet always holds exactly the orders the page lists and the two can never disagree.
// Only plain text is accepted from the address bar (a trick such as ?status[$ne]=x is ignored, never passed on to the database).
async function selectOrders(req, res) {
  const text = (v) => (typeof v === 'string' ? v : '');
  const q = text(req.query.q).trim();
  const status = text(req.query.status);
  const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
  const filter = {};
  if (status) filter.status = status;
  if (q) {
    const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ order_code: re }, { name: re }, { phone: re }, { email: re }];
  }
  const sortOpt = sort === 'oldest' ? { created_at: 1 } : { created_at: -1 };
  // ?show= and ?month= come from the Dashboard cards. They use the SAME rules as the Dashboard numbers
  // (services/dashboard.js), so a card that says 3 opens a list of exactly 3 orders.
  const show = typeof req.query.show === 'string' && Object.prototype.hasOwnProperty.call(dashboard.SHOW_LABELS, req.query.show) ? req.query.show : '';
  const month = typeof req.query.month === 'string' && dashboard.isMonthKey(req.query.month) ? req.query.month : '';
  const needsAllMoney = show === 'unpaid';        // "money still to collect" must look at every order's payments
  let matching = db.normalize(await db.find('orders', filter, sortOpt));
  // The payment ledger (UPI checks, Razorpay) is where orders on the UPI workflow keep what was paid.
  const loadLedger = (ids) => (needsAllMoney
    ? db.find('payment_transactions', {}, { created_at: 1 }, 0, { order_id: 1, type: 1, amount_minor: 1 })
    : db.find('payment_transactions', { order_id: { $in: ids } }, { created_at: 1 }, 0, { order_id: 1, type: 1, amount_minor: 1 })
  ).catch(() => []);
  const ledAll = needsAllMoney ? dashboard.ledgerIndex(await loadLedger([])) : null;
  // rangeOf / nowMs: how the "parcels running late" filter and the late badge on each row find a late parcel (services/dashboard.js parcelLate).
  const parcelCtx = { nowMs: Date.now(), rangeOf: (o) => pricing.deliveryRange(res.locals.pricingCfg, o.country) };
  if (show || month) matching = dashboard.filterOrders(matching, { show, month }, Object.assign({ today: dashboard.istDay(new Date()), led: ledAll || {} }, parcelCtx));
  return { q, status, sort, show, month, matching, ledAll, loadLedger, parcelCtx };
}

module.exports = function registerAdminOrdersRoutes(app) {


  // ---- Orders ----
  app.get('/admin/orders', requireAdmin, ah(async (req, res) => {
    const { q, status, sort, show, month, matching, ledAll, loadLedger, parcelCtx } = await selectOrders(req, res);
    const perPage = 20;
    const totalMatching = matching.length;
    const pages = Math.max(1, Math.ceil(totalMatching / perPage));
    const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    const pageOrders = matching.slice((page - 1) * perPage, page * perPage);
    const ledPage = ledAll || dashboard.ledgerIndex(await loadLedger(pageOrders.map((o) => o.id)));
    // Customers who were asked to pay and have not: a WhatsApp message with the amount, the UPI ID and the Order ID to write in the note (services/payment-share.js).
    // The shop's UPI details are read once for the whole page; orders that are not waiting for a payment cost nothing.
    let payInfo = null;
    try { payInfo = upiSvc.publicPaymentInfo(await paymentConfig.getConfig()); } catch (e) { payInfo = null; }
    const payShares = await Promise.all(pageOrders.map((o) => paymentShare.share(o, { siteName: res.locals.settings.site_name, info: payInfo })));
    // Customers who were sent their finished artwork and have not answered: how many days, and a WhatsApp message that tells them how to open it on the website (services/artwork-share.js).
    const orders = pageOrders.map((o, i) => Object.assign({}, o, { _money: dashboard.moneyOf(o, ledPage[o.id]), _placed: dashboard.istStamp(o.created_at),
      _waiting: artworkShare.waitingWords(o), _wa: artworkShare.share(o, res.locals.settings.site_name), _waPay: payShares[i],
      _waShip: shippingShare.share(o, res.locals.settings.site_name, arrivalText(res.locals.pricingCfg, o, arrival.shippedAtMs(o))),
      _waReview: reviewShare.share(o, res.locals.settings.site_name),
      _photoDel: photoVault.deleteState(o),     // 'can' / 'requested' (the customer asked) / 'done' / 'none': the "Delete photos" button
      _late: dashboard.parcelWords(dashboard.parcelLate(o, parcelCtx)) }));
    // Private notes (services/order-notes.js): read for the orders on this page only. A problem reading them never stops the page.
    let notes = {};
    try { notes = await orderNotes.forOrders(pageOrders.map((o) => o.id)); } catch (e) { notes = {}; }
    orders.forEach((o) => { o._note = notes[o.id] ? notes[o.id].note : ''; });
    const everyOrder = db.normalize(await db.find('orders', {}, { created_at: -1 }, 0, { status: 1, created_at: 1 }));
    const statusTotals = { all: everyOrder.length };
    ORDER_STATUSES.forEach(st => { statusTotals[st] = everyOrder.filter(o => o.status === st).length; });
    res.render('admin/orders', { orders, q, status, sort, show, month, showText: dashboard.showLabel(show, month), statuses: ORDER_STATUSES, statusTotals, months: dashboard.monthChoices(everyOrder, month), page, pages, totalMatching,
      notice: String(req.query.notice || '').slice(0, 300), noticeWarn: req.query.warn === '1' });
  }));

  // Download orders as a spreadsheet-friendly CSV. It holds exactly the orders the Orders page lists for the same search, status, month and Dashboard card,
  // in the same order. "Placed" is the India date and time (the month a customer's order belongs to is its India month).
  app.get('/admin/orders/export', requireAdmin, ah(async (req, res) => {
    const { matching, month } = await selectOrders(req, res);
    const rows = matching.map(o => [o.order_code, dashboard.istDateTime(o.created_at), o.name, o.phone, o.email, o.art_type, o.size, o.status, o.estimated_price,
      o.advance_amount, o.advance_paid ? 'Yes' : 'No', o.balance_amount, o.balance_paid ? 'Yes' : 'No', o.expenses, o.delivery_date,
      [o.address_line, o.city, o.state, o.pincode].filter(Boolean).join(', '), o.country, o.shipping_charge, o.frame, o.courier_name, o.tracking_number]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=orders-' + (month || dashboard.istDay(new Date())) + '.csv');
    res.send(toCsv(['Order ID','Placed (India time)','Customer','Phone','Email','Art type','Size','Status','Price','Advance','Advance paid','Balance','Balance paid','Expenses','Delivery date','Address','Country','Delivery charge','Frame','Courier','Tracking no.'], rows));
  }));

  // ---- Customers (registered accounts, not guest checkouts) ----
  app.get('/admin/customers', requireAdmin, ah(async (req, res) => {
    const q = (req.query.q || '').trim();
    const filter = {};
    if (q) {
      const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: re }, { email: re }, { phone: re }];
    }
    const customers = db.normalize(await db.find('customers', filter, { created_at: -1 }));

    // Pull every order placed by any of these customers in one query, then
    // group counts/totals in JS — same lightweight approach used elsewhere in
    // this app rather than a Mongo aggregation pipeline.
    const emails = customers.map(c => (c.email || '').toLowerCase()).filter(Boolean);
    const orders = emails.length ? await db.find('orders', { email: { $in: emails } }, { created_at: -1 }) : [];
    const statsByEmail = {};
    orders.forEach(o => {
      const key = (o.email || '').toLowerCase();
      if (!key) return;
      if (!statsByEmail[key]) statsByEmail[key] = { count: 0, total: 0, lastOrderAt: o.created_at };
      statsByEmail[key].count += 1;
      statsByEmail[key].total += parseFloat(o.estimated_price) || 0;
      // orders were fetched newest-first, so the first one seen per email is the latest
    });

    const customersWithStats = customers.map(c => {
      const stats = statsByEmail[(c.email || '').toLowerCase()] || { count: 0, total: 0, lastOrderAt: null };
      return { ...c, order_count: stats.count, total_spent: stats.total, last_order_at: stats.lastOrderAt };
    });

    res.render('admin/customers', { customers: customersWithStats, q });
  }));

  app.get('/admin/customers/export', requireAdmin, ah(async (req, res) => {
    const customers = db.normalize(await db.find('customers', {}, { created_at: -1 }));
    const rows = customers.map(c => [c.name, c.email, c.phone, c.wallet_balance || 0, c.referral_code, c.created_at]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=customers-' + new Date().toISOString().slice(0, 10) + '.csv');
    res.send(toCsv(['Name','Email','Phone','Wallet balance','Referral code','Joined'], rows));
  }));

  app.post('/admin/orders/:id/status', requireAdmin, ah(async (req, res) => {
    const before = db.normalize(await db.findById('orders', req.params.id));   // what the order was, before this change
    if (req.body.status === 'Shipped') {
      const o = db.normalize(await db.findById('orders', req.params.id));
      const why = dispatchBlocked(o);
      if (why) return res.redirect('/admin/production?msg=' + encodeURIComponent(`${o.order_code} cannot be shipped yet: ${why}. Complete QC, or record an authorised override.`));
      // Older orders (no workflow status) are checked for full payment here; workflow orders are checked by orderflow.transition below.
      if (o && !o.flow_status) { const pay = await orderflow.dispatchGate(o); if (pay) return res.redirect('/admin/production?msg=' + encodeURIComponent(`${o.order_code} cannot be shipped yet: ${pay}.`)); }
    }
    {
      // Orders on the UPI workflow may only change status through the checked workflow (full payment before dispatch, etc.).
      const o2 = db.normalize(await db.findById('orders', req.params.id));
      if (o2 && o2.flow_status) {
        const viaFlow = { 'Packing': 'Packing', 'Shipped': 'Shipped', 'Delivered': 'Delivered', 'Cancelled': 'Order Cancelled' };
        const passThrough = ['Artwork Sent - Awaiting Confirmation', 'Customer Confirmed', 'Date Rejected - Awaiting Reply'];
        if (viaFlow[req.body.status]) {
          try { await orderflow.transition(o2, viaFlow[req.body.status], { by: 'admin' }); }
          catch (e) { if (e.userMessage) return res.redirect('/admin/orders/' + o2.id + '/flow?err=' + encodeURIComponent(e.userMessage)); throw e; }
        } else if (passThrough.indexOf(req.body.status) === -1) {
          return res.redirect('/admin/orders/' + o2.id + '/flow?err=' + encodeURIComponent('Use the buttons on this page to move this order forward.'));
        }
      }
    }
    await db.updateById('orders', req.params.id, { status: req.body.status });
    audit.log(req, 'order.status', 'order', req.params.id, { status: req.body.status });
    // What to tell the admin on the orders page when money or a coupon moved because of this change.
    let notice = '';
    let noticeWarn = false;
    // [P0] Cancelling frees the one-of-a-kind artwork for sale again (releases the unique lock).
    if (req.body.status === 'Cancelled') {
      // The reservation is given back at once; the piece itself goes back on sale only when no money is being held for the order.
      try { await reservations.releaseOnCancel(db.normalize(await db.findById('orders', req.params.id))); }
      catch (e) { console.error('[order] could not release the original of order', req.params.id + ':', e.message); }
      // The wallet credit and the coupon use this order had taken go back (once, however many times Cancelled is pressed).
      try {
        const back = await referral.releaseOrderCredits(db.normalize(await db.findById('orders', req.params.id)));
        if (back.wallet) notice = `${(before && before.order_code) || 'The order'} cancelled. ${inr(back.wallet)} wallet credit was returned to the customer.`;
      } catch (e) {
        console.error('[order] could not give back wallet/coupon for order', req.params.id + ':', e.message);
        notice = 'The order was cancelled, but its wallet credit could not be returned automatically. Please check this customer.'; noticeWarn = true;
      }
    } else if (before && before.status === 'Cancelled') {
      // "It was a mistake": the order is live again, so it takes its wallet credit and coupon use back.
      try {
        const again = await referral.reclaimOrderCredits(db.normalize(await db.findById('orders', req.params.id)));
        if (again.walletShort) {
          notice = `${before.order_code} is active again, but the customer has already spent the ${inr(again.walletShort)} wallet credit that came back when it was cancelled. Please check this order.`; noticeWarn = true;
        } else if (again.wallet) {
          notice = `${before.order_code} is active again. ${inr(again.wallet)} wallet credit was taken back from the customer's wallet.`;
        }
      } catch (e) {
        console.error('[order] could not take back wallet/coupon for order', req.params.id + ':', e.message);
        notice = 'The order is active again, but its wallet credit could not be taken back automatically. Please check this customer.'; noticeWarn = true;
      }
    }
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (order) {
      const s = res.locals.settings;
      const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
      const data = { name: order.name, order_code: order.order_code, status: order.status, track_url: trackUrl, site_name: s.site_name };
      // Orders on the UPI workflow get their (logged) messages from the workflow itself, so skip the generic one to avoid duplicates.
      if (order.email && !order.flow_status) {
        mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_status_update_subject, data), html: renderEmailTemplate(s.tmpl_status_update_body, data).replace(/\n/g, '<br>') });
      }
      if (!order.flow_status) notify.notifyOrder('status_update', order, data);
      if (order.flow_status && (order.status === 'Shipped' || order.status === 'Delivered')) {
        await orderflow.notifyEvent(order, order.status === 'Shipped' ? 'shipped' : 'delivered',
          { courier: order.courier_name, trackingNumber: order.tracking_number, trackingUrl: order.tracking_url, expectedArrival: order.status === 'Shipped' ? arrivalText(res.locals.pricingCfg, order, Date.now()) : '' },
          `${order.id}:${order.status.toLowerCase()}`, { siteUrl: res.locals.siteUrl });
      }
      // Referral reward: pays out the referrer's wallet credit the first time
      // the referred friend's order reaches "Delivered".
      if (order.status === 'Delivered' && order.customer_id) {
        referral.rewardIfEligible(order.customer_id).catch(err => console.error('[referral] reward failed:', err.message));
      }
    }
    res.redirect('/admin/orders' + (notice ? '?notice=' + encodeURIComponent(notice) + (noticeWarn ? '&warn=1' : '') : ''));
  }));

  app.get('/admin/orders/:id/advance', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    // Razorpay is replaced by UPI: any order that has no advance requested yet (including orders placed before the update) goes to the UPI workflow page.
    if (order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Confirm the order and verify payments on this page.'));
    if (!order.advance_amount && !order.advance_paid) return res.redirect('/admin/orders/' + order.id + '/flow');
    const est = parseFloat(order.estimated_price);
    const suggestedAmount = est ? (est * 0.5).toFixed(0) : null;
    res.render('admin/order-action', { order, actionType: 'advance', title: 'Request Advance Payment', actionUrl: `/admin/orders/${order.id}/advance`, defaultLink: res.locals.settings.default_payment_link, suggestedAmount, error: null });
  }));

  app.post('/admin/orders/:id/advance', requireAdmin, ah(async (req, res) => {
    const { amount } = req.body;
    let payment_link = (req.body.payment_link || '').trim();
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Confirm the order and verify payments on this page.'));
    if (!order.advance_amount && !order.advance_paid) return res.redirect('/admin/orders/' + order.id + '/flow');

    // If the admin left the link blank, auto-generate one via Razorpay instead
    // of requiring a manual paste every time.
    let advance_payment_link_id = null;
    if (!payment_link && razorpay.isConfigured()) {
      const link = await razorpay.createPaymentLink({
        amount,
        description: `Advance payment - ${order.order_code}`,
        name: order.name, phone: order.phone, email: order.email,
        referenceId: `${order.order_code}-advance-${Date.now()}`,
        callbackUrl: `${res.locals.siteUrl}/track-order?order_code=${encodeURIComponent(order.order_code)}`
      });
      if (link) { payment_link = link.short_url; advance_payment_link_id = link.id; }
    }
    if (!payment_link) {
      return res.render('admin/order-action', { order, actionType: 'advance', title: 'Request Advance Payment', actionUrl: `/admin/orders/${order.id}/advance`, defaultLink: res.locals.settings.default_payment_link, suggestedAmount: null, error: 'Enter a payment link, or configure Razorpay (see README) so one is generated automatically.' });
    }

    await db.updateById('orders', req.params.id, { status: 'Confirmed', payment_status: 'pending', advance_amount: amount, advance_payment_link: payment_link, advance_payment_link_id, advance_paid: false });
    audit.log(req, 'order.advance_link_created', 'order', req.params.id, { amount });
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, amount, payment_link, track_url: trackUrl, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_advance_subject, data), html: renderEmailTemplate(s.tmpl_advance_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('advance_requested', order, data);
    res.redirect('/admin/orders');
  }));

  app.post('/admin/orders/:id/advance-paid', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Confirm the order and verify payments on this page.'));
    if (order.order_type === 'original' && order.artwork_id) {
      const claim = await originals.claimOriginal(order);
      if (!claim.ok) {
        await originals.flagConflict(order);
        return res.redirect('/admin/orders');
      }
    }
    await db.updateById('orders', req.params.id, { advance_paid: true, status: 'In Progress', payment_status: 'advance_paid', manual_paid_at: new Date().toISOString(), manual_paid_by: 'admin' });
    audit.log(req, 'order.advance_paid_manual', 'order', req.params.id, { amount: order.advance_amount });
    ledger.recordPayment({ order, stage: 'advance', amountMinor: ledger.toMinor(order.advance_amount), provider: 'manual', providerEventId: null, providerRef: null, expectedMinor: null })
      .catch(e => console.error('[ledger] manual advance:', e.message));
    if (order.order_type === 'original' && order.artwork_id) await db.updateById('artworks', order.artwork_id, { sold: true });
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, status: 'In Progress', amount: order.advance_amount, track_url: trackUrl, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_status_update_subject, data), html: renderEmailTemplate(s.tmpl_status_update_body, data).replace(/\n/g, '<br>') });
    }
    if (process.env.NOTIFY_EMAIL) {
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_advance_paid_admin_subject, data), html: renderTemplate(s.tmpl_advance_paid_admin_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('advance_paid', order, data);
    res.redirect('/admin/orders');
  }));

  app.get('/admin/orders/:id/reject', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.render('admin/order-action', { order, actionType: 'reject', title: 'Reject & Ask For a New Date', actionUrl: `/admin/orders/${order.id}/reject`, defaultLink: '', suggestedAmount: null, error: null });
  }));

  app.post('/admin/orders/:id/reject', requireAdmin, ah(async (req, res) => {
    const { reason } = req.body;
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    await db.updateById('orders', req.params.id, { status: 'Date Rejected - Awaiting Reply' });
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, reason: reason || 'Requested date unavailable', track_url: trackUrl, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_reject_subject, data), html: renderEmailTemplate(s.tmpl_reject_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('rejected', order, data);
    res.redirect('/admin/orders');
  }));

  app.get('/admin/orders/:id/balance', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Confirm the order and verify payments on this page.'));
    let suggestedAmount = null;
    const est = parseFloat(order.estimated_price);
    const adv = parseFloat(order.advance_amount);
    if (est && adv) suggestedAmount = (est - adv).toFixed(0);
    res.render('admin/order-action', { order, actionType: 'balance', title: 'Request Balance (Final) Payment', actionUrl: `/admin/orders/${order.id}/balance`, defaultLink: res.locals.settings.default_payment_link, suggestedAmount, error: null });
  }));

  app.post('/admin/orders/:id/balance', requireAdmin, ah(async (req, res) => {
    const { amount } = req.body;
    let payment_link = (req.body.payment_link || '').trim();
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Confirm the order and verify payments on this page.'));

    let balance_payment_link_id = null;
    if (!payment_link && razorpay.isConfigured()) {
      const link = await razorpay.createPaymentLink({
        amount,
        description: `Balance payment - ${order.order_code}`,
        name: order.name, phone: order.phone, email: order.email,
        referenceId: `${order.order_code}-balance-${Date.now()}`,
        callbackUrl: `${res.locals.siteUrl}/track-order?order_code=${encodeURIComponent(order.order_code)}`
      });
      if (link) { payment_link = link.short_url; balance_payment_link_id = link.id; }
    }
    if (!payment_link) {
      const est = parseFloat(order.estimated_price);
      const adv = parseFloat(order.advance_amount);
      const suggestedAmount = (est && adv) ? (est - adv).toFixed(0) : null;
      return res.render('admin/order-action', { order, actionType: 'balance', title: 'Request Balance (Final) Payment', actionUrl: `/admin/orders/${order.id}/balance`, defaultLink: res.locals.settings.default_payment_link, suggestedAmount, error: 'Enter a payment link, or configure Razorpay (see README) so one is generated automatically.' });
    }

    await db.updateById('orders', req.params.id, { status: 'Completed', balance_amount: amount, balance_payment_link: payment_link, balance_payment_link_id, balance_paid: false });
    audit.log(req, 'order.balance_link_created', 'order', req.params.id, { amount });
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, amount, payment_link, track_url: trackUrl, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_balance_subject, data), html: renderEmailTemplate(s.tmpl_balance_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('balance_requested', order, data);
    res.redirect('/admin/orders');
  }));

  app.post('/admin/orders/:id/balance-paid', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (order && order.flow_status) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent('This order uses UPI payments. Verify payments on this page.'));
    await db.updateById('orders', req.params.id, { balance_paid: true });
    if (order) {
      const s = res.locals.settings;
      const data = { name: order.name, order_code: order.order_code, amount: order.balance_amount, site_name: s.site_name };
      if (process.env.NOTIFY_EMAIL) {
        mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_balance_paid_admin_subject, data), html: renderTemplate(s.tmpl_balance_paid_admin_body, data).replace(/\n/g, '<br>') });
      }
      notify.notifyOrder('balance_paid', order, data);
    }
    res.redirect('/admin/orders');
  }));

  app.post('/admin/orders/:id/expenses', requireAdmin, ah(async (req, res) => {
    await db.updateById('orders', req.params.id, { expenses: req.body.expenses || 0 });
    res.redirect('/admin/orders');
  }));

  // ---- Packing ----
  app.post('/admin/orders/:id/packing', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) { try { await orderflow.transition(order, 'Packing', { by: 'admin' }); } catch (e) { if (e.userMessage) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent(e.userMessage)); throw e; } }
    await db.updateById('orders', req.params.id, { status: 'Packing' });
    const s = res.locals.settings;
    const data = { name: order.name, order_code: order.order_code, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_packing_subject, data), html: renderEmailTemplate(s.tmpl_packing_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('packing', order, data);
    res.redirect('/admin/orders');
  }));

  // ---- Shipped (quick, no tracking details) ----
  app.post('/admin/orders/:id/shipped', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    { const why = dispatchBlocked(order); if (why) return res.redirect('/admin/production?msg=' + encodeURIComponent(`${order.order_code} cannot be shipped yet: ${why}. Complete QC, or record an authorised override.`)); }
    if (!order.flow_status) { const pay = await orderflow.dispatchGate(order); if (pay) return res.redirect('/admin/production?msg=' + encodeURIComponent(`${order.order_code} cannot be shipped yet: ${pay}.`)); }
    if (order.flow_status) { try { await orderflow.transition(order, 'Shipped', { by: 'admin' }); } catch (e) { if (e.userMessage) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent(e.userMessage)); throw e; } }
    await db.updateById('orders', req.params.id, { status: 'Shipped' });
    audit.log(req, 'order.shipped', 'order', req.params.id);
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, track_url: trackUrl, site_name: s.site_name };
    if (order.flow_status) {
      await orderflow.notifyEvent(order, 'shipped', { expectedArrival: arrivalText(res.locals.pricingCfg, order, Date.now()) }, `${order.id}:shipped`, { siteUrl: res.locals.siteUrl });
    } else {
      if (order.email) {
        await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_shipped_subject, data), html: renderEmailTemplate(s.tmpl_shipped_body, data).replace(/\n/g, '<br>') });
      }
      notify.notifyOrder('shipped', order, data);
    }
    res.redirect('/admin/orders');
  }));

  // ---- Tracking (adds courier + tracking number, use instead of/after "Mark as Sent") ----
  app.get('/admin/orders/:id/tracking', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.render('admin/tracking', { order, error: null });
  }));

  app.post('/admin/orders/:id/tracking', requireAdmin, ah(async (req, res) => {
    const { courier_name, tracking_number, tracking_url } = req.body;
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (!tracking_number && !tracking_url) {
      return res.render('admin/tracking', { order, error: 'Enter a tracking number or a tracking link.' });
    }
    { const why = dispatchBlocked(order); if (why) return res.render('admin/tracking', { order, error: `Cannot dispatch yet: ${why}. Complete QC on the Production Queue, or record an authorised override there.` }); }
    if (!order.flow_status) { const pay = await orderflow.dispatchGate(order); if (pay) return res.render('admin/tracking', { order, error: `Cannot dispatch yet: ${pay}.` }); }
    if (order.flow_status) { try { await orderflow.transition(order, 'Shipped', { by: 'admin' }); } catch (e) { if (e.userMessage) return res.render('admin/tracking', { order, error: e.userMessage }); throw e; } }
    await db.updateById('orders', req.params.id, { status: 'Shipped', courier_name, tracking_number, tracking_url, dispatched_at: new Date().toISOString() });
    audit.log(req, 'order.dispatched', 'order', req.params.id, { courier_name, tracking_number });
    const s = res.locals.settings;
    // The owner's own tracking email can use {{tracking_url}}: a link typed here, else the courier's own tracking page (services/couriers.js).
    const parcelLink = couriers.linkFor(tracking_url, courier_name, tracking_number);
    const data = { name: order.name, order_code: order.order_code, courier_name, tracking_number, tracking_url: parcelLink ? parcelLink.url : tracking_url, site_name: s.site_name };
    if (order.flow_status) {
      await orderflow.notifyEvent(order, 'shipped', { courier: courier_name, trackingNumber: tracking_number, trackingUrl: tracking_url, expectedArrival: arrivalText(res.locals.pricingCfg, order, Date.now()) }, `${order.id}:shipped:${tracking_number || tracking_url}`, { siteUrl: res.locals.siteUrl });
    } else {
      if (order.email) {
        await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_tracking_subject, data), html: renderEmailTemplate(s.tmpl_tracking_body, data).replace(/\n/g, '<br>') });
      }
      notify.notifyOrder('tracking', order, data);
    }
    res.redirect('/admin/orders');
  }));

  // ---- Delivered (the true final step — separate from "Mark as Sent") ----
  app.post('/admin/orders/:id/delivered', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (order.flow_status) { try { await orderflow.transition(order, 'Delivered', { by: 'admin' }); } catch (e) { if (e.userMessage) return res.redirect('/admin/orders/' + order.id + '/flow?err=' + encodeURIComponent(e.userMessage)); throw e; } }
    await db.updateById('orders', req.params.id, { status: 'Delivered', delivered_at: new Date().toISOString() });
    const s = res.locals.settings;
    const data = { name: order.name, order_code: order.order_code, site_name: s.site_name };
    if (order.flow_status) {
      await orderflow.notifyEvent(order, 'delivered', {}, `${order.id}:delivered`, { siteUrl: res.locals.siteUrl });
    } else {
      if (order.email) {
        await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_delivered_subject, data), html: renderEmailTemplate(s.tmpl_delivered_body, data).replace(/\n/g, '<br>') });
      }
      notify.notifyOrder('delivered', order, data);
    }
    if (order.customer_id) {
      referral.rewardIfEligible(order.customer_id).catch(err => console.error('[referral] reward failed:', err.message));
    }
    res.redirect('/admin/orders');
  }));

  // ---- Progress Update (work-in-progress photo) ----
  app.get('/admin/orders/:id/progress', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.render('admin/progress-update', { order });
  }));

  app.post('/admin/orders/:id/progress', requireAdmin, memoryUpload.single('progress_image'), csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const uploadedUrl = await photoVault.store(req.file, 'progress');
    const progress_image = uploadedUrl || order.progress_image || null;
    await db.updateById('orders', req.params.id, { progress_image, progress_note: req.body.note || '', progress_sent_at: new Date().toISOString() });
    if (uploadedUrl && order.progress_image && order.progress_image !== uploadedUrl) await photoVault.remove(order.progress_image);   // the photo it replaces is not kept
    const s = res.locals.settings;
    // The photo itself is private, so the email's "See the progress photo" button opens the customer's own private Track Order page, where the photo is.
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, progress_image: progress_image ? trackUrl : '', progress_note: req.body.note || '', site_name: s.site_name };
    if (order.email && progress_image) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_progress_update_subject, data), html: renderEmailTemplate(s.tmpl_progress_update_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('progress_update', order, data);
    res.redirect('/admin/orders');
  }));

  // ---- Packed parcel photo: a picture of the wrapped parcel before it goes to the courier ----
  // The customer sees it on the "Packed" step of the Track Order page. Nobody is emailed: the page is the place to look.
  const packedPage = (id) => '/admin/orders/' + id + '/packed-photo';
  app.get('/admin/orders/:id/packed-photo', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.render('admin/packed-photo', { order, ok: String(req.query.ok || '').slice(0, 200), error: String(req.query.err || '').slice(0, 200) });
  }));

  app.post('/admin/orders/:id/packed-photo', requireAdmin, memoryUpload.single('packed_photo'), csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const fail = (text) => res.redirect(packedPage(order.id) + '?err=' + encodeURIComponent(text));
    if (!req.file) return fail('Choose a photo first.');
    let url = null;
    try { url = await photoVault.store(req.file, 'packed'); } catch (e) {
      if (e && e.message === 'INVALID_FILE_TYPE') return fail('That file is not a picture. Please choose a JPG or PNG photo.');
      throw e;
    }
    if (!url) return fail('The photo could not be saved because picture storage (Cloudinary) is not set up.');
    await db.updateById('orders', order.id, { packed_photo: url, packed_photo_at: new Date().toISOString() });
    if (order.packed_photo && order.packed_photo !== url) await photoVault.remove(order.packed_photo);   // the photo it replaces is not kept
    audit.log(req, 'order.packed_photo', 'order', order.id);
    res.redirect(packedPage(order.id) + '?ok=' + encodeURIComponent('Saved. Your customer can see it on the Track Order page, on the Packed step.'));
  }));

  app.post('/admin/orders/:id/packed-photo/remove', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    await db.updateById('orders', order.id, { packed_photo: null, packed_photo_at: null });
    if (order.packed_photo) await photoVault.remove(order.packed_photo);   // gone from the picture storage too, not only from the page
    audit.log(req, 'order.packed_photo_removed', 'order', order.id);
    res.redirect(packedPage(order.id) + '?ok=' + encodeURIComponent('The photo was removed.'));
  }));

  // ---- Delete the photos of an order (services/photo-vault.js) ----
  // The owner presses this when a customer asked for their photos to be deleted (a badge shows on the order), or on their own. Every photo of the order
  // (the customer's photo and extra photos, the progress photo, the finished artwork, the packed parcel) is deleted from the picture storage and cleared from the order.
  // A picture that could not be deleted stays on the order so it can be tried again. The customer is emailed once it is done if they had asked.
  app.post('/admin/orders/:id/delete-photos', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    const body = req.body || {};
    const back = (extra) => res.redirect(orderNotes.listUrl(body, Object.assign({ statuses: ORDER_STATUSES, cards: dashboard.SHOW_LABELS }, extra)));
    if (!order) return back({ notice: 'That order was not found.', warn: true });
    if (!photoVault.hasPhotos(order)) return back({ code: order.order_code, notice: 'This order has no photos stored.' });
    const r = await photoVault.removeAll(order);
    const patch = Object.assign({}, r.patch);
    if (!r.failed.length) patch.photos_deleted_at = new Date().toISOString();
    if (Object.keys(patch).length) await db.updateById('orders', order.id, patch);
    audit.log(req, 'order.photos_deleted', 'order', order.id, { removed: r.removed.length, failed: r.failed.length, asked: !!order.photo_delete_requested_at });
    if (r.failed.length) return back({ code: order.order_code, notice: r.removed.length + ' photo(s) were deleted, but ' + r.failed.length + ' could not be. Please press the button again in a minute.', warn: true });
    if (order.email && order.photo_delete_requested_at) {
      const name = order.name || 'there';
      mailer.sendMail({ to: order.email, subject: `Your photos were deleted - ${order.order_code}`,
        html: `<p>Hi ${escapeHtml(name)},</p><p>As you asked, we have deleted the photos of your order <b>${escapeHtml(order.order_code)}</b> from our storage.</p><p>Thank you,<br>${escapeHtml(res.locals.settings.site_name || 'Kishor Kanna Arts')}</p>` });
    }
    back({ code: order.order_code, notice: 'All photos of ' + order.order_code + ' were deleted.' });
  }));

  // ---- Private note: a few words about an order that only the admin can see (services/order-notes.js) ----
  // Saved on the Orders page itself; the page comes back exactly as it was, at the same order.
  app.post('/admin/orders/:id/note', requireAdmin, csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    const body = req.body || {};
    const back = (extra) => res.redirect(orderNotes.listUrl(body, Object.assign({ statuses: ORDER_STATUSES, cards: dashboard.SHOW_LABELS }, extra)));
    if (!order) return back({ notice: 'That order was not found.', warn: true });
    const r = await orderNotes.save(order.id, body.note);
    if (!r.ok) return back({ code: order.order_code, notice: 'The note was not saved. Please try again.', warn: true });
    audit.log(req, r.cleared ? 'order.note_removed' : 'order.note', 'order', order.id, { length: r.length });
    if (r.cleared) return back({ code: order.order_code, notice: 'The private note was removed.' });
    if (r.cut) return back({ code: order.order_code, notice: 'The private note was saved, but it was longer than ' + orderNotes.MAX_LENGTH + ' characters, so the end was left off.', warn: true });
    back({ code: order.order_code, notice: 'Private note saved. Only you can see it.' });
  }));

  // ---- Making Video (link to a short process video) ----
  app.get('/admin/orders/:id/making-video', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.render('admin/making-video', { order, error: null });
  }));

  app.post('/admin/orders/:id/making-video', requireAdmin, ah(async (req, res) => {
    const { video_url } = req.body;
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    if (!video_url || !video_url.trim()) {
      return res.render('admin/making-video', { order, error: 'Paste a video link (YouTube, Instagram, or Google Drive).' });
    }
    await db.updateById('orders', req.params.id, { making_video_url: video_url.trim() });
    const s = res.locals.settings;
    const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, video_url: video_url.trim(), site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_making_video_subject, data), html: renderEmailTemplate(s.tmpl_making_video_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('making_video', order, data);
    res.redirect('/admin/orders');
  }));

  // ---- Review Request (send after delivery) ----
  app.post('/admin/orders/:id/review-request', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const s = res.locals.settings;
    // The button in the email carries a signed code for this order, so the review comes back with the Verified tag (services/review-link.js).
    const reviewUrl = reviewLink.urlFor(order, res.locals.siteUrl);
    const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, review_url: reviewUrl, site_name: s.site_name };
    if (order.email) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_review_request_subject, data), html: renderEmailTemplate(s.tmpl_review_request_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('review_request', order, data);
    await db.updateById('orders', req.params.id, { review_requested: true });
    res.redirect('/admin/orders');
  }));

  // "Ask for a review on WhatsApp" (services/review-share.js): the button on the Orders card is only a chat link. When it is tapped, the page
  // quietly tells us here, so the order counts as "asked" (it leaves the "Delivered: ask for a review" list) without anything being sent by the website.
  app.post('/admin/orders/:id/review-whatsapp', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    const s = res.locals.settings || {};
    if (!order || !reviewShare.share(order, s.site_name)) return res.status(404).json({ ok: false });
    if (!order.review_requested) {
      await db.updateById('orders', req.params.id, { review_requested: true, review_requested_at: new Date().toISOString(), review_requested_via: 'whatsapp' });
      audit.log(req, 'order.review_requested', 'order', req.params.id, { via: 'whatsapp' });
    }
    res.json({ ok: true });
  }));

  // ---- Send Finished Artwork for Customer Confirmation ----
  app.get('/admin/orders/:id/send-artwork', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    // "Send on WhatsApp": only while the customer is waiting to approve the photo that was sent (services/artwork-share.js).
    const wa = artworkShare.share(order, res.locals.settings.site_name);
    res.render('admin/send-artwork', { order, wa });
  }));

  app.post('/admin/orders/:id/send-artwork', requireAdmin, memoryUpload.single('artwork_image'), csrfCheck, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const uploadedUrl = await photoVault.store(req.file, 'final-artwork');
    const final_artwork_image = uploadedUrl || order.final_artwork_image || null;
    const update = {
      final_artwork_image,
      final_artwork_note: req.body.note || '',
      status: 'Artwork Sent - Awaiting Confirmation',
      artwork_sent_at: new Date().toISOString(),
      customer_confirmed: false,
      customer_confirmed_at: null,
      revision_pending: false
    };
    await db.updateById('orders', req.params.id, update);
    if (uploadedUrl && order.final_artwork_image && order.final_artwork_image !== uploadedUrl) await photoVault.remove(order.final_artwork_image);   // the photo it replaces is not kept
    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(order, `${req.protocol}://${req.get('host')}`);
    // The photo itself is private, so the email's "See my artwork" button opens the customer's own private Track Order page, where the photo is.
    const data = { name: order.name, order_code: order.order_code, art_type: order.art_type, artwork_image: final_artwork_image ? trackUrl : '', artwork_note: req.body.note || '', track_url: trackUrl, site_name: s.site_name };
    if (order.email && final_artwork_image) {
      await mailer.sendMail({ to: order.email, subject: renderTemplate(s.tmpl_artwork_ready_subject, data), html: renderEmailTemplate(s.tmpl_artwork_ready_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('artwork_ready', order, data);
    res.redirect(order.flow_status ? '/admin/orders/' + order.id + '/flow' : '/admin/orders');
  }));
  // ---- Invoice: see it, and send it to the customer ----
  // The page is the same invoice the customer sees, with a "send" box on top that is hidden when printing.
  // The customer opens it through a private link (/invoice/<order>/<signature>), so no account or login is needed.
  app.get('/admin/orders/:id/invoice', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const s = res.locals.settings || {};
    const url = invoiceSvc.publicUrl(order, res.locals.siteUrl);
    const led = await ledger.totalsForOrder(order.id).catch(() => null);
    const artwork = order.artwork_id ? db.normalize(await db.findById('artworks', order.artwork_id)) : null;
    let history = [];
    try { history = invoiceSvc.historyOf(await notifier.listForOrder(order.id)); } catch (e) { console.error('[invoice] could not read the list of sent invoices:', e.message); }
    res.render('account/invoice', {
      order, artwork, mode: 'admin', money: invoiceSvc.money(order, led),
      adminTools: {
        email: order.email || '', phone: order.phone || '', waUrl: invoiceSvc.whatsappLink(order, url, s.site_name), linkUrl: url,
        emailReady: mailer.isConfigured(), history,
        ok: String(req.query.ok || '').slice(0, 300), err: String(req.query.err || '').slice(0, 300), csrfToken: res.locals.csrfToken
      }
    });
  }));

  // ---- Parcel label: a clean page to print and stick on the parcel (name, address, phone, your address, order number, "Fragile") ----
  // Admin only. It holds the customer's address and phone, so the browser is told not to keep a copy.
  app.get('/admin/orders/:id/label', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    res.set('Cache-Control', 'no-store');
    res.render('print/parcel-label', { label: parcelLabel.build(order, res.locals.settings) });
  }));

  app.post('/admin/orders/:id/invoice/email', requireAdmin, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order) return res.redirect('/admin/orders');
    const back = '/admin/orders/' + order.id + '/invoice';
    const finish = (outcome) => res.redirect(back + '?' + (outcome.ok ? 'ok=' : 'err=') + encodeURIComponent(outcome.text));
    if (!order.email) return finish(invoiceSvc.emailOutcome('no_recipient', ''));
    const s = res.locals.settings || {};
    const led = await ledger.totalsForOrder(order.id).catch(() => null);
    const ctx = invoiceSvc.emailContext(order, { money: invoiceSvc.money(order, led), url: invoiceSvc.publicUrl(order, res.locals.siteUrl), siteName: s.site_name, contactEmail: s.contact_email, contactPhone: s.contact_phone });
    // One click sends one email. The key makes a double-click (two requests within half a minute) send it only once.
    const results = await notifier.sendEvent(order, 'invoice', ctx, { force: true, key: order.id + ':invoice:' + Math.floor(Date.now() / 30000) });
    audit.log(req, 'order.invoice_emailed', 'order', order.id, { result: results.email || 'error' });
    if (results.email === 'sent' && order.customer_id) {
      db.insertOne('notifications', { customer_id: order.customer_id, message: 'Your invoice for order ' + order.order_code + ' was emailed to you.', link: '/account/invoice/' + order.id, read: false })
        .catch((e) => console.error('[invoice] in-app notification failed:', e.message));
    }
    finish(invoiceSvc.emailOutcome(results.email, order.email));
  }));

  // ---- Abandoned Order Recovery ----
  app.get('/admin/abandoned-orders', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const rows = await mdb.collection('order_progress').find({ converted: false }).sort({ updated_at: -1 }).limit(200).toArray();
    res.render('admin/abandoned-orders', { rows: db.normalize(rows), notice: String(req.query.msg || '').slice(0, 200) });
  }));

  app.post('/admin/abandoned-orders/settings', requireAdmin, ah(async (req, res) => {
    await db.setSetting('abandoned_recovery_enabled', req.body.enabled === '1' ? '1' : '0');
    await db.setSetting('abandoned_recovery_delay_hours', String(parseFloat(req.body.delay_hours) || 2));
    res.redirect('/admin/abandoned-orders');
  }));

  app.post('/admin/abandoned-orders/:id/send-now', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const p = await mdb.collection('order_progress').findOne({ _id: new db.ObjectId(req.params.id) });
    let msg = 'That saved order was not found.';
    if (p) {
      try {
        const sent = await sendAbandonedReminder(p, await db.getAllSettings());
        msg = sent ? 'Reminder sent to ' + p.email + '.' : 'Not sent: ' + p.email + ' has unsubscribed.';
      } catch (e) {
        msg = 'Not sent: ' + (e && e.message ? e.message : 'the email could not be sent') + '.';
      }
    }
    res.redirect('/admin/abandoned-orders?msg=' + encodeURIComponent(msg));
  }));

  // ---- Gift Reminders ----
  app.get('/admin/gift-reminders', requireAdmin, ah(async (req, res) => {
    const rows = db.normalize(await db.find('gift_reminders', {}, { event_date: 1 }));
    res.render('admin/gift-reminders-admin', { rows });
  }));

  app.post('/admin/gift-reminders/:id/send-now', requireAdmin, ah(async (req, res) => {
    const r = await db.findById('gift_reminders', req.params.id);
    if (r) {
      const settings = await db.getAllSettings();
      await sendGiftReminder(r, settings);
    }
    res.redirect('/admin/gift-reminders');
  }));

  app.post('/admin/gift-reminders/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('gift_reminders', req.params.id);
    res.redirect('/admin/gift-reminders');
  }));};
