// Order checkout, order tracking, revisions, coupons and abandoned-cart progress saving
const db = require('../db');
const express = require('express');
const mailer = require('../mailer');
const notify = require('../notify');
const razorpay = require('../razorpay');
const referral = require('../referral');
const { EXPRESS_FEE, FACE_LABELS, FACE_MULTIPLIERS, FRAME_PRICES, ah, checkCoupon, csrfCheck, escapeHtml, genOrderCode, getAllServices, getBuyableOriginal, memoryUpload, priceForSize, renderTemplate, uploadImage, uploadImageDataUri } = require('../services/helpers');

module.exports = function registerOrdersRoutes(app) {


  app.get('/order', ah(async (req, res) => {
    const blocked = await db.find('blocked_dates', {}, { date: 1 });
    const services = await getAllServices();
    const activeOffer = await db.findOne('offers', { active: true });
    const offerDiscount = activeOffer ? (activeOffer.discount_percent || 0) : 0;
    const old = {};
    if (req.query.art_type) old.art_type = req.query.art_type;
    if (req.query.size) old.size = req.query.size;
    if (req.query.frame) old.frame = req.query.frame;
    if (req.query.faces && FACE_MULTIPLIERS[req.query.faces]) old.faces_count = req.query.faces;
    if (req.query.occasion) old.occasion = req.query.occasion;
    // Prefill contact + delivery address fields when they arrive as query params —
    // this is how "Use for New Order" on a saved address links here.
    ['name', 'phone', 'email', 'address_line', 'city', 'state', 'pincode'].forEach(f => {
      if (req.query[f]) old[f] = req.query[f];
    });
    // If nothing was passed in and the customer is logged in, quietly prefill
    // their contact details from their account so returning customers don't
    // have to retype their name/phone/email every single order.
    if (req.session && req.session.customerId) {
      const loggedInCustomer = await db.findById('customers', req.session.customerId);
      if (loggedInCustomer) {
        if (!old.name) old.name = loggedInCustomer.name;
        if (!old.phone && loggedInCustomer.phone) old.phone = loggedInCustomer.phone;
        if (!old.email && loggedInCustomer.email) old.email = loggedInCustomer.email;
      }
    }
    let presetPrice = '';
    // Direct purchase of a ready-made original: lock identity + price from the DB.
    const original = await getBuyableOriginal(req.query.artwork_id);
    if (original) {
      res.locals.originalArtwork = original;
      old.art_type = original.category;
      old.size = original.size;
      old.artwork_id = original.id;
      presetPrice = String(original.price || '').replace(/[^0-9.]/g, '');
    }
    res.render('order', { success: null, error: null, blockedDates: blocked.map(r => r.date), old, services, offerDiscount, presetPrice });
  }));

   app.post('/order', (req, res, next) => {
    memoryUpload.single('reference_image')(req, res, (err) => {
      if (!err) return next();
      // Upload-specific failures (bad file type, too large) get a friendly,
      // in-context message instead of falling through to the generic 500 page —
      // the customer is mid-checkout and shouldn't lose their progress.
      (async () => {
        const blocked = await db.find('blocked_dates', {}, { date: 1 });
        const services = await getAllServices();
        const activeOffer = await db.findOne('offers', { active: true });
        const offerDiscount = activeOffer ? (activeOffer.discount_percent || 0) : 0;
        const message = err.message === 'INVALID_FILE_TYPE'
          ? 'That file doesn\'t look like a photo. Please upload a JPG or PNG image.'
          : 'That photo is too large to upload. Please choose a smaller photo (under 15MB).';
        res.locals.originalArtwork = await getBuyableOriginal(req.body && req.body.artwork_id);
        res.render('order', { success: null, error: message, blockedDates: blocked.map(r => r.date), old: req.body, services, offerDiscount, presetPrice: req.body.preset_price || '' });
      })().catch(next);
    });
  }, csrfCheck, ah(async (req, res) => {
    let { name, phone, email, art_type, size, delivery_date, estimated_price, address_line, city, state, pincode, coupon_code, frame, occasion } = req.body;
    // ---- Original artwork purchase: identity and price come from the DB, never the form ----
    let originalArtwork = null;
    if (req.body.artwork_id) {
      originalArtwork = await getBuyableOriginal(req.body.artwork_id);
      if (!originalArtwork) {
        return res.status(400).render('order', { success: null, error: 'Sorry, that original artwork is no longer available.', blockedDates: [], old: {}, services: await getAllServices(), offerDiscount: 0, presetPrice: '' });
      }
      // Block double-selling a one-of-a-kind piece that already has a live order.
      const clash = await db.findOne('orders', { artwork_id: originalArtwork.id, status: { $ne: 'Cancelled' } });
      if (clash) {
        return res.status(400).render('order', { success: null, error: 'Sorry, this original artwork has just been reserved by another collector.', blockedDates: [], old: {}, services: await getAllServices(), offerDiscount: 0, presetPrice: '' });
      }
      art_type = originalArtwork.category;
      size = originalArtwork.size;
      res.locals.originalArtwork = originalArtwork;
    }
    // Validate frame + faces against the allowed lists.
    frame = Object.prototype.hasOwnProperty.call(FRAME_PRICES, frame) ? frame : 'No Frame';
    const facesKey = originalArtwork ? '1' : (FACE_MULTIPLIERS[req.body.faces_count] ? String(req.body.faces_count) : '1');
    const framePrice = FRAME_PRICES[frame];
    const wantsExpress = !originalArtwork && req.body.express === '1';
    const expressFee = wantsExpress ? EXPRESS_FEE : 0;
    // Fold the optional Frame Selection / Occasion (from the product page and
    // gift-occasion tiles) into the free-text notes field, so they show up
    // everywhere notes already do — admin, emails, tracking — with no schema change.
    const extraNoteParts = [];
    if (originalArtwork) extraNoteParts.push(`ORIGINAL ARTWORK: "${originalArtwork.title}" (ID ${originalArtwork.id})`);
    if (frame && frame !== 'No Frame') extraNoteParts.push(`Frame: ${frame} (+₹${framePrice})`);
    if (wantsExpress) extraNoteParts.push(`EXPRESS 4-DAY PRIORITY (+₹${EXPRESS_FEE})`);
    if (!originalArtwork && facesKey !== '1') extraNoteParts.push(`Faces: ${FACE_LABELS[facesKey]}`);
    if (occasion) extraNoteParts.push(`Occasion: ${occasion}`);
    const notes = [extraNoteParts.join(' · '), req.body.notes].filter(Boolean).join(' — ');
    const blocked = await db.find('blocked_dates', {}, { date: 1 });
    const blockedDates = blocked.map(r => r.date);
    const services = await getAllServices();
    const activeOffer = await db.findOne('offers', { active: true });
    const offerDiscount = activeOffer ? (activeOffer.discount_percent || 0) : 0;

    if (delivery_date && blockedDates.includes(delivery_date)) {
      return res.render('order', { success: null, error: 'Sorry, that delivery date is not available. Please choose a different date.', blockedDates, old: req.body, services, offerDiscount, presetPrice: req.body.preset_price || '' });
    }
    if (!address_line || !city || !state || !pincode) {
      return res.render('order', { success: null, error: 'Please fill in your full delivery address.', blockedDates, old: req.body, services, offerDiscount, presetPrice: req.body.preset_price || '' });
    }

    // Referred-friend discount: if this customer signed up via someone's
    // referral link and hasn't placed an order yet, they get an automatic
    // first-order discount (percent set in Settings).
    let loggedInCustomer = null;
    let referralDiscount = 0;
    if (req.session && req.session.customerId) {
      loggedInCustomer = db.normalize(await db.findById('customers', req.session.customerId));
      referralDiscount = await referral.getFirstOrderDiscountPercent(loggedInCustomer);
    }

    // Re-check the coupon on the server — the client-side discount is only a
    // preview and must never be trusted for the final price or usage count.
    // Precedence: an actively-entered coupon always wins (matches the client
    // preview); otherwise the better of the referral discount or the passive
    // site-wide offer applies.
    let discount_percent_applied = Math.max(offerDiscount, referralDiscount);
    let appliedCouponCode = null;
    if (coupon_code) {
      const couponResult = await checkCoupon(coupon_code);
      if (couponResult.valid) {
        discount_percent_applied = couponResult.coupon.discount_percent;
        appliedCouponCode = couponResult.coupon.code;
      }
    }
    // Recompute the true base price server-side from the services list — never
    // trust the client-submitted estimated_price/discount_percent_applied,
    // since those are just hidden form fields anyone can edit before submitting.
    const matchedService = services.find(sv => sv.title === art_type);
    let artBase;
    if (originalArtwork) {
      artBase = parseFloat(String(originalArtwork.price || '').replace(/[^0-9.]/g, '')) || null;
    } else {
      artBase = parseFloat(String(priceForSize(matchedService, size) || '').replace(/[^0-9.]/g, '')) || null;
      if (artBase) artBase = Math.round(artBase * FACE_MULTIPLIERS[facesKey]);
    }
    // Frame is a flat add-on on top of the art price. Custom size stays "to be confirmed".
    const verifiedBasePrice = artBase ? artBase + framePrice + expressFee : null;
    const priceAfterDiscount = verifiedBasePrice
      ? (verifiedBasePrice - (verifiedBasePrice * discount_percent_applied / 100))
      : null; // Custom size (or unrecognised art type) — price to be confirmed manually, same as before

    // Wallet redemption — never trust a client-submitted amount, only whether
    // they ticked the box; the actual rupee value is capped server-side.
    const walletUsed = referral.calcWalletRedemption(loggedInCustomer, priceAfterDiscount, req.body.use_wallet === '1');
    const finalPrice = priceAfterDiscount !== null ? (priceAfterDiscount - walletUsed) : null;

    const order_code = genOrderCode();
    // Prefer the pre-compressed base64 image sent as a hidden field — the raw
    // <input type=file> handle can go stale on some Android Chrome versions
    // (ERR_UPLOAD_FILE_CHANGED), which was silently failing the whole order.
    const refImage = req.body.compressed_image_data
      ? await uploadImageDataUri(req.body.compressed_image_data, 'orders')
      : await uploadImage(req.file, 'orders');
    const newOrder = await db.insertOne('orders', { order_code, name, phone, email, art_type, size, reference_image: refImage, delivery_date, notes, estimated_price: finalPrice ? finalPrice.toFixed(0) : null, discount_percent_applied, coupon_code: appliedCouponCode, wallet_used: walletUsed || 0, address_line, city, state, pincode, status: 'Received', advance_amount: null, advance_payment_link: null, advance_paid: false, balance_amount: null, balance_payment_link: null, balance_paid: false, customer_id: (req.session && req.session.customerId) || null, frame, frame_price: framePrice, express_delivery: wantsExpress, faces_count: facesKey, order_type: originalArtwork ? 'original' : 'commission', artwork_id: originalArtwork ? originalArtwork.id : null, artwork_title: originalArtwork ? originalArtwork.title : null });
    if (appliedCouponCode) {
      const mdb = await db.getDB();
      await mdb.collection('coupons').updateOne({ code: appliedCouponCode }, { $inc: { used_count: 1 } });
    }
    if (walletUsed > 0 && loggedInCustomer) {
      await db.updateById('customers', loggedInCustomer.id, { wallet_balance: (loggedInCustomer.wallet_balance || 0) - walletUsed });
    }
    // They finished the order — don't send them an "you forgot something" reminder later.
    if (email) {
      const mdb = await db.getDB();
      await mdb.collection('order_progress').updateOne({ email: email.trim().toLowerCase() }, { $set: { converted: true } });
    }

    const s = res.locals.settings;
    const trackUrl = `${req.protocol}://${req.get('host')}/track-order`;
    const data = { name, order_code, art_type, size, notes, track_url: trackUrl, site_name: s.site_name };

    if (process.env.NOTIFY_EMAIL) {
      const addressLine = [address_line, city, state, pincode].filter(Boolean).join(', ');
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: `New Order Received - ${order_code}`,
        html: `<h2>New Order</h2><p><b>ID:</b> ${escapeHtml(order_code)}</p><p><b>Name:</b> ${escapeHtml(name)}</p><p><b>Phone:</b> ${escapeHtml(phone)}</p><p><b>Email:</b> ${email ? escapeHtml(email) : '-'}</p><p><b>Type:</b> ${escapeHtml(art_type)} / ${escapeHtml(size)}</p><p><b>Coupon:</b> ${appliedCouponCode ? escapeHtml(appliedCouponCode) : '-'}</p><p><b>Delivery Address:</b> ${addressLine ? escapeHtml(addressLine) : '-'}</p><p><b>Date:</b> ${delivery_date ? escapeHtml(delivery_date) : '-'}</p><p><b>Notes:</b> ${notes ? escapeHtml(notes) : '-'}</p>` });
    }
    if (email) {
      mailer.sendMail({ to: email, subject: renderTemplate(s.tmpl_order_received_subject, data), html: renderTemplate(s.tmpl_order_received_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('order_received', { phone, order_code, customer_id: (req.session && req.session.customerId) || null }, data);

    // Online payment at checkout: only for orders with a real, server-verified
    // price (never a guessed/custom price) and only if the customer didn't
    // click "Pay Later". A Razorpay hiccup here must never lose the order that
    // was already saved above — fall through to the normal success screen.
    // One-of-a-kind originals must be paid in full up front (no Pay Later) so a
    // piece is never held indefinitely by an unpaid order.
    const skippedPayment = !originalArtwork && req.body.pay_now === '0';
    const checkoutPercent = parseFloat(s.checkout_advance_percent);
    const effectivePercent = originalArtwork ? 100 : (isNaN(checkoutPercent) ? 100 : checkoutPercent);
    if (finalPrice && !skippedPayment && effectivePercent > 0 && razorpay.isConfigured()) {
      try {
        const payAmount = (finalPrice * effectivePercent / 100).toFixed(0);
        const link = await razorpay.createPaymentLink({
          amount: payAmount,
          description: `${effectivePercent >= 100 ? 'Payment' : 'Advance payment'} - ${order_code}`,
          name, phone, email,
          referenceId: `${order_code}-checkout-${Date.now()}`,
          callbackUrl: `${trackUrl}?order_code=${encodeURIComponent(order_code)}`
        });
        if (link) {
          await db.updateById('orders', newOrder.id, { status: 'Confirmed', advance_amount: payAmount, advance_payment_link: link.short_url, advance_payment_link_id: link.id, advance_paid: false });
          return res.redirect(link.short_url);
        }
      } catch (err) {
        console.error('[order] checkout payment link failed, falling back to pay-later:', err.message);
      }
    }

    res.render('order', { success: order_code, error: null, blockedDates, old: {}, services, offerDiscount, presetPrice: '' });
  }));

  app.get('/track-order', (req, res) => res.render('track-order', { order: null, searched: false, presetOrderCode: req.query.order_code || '' }));

  app.post('/track-order', ah(async (req, res) => {
    const { order_code, phone } = req.body;
    const order = db.normalize(await db.findOne('orders', { order_code, phone }));
    res.render('track-order', { order: order || undefined, searched: true, presetOrderCode: order_code || '' });
  }));

  app.post('/track-order/confirm', ah(async (req, res) => {
    const { order_code, phone } = req.body;
    const order = db.normalize(await db.findOne('orders', { order_code, phone }));
    if (order && order.final_artwork_image && !order.customer_confirmed) {
      await db.updateById('orders', order.id, {
        customer_confirmed: true,
        customer_confirmed_at: new Date().toISOString(),
        status: 'Customer Confirmed'
      });
      if (process.env.NOTIFY_EMAIL) {
        const s = res.locals.settings;
        const data = { name: order.name, order_code: order.order_code, site_name: s.site_name };
        mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_customer_confirmed_subject, data), html: renderTemplate(s.tmpl_customer_confirmed_body, data).replace(/\n/g, '<br>') });
      }
    }
    const refreshed = db.normalize(await db.findOne('orders', { order_code, phone }));
    res.render('track-order', { order: refreshed || undefined, searched: true, presetOrderCode: order_code || '' });
  }));

  // Customer asks for a small tweak instead of approving. Capped at 3 requests
  // per order so it stays a polish step, not an open-ended redo.
  app.post('/track-order/revision', ah(async (req, res) => {
    const { order_code, phone } = req.body;
    const message = String(req.body.revision_message || '').trim().slice(0, 1000);
    const order = db.normalize(await db.findOne('orders', { order_code, phone }));
    let revisionError = null;
    if (order && order.final_artwork_image && !order.customer_confirmed) {
      const history = Array.isArray(order.revision_requests) ? order.revision_requests : [];
      if (!message) revisionError = 'Please describe the change you would like.';
      else if (history.length >= 3) revisionError = 'You have used all 3 adjustment requests. Please contact us on WhatsApp to discuss further changes.';
      else {
        history.push({ message, at: new Date().toISOString() });
        await db.updateById('orders', order.id, {
          revision_requests: history,
          revision_pending: true,
          // Surfaces in admin everywhere notes already show.
          notes: [order.notes, `REVISION REQUEST #${history.length}: ${message}`].filter(Boolean).join(' — ')
        });
        if (process.env.NOTIFY_EMAIL) {
          mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: `Revision requested - ${order.order_code}`,
            html: `<h2>Adjustment requested</h2><p><b>Order:</b> ${escapeHtml(order.order_code)}</p><p><b>Customer:</b> ${escapeHtml(order.name)} (${escapeHtml(order.phone)})</p><p><b>Request #${history.length}:</b> ${escapeHtml(message)}</p>` });
        }
      }
    }
    const refreshed = db.normalize(await db.findOne('orders', { order_code, phone }));
    res.render('track-order', { order: refreshed || undefined, searched: true, presetOrderCode: order_code || '', revisionError });
  }));

  app.post('/coupon/validate', express.json(), ah(async (req, res) => {
    const result = await checkCoupon(req.body.code);
    if (!result.valid) return res.json({ valid: false, message: result.message });
    res.json({ valid: true, discount_percent: result.coupon.discount_percent, message: `Coupon applied: ${result.coupon.discount_percent}% off` });
  }));

  // ---- Abandoned order recovery: silent auto-save while the customer fills the form ----
  // Fired on a debounce from order.ejs once an email address is present. Upserts
  // on email so re-saving just overwrites the same row instead of piling up
  // duplicates. Never blocks or errors visibly to the customer — this is a
  // best-effort background save, not part of the actual order submission.
  app.post('/order/save-progress', express.json(), ah(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) return res.json({ saved: false });
    const { name, phone, art_type, size, delivery_date, notes, address_line, city, state, pincode, estimated_price, frame, faces_count } = req.body;
    const mdb = await db.getDB();
    await mdb.collection('order_progress').updateOne(
      { email },
      {
        $set: {
          email, name, phone, art_type, size, delivery_date, notes,
          address_line, city, state, pincode, estimated_price, frame, faces_count,
          customer_id: (req.session && req.session.customerId) || null,
          updated_at: new Date().toISOString(),
          // Re-engaging (editing the form again) earns a fresh reminder window.
          reminder_sent: false
        },
        $setOnInsert: { created_at: new Date().toISOString(), converted: false }
      },
      { upsert: true }
    );
    res.json({ saved: true });
  }));};
