// [P1] Custom quote workflow: quote_requested -> quote_sent -> quote_accepted -> payment_pending -> (webhook) production.
// Acceptance locks the approved price and scope as a snapshot; nothing is guessed automatically.
const crypto = require('crypto');
const db = require('../db');
const mailer = require('../mailer');
const notify = require('../notify');
const pricing = require('../services/pricing');
const traffic = require('../services/traffic');
const { canonicalCountry } = require('../services/countries');
const razorpay = require('../razorpay');
const audit = require('../services/audit');
const outbox = require('../services/outbox');
const { trackLimiter, uploadLimiter } = require('../services/limiters');
const { ah, cleanPhone, csrfCheck, escapeHtml, genOrderCode, getAllServices, memoryUpload, requireAdmin, usesUpload } = require('../services/helpers');
const photoVault = require('../services/photo-vault');   // the customer's reference photo is private (see the top of that file)

const quoteLink = require('../services/quote-link');
const { button: emailButton } = require('../services/email-links');
const hashToken = quoteLink.hashToken;
const inr = (rupees) => '₹' + Number(rupees).toLocaleString('en-IN');
const OPEN = ['quote_requested', 'quote_sent', 'quote_accepted', 'payment_pending'];

// ---- Custom Artwork enquiry (/custom-artwork) ----
// For something that is not on the price list. It saves the same kind of order the order form saves when a price cannot be worked out
// (quote_status 'quote_requested'), so it shows up in Admin > Custom Quotes and in the Dashboard card "Price requests to answer"; you send the
// price there, the customer accepts it online, and from then on it is a normal order. Standard portraits keep using /order and the shown prices.
const ENQUIRY_IDEA_MIN = 20;
const ENQUIRY_IDEA_MAX = 1500;
// One plain line of text: no control characters, no double spaces, at most n characters.
const oneLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const validDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : '');

module.exports = function registerQuoteRoutes(app) {

  // ---------- Custom Artwork enquiry ----------
  async function enquiryView(res, fields) {
    let artTypes = [];
    try { artTypes = await db.getArtTypes(); } catch (e) { artTypes = []; }
    return Object.assign({ success: null, error: null, old: {}, artTypes: Array.isArray(artTypes) ? artTypes : [], lead: null }, fields || {});
  }
  const pickStyle = (raw, list) => {
    const want = String(typeof raw === 'string' ? raw : '').trim().toLowerCase();
    return (list || []).find(t => String(t).trim().toLowerCase() === want) || '';
  };

  app.get('/custom-artwork', ah(async (req, res) => {
    const view = await enquiryView(res);
    const old = { country: canonicalCountry(req.query.country) || 'India', checkout_token: crypto.randomUUID() };
    const style = pickStyle(req.query.art_type, view.artTypes);
    if (style) old.art_type = style;
    res.render('custom-artwork', Object.assign(view, { old }));
  }));

  app.post('/custom-artwork', uploadLimiter, usesUpload((req, res, next) => {
    memoryUpload.single('reference_image')(req, res, (err) => {
      if (!err) return next();
      // A bad file or a too-large photo gets a friendly message on the same page, and what was typed stays.
      (async () => {
        const message = err.message === 'INVALID_FILE_TYPE'
          ? 'That file does not look like a photo. Please choose a JPG or PNG image.'
          : 'That photo is too large to upload. Please choose a smaller photo (under 15MB).';
        res.render('custom-artwork', await enquiryView(res, { error: message, old: req.body || {} }));
      })().catch(next);
    });
  }), csrfCheck, ah(async (req, res) => {
    const b = req.body || {};
    const fail = async (message) => res.status(400).render('custom-artwork', await enquiryView(res, { error: message, old: b }));
    // A hidden field that only a robot fills in: act as if it worked, save nothing.
    if (oneLine(b.website, 100)) return res.render('custom-artwork', await enquiryView(res, { success: genOrderCode() }));

    const view = await enquiryView(res);
    const name = oneLine(b.name, 80);
    const phone = cleanPhone(b.phone);
    const email = String(b.email || '').trim();
    const country = canonicalCountry(b.country);
    const city = oneLine(b.city, 60);
    const idea = oneLine(b.idea, ENQUIRY_IDEA_MAX);
    const style = pickStyle(b.art_type, view.artTypes);
    const sizeWanted = oneLine(b.size_wanted, 60);
    const people = oneLine(b.people, 20);
    const budget = oneLine(b.budget, 40);
    const neededBy = validDate(b.needed_by);

    if (!name) return fail('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) return fail('Please enter a valid email address - we send your price and tracking code there.');
    if (!/^\+?\d{7,15}$/.test(phone)) return fail('Please enter a valid phone number (7-15 digits, with country code if outside India).');
    if (!country) return fail('Please choose the country we should deliver to.');
    if (idea.length < ENQUIRY_IDEA_MIN) return fail('Please tell us a little more about what you would like (at least ' + ENQUIRY_IDEA_MIN + ' characters) so we can give you a proper price.');

    // The same form opened once is one request: a double tap or a retry shows the request that was already saved.
    const checkoutToken = String(b.checkout_token || '').slice(0, 64) || null;
    if (checkoutToken) {
      const dup = await db.findOne('orders', { checkout_token: checkoutToken });
      if (dup) return res.render('custom-artwork', await enquiryView(res, { success: dup.order_code }));
    }

    const order_code = genOrderCode();
    let refImage = null;
    try { refImage = b.compressed_image_data ? await photoVault.storeDataUri(b.compressed_image_data, 'orders') : await photoVault.store(req.file, 'orders'); } catch (e) { refImage = null; }

    const art_type = style || 'Custom Art';
    const parts = ['CUSTOM ARTWORK ENQUIRY — needs your price'];
    parts.push(style ? 'Style wanted: ' + style : 'Style: not sure, please advise');
    if (sizeWanted) parts.push('Size wanted: ' + sizeWanted);
    if (people) parts.push('People: ' + people);
    if (budget) parts.push('Budget: ' + budget);
    if (neededBy) parts.push('Needed by: ' + neededBy);
    parts.push('Delivery to ' + [city, country].filter(Boolean).join(', '));
    parts.push('NO DELIVERY ADDRESS YET — ask when the quote is accepted');
    if (!refImage) parts.push('NO REFERENCE PHOTO — ask the customer to send it');
    const notes = parts.join(' · ') + ' — ' + idea;

    // The shipping zone is looked up the same way the order form does it; if that ever fails the request is still saved.
    let zone = '', shipCharge = 0;
    try {
      const q = pricing.quote({ services: await getAllServices(), artType: art_type, size: 'Custom', subjects: '1', frame: 'No Frame', country, discountPercent: 0 }, res.locals.pricingCfg);
      zone = q.shippingZone || ''; shipCharge = q.shippingCharge || 0;
    } catch (e) { zone = ''; shipCharge = 0; }

    const now = new Date().toISOString();
    const orderDoc = {
      ...(checkoutToken ? { checkout_token: checkoutToken } : {}),
      payment_status: 'unpaid', quote_status: 'quote_requested', enquiry: 'custom_artwork',
      order_code, name, phone, email, art_type, size: 'Custom', reference_image: refImage, delivery_date: neededBy, notes, estimated_price: null,
      discount_percent_applied: 0, discount_source: null, coupon_code: null, wallet_used: 0,
      address_line: '', city, state: '', pincode: '',
      status: 'Received', flow_status: 'Awaiting Admin Confirmation',
      flow_history: [{ from: '', to: 'Order Placed', at: now, by: 'customer', note: 'Custom artwork enquiry' }, { from: 'Order Placed', to: 'Awaiting Admin Confirmation', at: now, by: 'system', note: '' }],
      advance_amount: null, advance_payment_link: null, advance_paid: false, balance_amount: null, balance_payment_link: null, balance_paid: false,
      customer_id: (req.session && req.session.customerId) || null,
      frame: 'No Frame', frame_price: 0, express_delivery: false, faces_count: '1', country, shipping_zone: zone, shipping_charge: shipCharge,
      custom_requirements: true, custom_fee: 0, price_breakdown: null, order_type: 'commission', artwork_id: null, artwork_title: null, source_artwork_id: null,
      traffic_source: traffic.snapshot(req), occasion: null, gift_message: null
    };
    let saved;
    try {
      saved = await db.insertOne('orders', orderDoc);
    } catch (e) {
      if (checkoutToken && e && e.code === 11000 && /checkout_token/.test(String(e.message))) {
        const again = await db.findOne('orders', { checkout_token: checkoutToken });
        if (again) return res.render('custom-artwork', await enquiryView(res, { success: again.order_code }));
      }
      throw e;
    }

    // They sent their request: no "you did not finish your order" reminder for them later (same as a placed order).
    try { await (await db.getDB()).collection('order_progress').updateOne({ email: email.trim().toLowerCase() }, { $set: { converted: true } }); } catch (e) { /* the request is saved; this is only a tidy-up */ }

    const s = res.locals.settings || {};
    const trackUrl = `${req.protocol}://${req.get('host')}/track-order`;
    const data = { name, order_code, art_type, size: 'Custom', notes, track_url: trackUrl, site_name: s.site_name };
    if (process.env.NOTIFY_EMAIL) {
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: `New custom artwork request - ${order_code}`,
        html: `<h2>Custom artwork request</h2><p><b>ID:</b> ${escapeHtml(order_code)}</p><p><b>Name:</b> ${escapeHtml(name)}</p><p><b>Phone:</b> ${escapeHtml(phone)}</p><p><b>Email:</b> ${escapeHtml(email)}</p><p><b>Country:</b> ${escapeHtml(country)}</p><p><b>Request:</b> ${escapeHtml(notes)}</p><p>Send your price in Admin &gt; Custom Quotes.</p>` });
    }
    mailer.sendMail({ to: email, subject: `We received your custom artwork request - ${order_code}`,
      html: `<p>Hi ${escapeHtml(name)},</p><p>Thank you. We have your custom artwork request (<b>${escapeHtml(order_code)}</b>). We will look at your idea and email you a price. You can accept it online, and nothing starts until you do.</p><p>You can follow your request any time with the button below and this code.</p>${emailButton(trackUrl, 'Track my request')}` });
    notify.notifyOrder('order_received', { phone, order_code, customer_id: (req.session && req.session.customerId) || null }, data);

    res.render('custom-artwork', await enquiryView(res, { success: order_code, lead: { type: 'quote_request', code: order_code, value: 0 } }));
  }));

  // ---------- Admin ----------
  app.get('/admin/quotes', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const all = await mdb.collection('orders').find({ quote_status: { $in: OPEN } }).sort({ created_at: -1 }).limit(100).toArray();
    // The Dashboard card "Price requests to answer" opens ?stage=requested, so the card's number matches the rows shown here.
    const stage = req.query.stage === 'requested' ? 'requested' : (req.query.stage === 'waiting' ? 'waiting' : 'all');
    const wanted = { requested: 'quote_requested', waiting: 'quote_sent' }[stage];
    const orders = wanted ? all.filter(o => o.quote_status === wanted) : all;
    const n = (st) => all.filter(o => o.quote_status === st).length;
    const now = Date.now();
    const statusText = (o) => {
      if (o.quote_status === 'quote_requested') return 'Needs your price';
      if (o.quote_status === 'quote_accepted') return 'Accepted by the customer. Confirm the order.';
      if (o.quote_status === 'payment_pending') return 'Payment pending';
      const q = o.quote || {};
      const sent = Date.parse(q.sent_at);
      const days = Number.isFinite(sent) ? Math.floor((now - sent) / 86400000) : 0;
      const expired = Date.parse(q.expires_at) < now;
      return 'Waiting for the customer. Sent ' + (days < 1 ? 'today' : days + (days === 1 ? ' day' : ' days') + ' ago') +
        (q.reminded_at ? ', reminder sent' : '') + (expired ? '. Expired: send it again if they are still interested.' : '');
    };
    const tab = (key, label) => stage === key ? `<strong>${label}</strong>` : `<a href="/admin/quotes${key === 'all' ? '' : '?stage=' + key}">${label}</a>`;
    res.render('admin/ops-log', {
      active: 'quotes', title: 'Custom Quotes', flash: req.query.msg || '', stack: true,
      intro: 'Orders that need a price from you. Send a quote with the exact scope; the customer accepts online, which locks the price. If they have not answered after 2 days, one friendly reminder goes out by itself (switch in Settings).',
      formHtml: `<p>Show: ${tab('all', 'all open (' + all.length + ')')} · ${tab('requested', 'need your price (' + n('quote_requested') + ')')} · ${tab('waiting', 'waiting for the customer (' + n('quote_sent') + ')')}</p>`,
      cols: ['Order', 'Customer', 'Request', 'Status', 'Quote'],
      rows: orders.map(o => [o.order_code, `${o.name || ''} ${o.phone || ''}`, `${o.art_type || ''} / ${o.size || ''} / faces ${o.faces_count || 1} / ${o.frame || 'No Frame'} — ${(o.notes || '').slice(0, o.enquiry === 'custom_artwork' ? 500 : 100)}`, statusText(o),
        o.quote_status === 'quote_requested' || o.quote_status === 'quote_sent'
          ? { html: `<form method="POST" action="/admin/orders/${o._id}/quote" style="display:flex;gap:4px;flex-wrap:wrap;">
              <input name="amount" placeholder="Price ₹" value="${o.quote ? Math.round(o.quote.amount_minor / 100) : ''}" required style="width:90px;padding:5px;">
              <input name="scope" placeholder="Exactly what is included (size, faces, frame, finish)" value="${escapeHtml((o.quote && o.quote.scope) || '')}" required minlength="10" style="min-width:220px;padding:5px;">
              <label style="display:flex;align-items:center;gap:4px;font-size:0.85rem;color:var(--muted);">Valid for <input name="valid_days" value="7" inputmode="numeric" style="width:50px;padding:5px;"> days</label>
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
    // The link is made from a saved random value plus the site secret, so the 2-day reminder can carry the same link (services/quote-link.js).
    const nonce = quoteLink.newNonce();
    const token = quoteLink.tokenFor(order.id, nonce);
    const quote = {
      nonce, amount_minor: amount * 100, scope,
      snapshot: { art_type: order.art_type, size: order.size, frame: order.frame || 'No Frame', faces_count: order.faces_count || 1, country: order.country || 'India', notes: order.notes || '' },
      token_hash: hashToken(token), sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + validDays * 86400000).toISOString()
    };
    await db.updateById('orders', order.id, { quote, quote_status: 'quote_sent' });
    audit.log(req, 'quote.sent', 'order', order.id, { amount, validDays });
    const url = `${res.locals.siteUrl}/quote/${token}`;
    if (order.email) await outbox.enqueueMail({ to: order.email, kind: 'quote', dedupeKey: `quote:${order.id}:${quote.token_hash.slice(0, 12)}`,
      subject: `Your quote for order ${order.order_code}`,
      html: `<p>Hi ${escapeHtml(order.name || '')},</p><p>Your quote is ${inr(amount)}.</p><p><b>Included:</b> ${escapeHtml(scope)}</p>${emailButton(url, 'Review and accept your quote')}<p>Your quote is valid for ${validDays} days.</p>` });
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
