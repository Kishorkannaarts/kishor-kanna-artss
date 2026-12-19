// Order checkout, order tracking, revisions, coupons and abandoned-cart progress saving
const db = require('../db');
const express = require('express');
const crypto = require('crypto');
const mailer = require('../mailer');
const notify = require('../notify');
const referral = require('../referral');
const { FACE_LABELS, FACE_LABELS_EXACT, ah, checkCoupon, cleanPhone, csrfCheck, escapeHtml, findOrderByCodeAndPhone, genOrderCode, getAllServices, usesUpload, originalUnavailableText, getPricedCommission, commissionOverridePrice, memoryUpload, renderTemplate } = require('../services/helpers');
const { renderEmailTemplate } = require('../services/email-links');
const { loginLimiter, trackLimiter, uploadLimiter, progressLimiter } = require('../services/limiters');
const recovery = require('../services/order-recovery');
const readyBy = require('../services/ready-by');
const pricing = require('../services/pricing');
const invoiceSvc = require('../services/invoice');
const trackauth = require('../services/trackauth');
const addressChange = require('../services/address-change');
const extraPhotos = require('../services/extra-photos');
const reorder = require('../services/reorder');
const trackLink = require('../services/track-link');
const photoVault = require('../services/photo-vault');   // customer photos are private (see the top of that file)
const photoRequests = require('../services/photo-requests');   // "delete my photos": the customer asks, the owner deletes
const traffic = require('../services/traffic');
const gifts = require('../services/gifts');
const { orderCodeOf } = require('../services/pure');
const { canonicalCountry } = require('../services/countries');
const { inr } = require('../services/money');   // the notes saved on an order write money the same way as the website: ₹1,200

// What the order form should say about the friend (referral) discount.
// This is for DISPLAY only: the real price is always recomputed in POST /order,
// and referral.getFirstOrderDiscountPercent is the one rule for who gets it.
//   friendDiscount       - % off this logged-in friend's first order (0 = not eligible)
//   referralGuestPercent - % to mention to visitors who are not logged in (0 = no note)
//   referralLoginNext    - where the "Log in first" link should bring them back to
// The note is optional, so a problem here must never stop the order page loading.
async function referralFormInfo(req, customerRecord) {
  const info = { friendDiscount: 0, referralGuestPercent: 0, referralLoginNext: '/order' };
  try {
    if (req.session && req.session.customerId) {
      const customer = customerRecord || await db.findById('customers', req.session.customerId);
      info.friendDiscount = await referral.getFirstOrderDiscountPercent(db.normalize(customer));
    } else {
      const { discountPercent } = await referral.getReferralSettings();
      info.referralGuestPercent = discountPercent > 0 ? discountPercent : 0;
      const here = req.method === 'GET' ? String(req.originalUrl || '') : '';
      if (/^\/order(\?|$)/.test(here) && here.length <= 400) info.referralLoginNext = here;
    }
  } catch (e) {
    console.error('[order] friend discount note failed:', e.message);
  }
  return info;
}

module.exports = function registerOrdersRoutes(app) {


  // The order form. The same page also opens from the private link in the "you did not finish" email (/order/resume/<code>).
  const showOrderForm = ah(async (req, res) => {
    res.locals.readyBy = await readyBy.forForm(db); // "ready to ship by about ..." (null when switched off)
    const blocked = await db.find('blocked_dates', {}, { date: 1 });
    const services = await getAllServices();
    const activeOffer = await db.findOne('offers', { active: true });
    const offerDiscount = activeOffer ? (activeOffer.discount_percent || 0) : 0;
    const old = {};
    if (req.query.art_type) old.art_type = req.query.art_type;
    if (req.query.size) old.size = req.query.size;
    if (req.query.frame) old.frame = pricing.core.normalizeFrame(req.query.frame);
    if (req.query.faces && /^[1-4]$/.test(String(req.query.faces))) old.faces_count = String(req.query.faces); // the form itself shows only the numbers the chosen style and size take
    old.country = canonicalCountry(req.query.country) || 'India';
    // "Gift this" (after a delivery) opens the form with a short gift note on top. Only the exact value 1 counts; nothing else from the link is kept.
    if (req.query.gift === '1') old.gift = '1';
    // Only an occasion from the homepage list is kept (the occasion pages and cards send it here).
    if (req.query.occasion) old.occasion = await gifts.pickOccasion(req.query.occasion, db);
    // The private link from the reminder email brings their earlier answers back. A wrong or old link just shows the empty form.
    // Nothing from the saved row is shown unless the code matches, and the page is kept out of search engines and caches.
    if (req.params && req.params.token !== undefined) {
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
      try {
        if (recovery.looksLikeToken(req.params.token)) {
          const mdbR = await db.getDB();
          const saved = await mdbR.collection('order_progress').findOne({ resume_token_hash: recovery.hashToken(req.params.token), converted: false });
          if (saved && Date.parse(saved.resume_expires_at) > Date.now()) {
            const back = recovery.prefillFrom(saved);
            if (back.frame) back.frame = pricing.core.normalizeFrame(back.frame);
            if (back.faces_count && !/^[1-4]$/.test(String(back.faces_count))) delete back.faces_count;
            if (back.country) back.country = canonicalCountry(back.country) || 'India';
            if (back.occasion) back.occasion = await gifts.pickOccasion(back.occasion, db);
            if (!back.occasion) delete back.occasion;
            Object.assign(old, back);
          }
        }
      } catch (e) { console.error('[order] could not use a continue link:', e && e.message); }
    }
    // Prefill contact + delivery address fields when they arrive as query params —
    // this is how "Use for New Order" on a saved address links here.
    ['name', 'phone', 'email', 'address_line', 'city', 'state', 'pincode'].forEach(f => {
      if (req.query[f]) old[f] = req.query[f];
    });
    // If nothing was passed in and the customer is logged in, quietly prefill
    // their contact details from their account so returning customers don't
    // have to retype their name/phone/email every single order.
    let loggedInRecord = null;
    if (req.session && req.session.customerId) {
      const loggedInCustomer = await db.findById('customers', req.session.customerId);
      loggedInRecord = loggedInCustomer;
      if (loggedInCustomer) {
        if (!old.name) old.name = loggedInCustomer.name;
        if (!old.phone && loggedInCustomer.phone) old.phone = loggedInCustomer.phone;
        if (!old.email && loggedInCustomer.email) old.email = loggedInCustomer.email;
      }
    }
    let presetPrice = '';
    // "Create Artwork Like This" (and the older links of a piece in the shop): the piece's art type and size are put in the form, unless the
    // link already says another size. The piece is only a picture to follow: the price always comes from the price list, whatever the piece is.
    // (Ready-made originals are no longer sold on the website, so an old "buy this original" link simply becomes the same thing.)
    if (req.query.artwork_id) {
      const ref = await getPricedCommission(req.query.artwork_id);
      if (ref) {
        res.locals.commissionRef = ref;
        old.ref_artwork_id = ref.id;
        if (!req.query.art_type) old.art_type = ref.category;
        if (!req.query.size && ref.size) old.size = ref.size;
      }
    }
    Object.assign(res.locals, await referralFormInfo(req, loggedInRecord));
    res.render('order', { success: null, error: null, blockedDates: blocked.map(r => r.date), old, services, offerDiscount, presetPrice });
  });
  app.get('/order', showOrderForm);
  app.get('/order/resume/:token', showOrderForm);

   app.post('/order', uploadLimiter, usesUpload((req, res, next) => {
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
        res.locals.commissionRef = (req.body && req.body.ref_artwork_id) ? await getPricedCommission(req.body.ref_artwork_id) : null;
        Object.assign(res.locals, await referralFormInfo(req));
        res.render('order', { success: null, error: message, blockedDates: blocked.map(r => r.date), old: req.body, services, offerDiscount, presetPrice: req.body.preset_price || '' });
      })().catch(next);
    });
  }), csrfCheck, ah(async (req, res) => {
    res.locals.readyBy = await readyBy.forForm(db);
    let { name, phone, email, art_type, size, delivery_date, estimated_price, address_line, city, state, pincode, coupon_code, frame, occasion } = req.body;
    const pcfg = res.locals.pricingCfg;
    phone = cleanPhone(phone);
    // Gifting: the occasion (only one from the homepage list) and the optional message for the card.
    const occasionName = await gifts.pickOccasion(occasion, db);
    const giftMessage = gifts.cleanMessage(req.body.gift_message);
    const country = canonicalCountry(req.body.country);
    // ---- Ready-made originals are no longer sold on the website ----
    // The only way a form carries an original's id is an old page left open (or an old link). It is refused kindly, with nothing created, and
    // the customer is shown the normal form to order a portrait made for them. Orders for originals placed EARLIER keep working: they run on the
    // order itself (payment, tracking), not on this form.
    if (req.body.artwork_id) {
      Object.assign(res.locals, await referralFormInfo(req));
      return res.status(400).render('order', { success: null, error: await originalUnavailableText(), blockedDates: [], old: {}, services: await getAllServices(), offerDiscount: 0, presetPrice: '' });
    }
    const originalArtwork = null;
    // ---- Commission artwork reference: its own price applies to its own category + size only ----
    let commissionRef = null, basePriceOverride = null;
    if (!originalArtwork && req.body.ref_artwork_id) {
      commissionRef = await getPricedCommission(req.body.ref_artwork_id);
      basePriceOverride = commissionOverridePrice(commissionRef, art_type, size);
      res.locals.commissionRef = commissionRef;
    }
    // Validate frame + number of people against what the admin allows.
    frame = pcfg.frame.enabled ? pricing.core.normalizeFrame(frame) : 'No Frame';
    const askedFaces = String(req.body.faces_count || '1');
    let facesKey = originalArtwork ? '1' : (pcfg.subjects[askedFaces] ? askedFaces : '1');
    const wantsExpress = !originalArtwork && req.body.express === '1';
    const wantsCustom = !originalArtwork && req.body.custom_requirements === '1';
    const blocked = await db.find('blocked_dates', {}, { date: 1 });
    const blockedDates = blocked.map(r => r.date);
    const services = await getAllServices();
    const activeOffer = await db.findOne('offers', { active: true });
    const offerDiscount = activeOffer ? (activeOffer.discount_percent || 0) : 0;
    const fail = async (message) => {
      Object.assign(res.locals, await referralFormInfo(req));
      return res.render('order', { success: null, error: message, blockedDates, old: req.body, services, offerDiscount, presetPrice: req.body.preset_price || '' });
    };

    // Number of people. An art style with an exact price list (2, 3 and 4 people in each size) takes only the numbers that have a price in the chosen size:
    // anything else is refused with the reason, never quietly charged as one person. Other styles use the multipliers from Delivery & Extra Charges.
    const pubCfg = pricing.publicConfig(pcfg);
    const styleNow = originalArtwork ? null : pricing.core.findService(services, art_type);
    const exactPeople = pricing.core.tableMode(styleNow, pubCfg);
    if (exactPeople) {
      if (/^[1-4]$/.test(askedFaces)) facesKey = askedFaces;
      if (pricing.core.servicePrice(styleNow, size) > 0 && pricing.core.peopleOffered(styleNow, size, pubCfg).indexOf(facesKey) === -1) {
        return fail('Sorry, ' + art_type + ' in size ' + size + ' is not available for ' + FACE_LABELS_EXACT[facesKey] + '. Please choose a bigger size, or fewer people. For more people you can ask for a custom price.');
      }
    }

    if (delivery_date && blockedDates.includes(delivery_date)) return fail('Sorry, that delivery date is not available. Please choose a different date.');
    email = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) return fail('Please enter a valid email address - we send your order confirmation and tracking code there.');
    if (!/^\+?\d{7,15}$/.test(phone)) return fail('Please enter a valid phone number (7-15 digits, with country code if outside India).');
    if (!country) return fail('Please choose the country we should deliver to.');
    if (!address_line || !city || !state || !pincode) return fail('Please fill in your full delivery address.');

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
    let validCoupon = null;
    let appliedCouponCode = null;
    if (coupon_code) {
      const couponResult = await checkCoupon(coupon_code);
      if (couponResult.valid) {
        validCoupon = couponResult.coupon;
        appliedCouponCode = couponResult.coupon.code;
      }
    }
    // referral.pickDiscount holds the rule (coupon replaces; otherwise the better of offer / friend discount)
    // and says which one applied, so the order can show it.
    const pickedDiscount = referral.pickDiscount({ offerDiscount, referralDiscount, coupon: validCoupon });
    const discount_percent_applied = pickedDiscount.percent;
    // Recompute the true price server-side with the same calculator the order
    // form uses (public/js/pricing-core.js): art type + size, number of people,
    // frame, custom requirements, express, discount and worldwide delivery.
    // Nothing the browser sends (price, frame cost, shipping) is trusted.
    const quote = pricing.quote({
      services, artType: art_type, size,
      originalPrice: originalArtwork ? originalArtwork.price : undefined,
      basePriceOverride,
      subjects: facesKey, frame, customRequirements: wantsCustom, express: wantsExpress,
      country, discountPercent: discount_percent_applied
    }, pcfg);
    const framePrice = quote.framePrice;
    // Custom size (or an art type with no price yet) stays "to be confirmed" and is quoted manually.
    const priceAfterDiscount = quote.priceKnown ? quote.total : null;

    // "Ready by": a delivery date earlier than we can finish is refused, with the earliest date, so we never promise what we cannot do.
    // Custom work and originals get their date when the price is confirmed, so they are not held to the estimate.
    const datable = !originalArtwork && !wantsCustom && quote.priceKnown;
    const dateProblem = datable ? readyBy.tooEarlyMessage(delivery_date, res.locals.readyBy, wantsExpress) : '';
    if (dateProblem) return fail(dateProblem);
    const promised = datable && res.locals.readyBy ? (wantsExpress ? res.locals.readyBy.express : res.locals.readyBy.normal) : null;
    res.locals.promisedReadyBy = promised ? { date: promised.date, label: promised.label } : null;

    // Fold the choices into the free-text notes field, so they show up
    // everywhere notes already do — admin, emails, tracking — with no schema change.
    const extraNoteParts = [];
    if (originalArtwork) extraNoteParts.push(`ORIGINAL ARTWORK: "${originalArtwork.title}" (ID ${originalArtwork.id})`);
    // With the owner's own price list the frame is already inside the price, so the note says that instead of showing an amount that looks like an extra charge.
    if (frame === 'With Frame') extraNoteParts.push(`Frame: With Frame (${quote.listIncludesFrame ? (quote.priceKnown ? 'included in the price' : 'the price comes in the quotation') : '+' + inr(framePrice)})`);
    if (wantsExpress) extraNoteParts.push(`EXPRESS PRIORITY (+${inr(quote.expressFee)})`);
    if (wantsCustom) extraNoteParts.push(`CUSTOM REQUIREMENTS${quote.customFee ? ` (+${inr(quote.customFee)})` : ' — please review before starting'}`);
    if (commissionRef) extraNoteParts.push(`Based on artwork: "${commissionRef.title}" (ID ${commissionRef.id})${basePriceOverride ? ` — artwork price ${inr(basePriceOverride)}` : ''}`);
    if (!originalArtwork && facesKey !== '1') extraNoteParts.push(`Faces: ${(exactPeople ? FACE_LABELS_EXACT : FACE_LABELS)[facesKey]}`);
    // A style that is quoted, not priced (Acrylic, Canvas): the shop sees at once that a quotation is owed, and by when.
    if (!originalArtwork && !quote.priceKnown && pricing.core.fromPrice(styleNow) > 0) extraNoteParts.push(`QUOTATION REQUEST (from ${inr(pricing.core.fromPrice(styleNow))}) — send the price within 24 hours`);
    if (occasionName) extraNoteParts.push(`Occasion: ${occasionName}`);
    if (giftMessage) extraNoteParts.push(`GIFT MESSAGE — write it on a card: "${giftMessage}"`);
    if (!originalArtwork && !req.body.compressed_image_data && !req.file) extraNoteParts.push('NO REFERENCE PHOTO — ask the customer to send it');
    extraNoteParts.push(`Delivery to ${country} (${quote.shippingZone}: +${inr(quote.shippingCharge)})`);
    const notes = [extraNoteParts.join(' · '), req.body.notes].filter(Boolean).join(' — ');

    // Wallet redemption — never trust a client-submitted amount, only whether
    // they ticked the box; the actual rupee value is capped server-side (the
    // wallet pays for artwork, not for delivery).
    const walletUsed = quote.priceKnown ? referral.calcWalletRedemption(loggedInCustomer, quote.itemsAfterDiscount, req.body.use_wallet === '1') : 0;
    const finalPrice = priceAfterDiscount !== null ? (priceAfterDiscount - walletUsed) : null;

    // [P0] Idempotency: if this exact form was already submitted (a double tap, a retry), show the existing order instead of creating another.
    // The fingerprint says WHAT was submitted (choices + reference photo). The same token with the same content is the same order; the
    // same token with a different photo, size or notes (a form that was still open after the first order) is a NEW order and is never swallowed.
    // Commission orders are unlimited: any number of customers can order the same size, with any number of different photos.
    const photoKey = req.body.compressed_image_data ? String(req.body.compressed_image_data) : (req.file && req.file.buffer ? req.file.buffer : '');
    // More reference photos (up to 3, services/extra-photos.js). A ready-made original has no photo to send.
    const moreFound = originalArtwork ? { photos: [], dropped: 0 } : extraPhotos.pick(req.body.extra_image_data);
    const fingerprint = crypto.createHash('sha256')
      .update(JSON.stringify([art_type, size, frame, facesKey, wantsExpress, wantsCustom, delivery_date || '', req.body.notes || '', occasionName || '', giftMessage,
        originalArtwork ? originalArtwork.id : (commissionRef ? commissionRef.id : ''), name, email, phone, address_line, city, state, pincode, country, coupon_code || '', req.body.use_wallet || '']))
      .update(photoKey).update(moreFound.photos.join('|')).digest('hex').slice(0, 40);
    let checkoutToken = String(req.body.checkout_token || '').slice(0, 64) || null;
    if (checkoutToken) {
      const dup = await db.findOne('orders', { checkout_token: checkoutToken });
      if (dup) {
        if (!dup.checkout_fingerprint || dup.checkout_fingerprint === fingerprint) return res.render('order', { success: dup.order_code, error: null, blockedDates, old: {}, services, offerDiscount, presetPrice: '' });
        checkoutToken = crypto.randomUUID();
      }
    }

    const order_code = genOrderCode();
    // Prefer the pre-compressed base64 image sent as a hidden field — the raw
    // <input type=file> handle can go stale on some Android Chrome versions
    // (ERR_UPLOAD_FILE_CHANGED), which was silently failing the whole order.
    // (the customer's photos are private: services/photo-vault.js)
    const refImage = req.body.compressed_image_data
      ? await photoVault.storeDataUri(req.body.compressed_image_data, 'orders')
      : await photoVault.store(req.file, 'orders');
    // The extra photos are saved one by one. One that cannot be saved never stops the order: the shop is told in the order notes, to ask for it.
    const extraUrls = [];
    let extraLost = moreFound.dropped;
    for (const copy of moreFound.photos) {
      try { const url = await photoVault.storeDataUri(copy, 'orders'); if (url) extraUrls.push(url); else extraLost += 1; }
      catch (e) { extraLost += 1; console.error('[order] an extra photo could not be saved:', e && e.message); }
    }
    // [P0] Claim coupon use and wallet balance ATOMICALLY before creating the order.
    const mdb = await db.getDB();
    let couponClaimed = false;
    let walletDebited = 0;
    if (appliedCouponCode) {
      const c = await mdb.collection('coupons').updateOne(
        { code: appliedCouponCode, active: true,
          $expr: { $or: [{ $not: ['$max_uses'] }, { $lt: [{ $ifNull: ['$used_count', 0] }, '$max_uses'] }] } },
        { $inc: { used_count: 1 } });
      if (c.modifiedCount !== 1) return fail('That coupon has just reached its usage limit. Please remove it and try again.');
      couponClaimed = true;
    }
    if (walletUsed > 0 && loggedInCustomer) {
      const w = await mdb.collection('customers').updateOne(
        { _id: new db.ObjectId(loggedInCustomer.id), wallet_balance: { $gte: walletUsed } },
        { $inc: { wallet_balance: -walletUsed } });
      if (w.modifiedCount !== 1) {
        if (couponClaimed) await mdb.collection('coupons').updateOne({ code: appliedCouponCode }, { $inc: { used_count: -1 } });
        return fail('Your wallet balance has changed. Please review your order and try again.');
      }
      walletDebited = walletUsed;
    }
    const undoClaims = async () => {
      if (couponClaimed) await mdb.collection('coupons').updateOne({ code: appliedCouponCode }, { $inc: { used_count: -1 } });
      if (walletDebited) await mdb.collection('customers').updateOne({ _id: new db.ObjectId(loggedInCustomer.id) }, { $inc: { wallet_balance: walletDebited } });
    };
    let newOrder;
    try {
    // The token field is only written when there is one: the database saves an empty field as null, and its unique index
    // would then refuse every later order that also has no token. Commission orders are unlimited.
    const orderDoc = { ...(checkoutToken ? { checkout_token: checkoutToken } : {}), ready_by_estimate: promised ? promised.date : null, checkout_fingerprint: fingerprint, payment_status: 'unpaid', quote_status: (finalPrice || originalArtwork) ? undefined : 'quote_requested', order_code, name, phone, email, art_type, size, reference_image: refImage, ...(extraUrls.length ? { extra_reference_images: extraUrls } : {}), delivery_date, notes: [notes, extraPhotos.lostNote(extraUrls.length, extraLost)].filter(Boolean).join(' — '), estimated_price: finalPrice ? String(Math.round(finalPrice)) : null, discount_percent_applied, discount_source: pickedDiscount.source, coupon_code: appliedCouponCode, wallet_used: walletUsed || 0, address_line, city, state, pincode, status: 'Received', flow_status: 'Awaiting Admin Confirmation', flow_history: [{ from: '', to: 'Order Placed', at: new Date().toISOString(), by: 'customer', note: '' }, { from: 'Order Placed', to: 'Awaiting Admin Confirmation', at: new Date().toISOString(), by: 'system', note: '' }], advance_amount: null, advance_payment_link: null, advance_paid: false, balance_amount: null, balance_payment_link: null, balance_paid: false, customer_id: (req.session && req.session.customerId) || null, frame, frame_price: framePrice, express_delivery: wantsExpress, faces_count: facesKey, country, shipping_zone: quote.shippingZone, shipping_charge: quote.shippingCharge, custom_requirements: wantsCustom, custom_fee: quote.customFee, price_breakdown: { art_base: quote.basePrice, subjects_extra: quote.subjectsExtra, frame: quote.framePrice, ...(quote.listIncludesFrame ? { frame_in_price: true } : {}), custom: quote.customFee, express: quote.expressFee, discount: quote.discountAmount, shipping: quote.shippingCharge, wallet: walletUsed || 0, total: finalPrice }, order_type: originalArtwork ? 'original' : 'commission', artwork_id: originalArtwork ? originalArtwork.id : null, artwork_title: originalArtwork ? originalArtwork.title : null, source_artwork_id: commissionRef ? commissionRef.id : null, traffic_source: traffic.snapshot(req), occasion: occasionName || null, gift_message: giftMessage || null };
    try {
      newOrder = await db.insertOne('orders', orderDoc);
    } catch (first) {
      // Two orders from ONE still-open form (for example two different photos) saved at the very same moment carry the same form token,
      // and the database lets only one of them keep it. The other is a new order too (a different photo or choice), so it is saved under
      // its own token instead of turning the customer away. The very same form pressed twice is not this case: it is handled below.
      if (!(checkoutToken && first && first.code === 11000 && /checkout_token/.test(String(first.message)))) throw first;
      const other = await db.findOne('orders', { checkout_token: checkoutToken });
      if (!other || !other.checkout_fingerprint || other.checkout_fingerprint === fingerprint) throw first;
      delete orderDoc._id;
      orderDoc.checkout_token = crypto.randomUUID();
      newOrder = await db.insertOne('orders', orderDoc);
    }
    } catch (e) {
      await undoClaims();
      if (e && e.code === 11000 && originalArtwork && /original_lock/.test(String(e.message))) {
        Object.assign(res.locals, await referralFormInfo(req));
        return res.status(400).render('order', { success: null, error: 'Sorry, this original artwork has just been reserved by another collector.', blockedDates: [], old: {}, services: await getAllServices(), offerDiscount: 0, presetPrice: '' });
      }
      if (e && e.code === 11000 && /checkout_token/.test(String(e.message))) {
        const dup2 = await db.findOne('orders', { checkout_token: checkoutToken });
        if (dup2 && (!dup2.checkout_fingerprint || dup2.checkout_fingerprint === fingerprint)) return res.render('order', { success: dup2.order_code, error: null, blockedDates, old: {}, services, offerDiscount, presetPrice: '' });
        if (dup2) return fail('We could not save your order just now. Please press "Place order" once more.');
      }
      throw e;
    }
    if (walletDebited > 0) {
      await mdb.collection('wallet_transactions').insertOne({ customer_id: loggedInCustomer.id, type: 'debit', amount: walletDebited, order_code, created_at: new Date().toISOString() }).catch(() => {});
    }
    // They finished the order — don't send them an "you forgot something" reminder later.
    if (email) {
      await mdb.collection('order_progress').updateOne({ email: email.trim().toLowerCase() }, { $set: { converted: true } });
    }

    const s = res.locals.settings;
    const trackUrl = trackLink.urlFor(newOrder, `${req.protocol}://${req.get('host')}`);
    const data = { name, order_code, art_type, size, notes, track_url: trackUrl, site_name: s.site_name };

    if (process.env.NOTIFY_EMAIL) {
      const addressLine = [address_line, city, state, pincode, country].filter(Boolean).join(', ');
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: `New Order Received - ${order_code}`,
        html: `<h2>New Order</h2><p><b>ID:</b> ${escapeHtml(order_code)}</p><p><b>Name:</b> ${escapeHtml(name)}</p><p><b>Phone:</b> ${escapeHtml(phone)}</p><p><b>Email:</b> ${email ? escapeHtml(email) : '-'}</p><p><b>Type:</b> ${escapeHtml(art_type)} / ${escapeHtml(size)}</p><p><b>Coupon:</b> ${appliedCouponCode ? escapeHtml(appliedCouponCode) : '-'}</p><p><b>Delivery Address:</b> ${addressLine ? escapeHtml(addressLine) : '-'}</p><p><b>Date:</b> ${delivery_date ? escapeHtml(delivery_date) : '-'}</p><p><b>Notes:</b> ${notes ? escapeHtml(notes) : '-'}</p>` });
    }
    if (email) {
      mailer.sendMail({ to: email, subject: renderTemplate(s.tmpl_order_received_subject, data), html: renderEmailTemplate(s.tmpl_order_received_body, data).replace(/\n/g, '<br>') });
    }
    notify.notifyOrder('order_received', { phone, order_code, customer_id: (req.session && req.session.customerId) || null }, data);

    // Payment is manual UPI ONLY. There is no online payment page at checkout: the order is saved, the admin confirms it
    // (an original is reserved for the customer at that moment), and the customer is then sent the UPI payment details
    // by email and WhatsApp and pays on /pay. Razorpay is not called for new orders.

    // `lead` lets the success page tell Google Analytics / Meta that a new order (or a price request) was placed.
    const lead = { type: (finalPrice || originalArtwork) ? 'order' : 'quote_request', code: order_code, value: finalPrice ? Math.round(finalPrice) : 0 };
    res.render('order', { success: order_code, error: null, blockedDates, old: {}, services, offerDiscount, presetPrice: '', lead });
  }));

  app.get('/track-order', (req, res) => res.render('track-order', { order: null, searched: false, presetOrderCode: req.query.order_code || '', otpNeeded: false, maskedEmail: '' }));

  // The private link in our emails and messages (services/track-link.js): it opens the customer's order without asking for
  // the phone number. It only LOOKS at the order; approving the artwork or asking for a change still needs the emailed code
  // (renderTrack and the buttons below are the same as after typing the phone number). A wrong link, a wrong signature and
  // a missing order all give the same answer: the normal Track Order form with the Order ID filled in, so nobody can use
  // this address to find out which orders exist.
  app.get('/track/:code/:token', ah(async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    const code = orderCodeOf(req.params.code);
    const order = code ? db.normalize(await db.findOne('orders', { order_code: code })) : null;
    if (!order || !trackLink.isValidToken(order, req.params.token)) {
      return res.render('track-order', { order: null, searched: false, presetOrderCode: code, otpNeeded: false, maskedEmail: '', linkNote: true });
    }
    trackauth.markLink(req, order.order_code);   // the link went to the customer's own email or WhatsApp: it may show the photos (and stays so while they ask for a code)
    await renderTrack(req, res, order, order.order_code);
  }));

  // The private invoice link the shop sends to a customer (by email or WhatsApp). No login is needed: the signature in
  // the link is the proof (services/invoice.js). A wrong code, a wrong signature and a missing order all show the same
  // "not found" page, so nobody can use this address to find out which order IDs exist.
  app.get('/invoice/:code/:token', ah(async (req, res) => {
    const order = db.normalize(await db.findOne('orders', { order_code: String(req.params.code || '').slice(0, 60) }));
    if (!order || !invoiceSvc.isValidToken(order, req.params.token)) return res.status(404).render('404');
    const led = await require('../services/ledger').totalsForOrder(order.id).catch(() => null);
    const artwork = order.artwork_id ? db.normalize(await db.findById('artworks', order.artwork_id)) : null;
    res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.render('account/invoice', { order, artwork, mode: 'public', money: invoiceSvc.money(order, led) });
  }));

  // [P0] Render the tracking page; sensitive actions (confirm / request changes) need an emailed code
  // when the order has an email on file. Orders with no email keep the old phone-only behaviour.
  async function paySummary(order) {
    try {
      if (!order || !order.flow_status) return null;
      const ledger = require('../services/ledger');
      const total = ledger.toMinor(order.estimated_price) || 0;
      if (!(total > 0)) return null;
      const t = await ledger.totalsForOrder(order.id);
      const paid = Math.max(0, t.paid - t.refunded);
      return { total, paid, remaining: Math.max(0, total - paid) };
    } catch (e) { console.error('[track-order] payment summary failed:', e.message); return null; }
  }
  async function renderTrack(req, res, order, orderCode, extra) {
    // This page holds the customer's photos and delivery details: no browser copy, no "came from" address for other websites, no search engines.
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
    const hasEmail = !!(order && order.email);
    const verified = !hasEmail || trackauth.isVerified(req, order.order_code);
    // Photos and delivery details are only shown to the customer (the private link, the emailed code, or an order with no email): see services/trackauth.js
    const privateView = trackauth.canSeePrivate(req, order);
    const paySum = await paySummary(order);
    // The artwork the customer picked from the shop (a ready-made original, or the artwork their order is based on),
    // in the size they chose when you have a photo for that size. Shown on the journey; no pick or a failure just means no picture.
    let chosen = null;
    try {
      const pickedId = order && (order.artwork_id || order.source_artwork_id);
      if (pickedId && /^[a-f0-9]{24}$/i.test(String(pickedId))) {
        const art = db.normalize(await db.findById('artworks', pickedId));
        if (art) {
          const bySize = art.size_images && typeof art.size_images === 'object' ? art.size_images : {};
          const url = bySize[order.size] || art.image;
          if (url) chosen = { url, title: art.title };
        }
      }
    } catch (e) { console.error('[track-order] picked artwork lookup failed:', e.message); }
    // The step-by-step "journey" (services/journey.js). If it ever failed, the page falls back to the simple tracker.
    let journey = null;
    // The delivery days typed for this customer's country group give the "expected arrival" date once the parcel is on its way.
    let deliveryRange = null;
    try { deliveryRange = order ? pricing.deliveryRange(res.locals.pricingCfg, order.country) : null; } catch (e) { deliveryRange = null; }
    try { journey = order ? require('../services/journey').buildJourney(order, { chosen, deliveryRange }) : null; }
    catch (e) { console.error('[track-order] journey failed:', e.message); }
    if (journey && !privateView) journey = photoVault.hideOwnPhotos(journey, order);   // the steps stay, the customer's pictures do not
    // "Wrong address or phone?" box (services/address-change.js). The street address is only put on the page after the e-mailed code is checked.
    let addressFix = null;
    try { addressFix = order ? addressChange.forPage(order, { verified: !!(hasEmail && verified) }) : null; }
    catch (e) { console.error('[track-order] address box failed:', e.message); }
    // "Order again" / "Gift this" once the parcel is delivered (services/reorder.js). Only the art type, size, frame and number of people go into the links.
    let reorderLinks = null;
    try { reorderLinks = order ? reorder.links(order) : null; }
    catch (e) { console.error('[track-order] order-again buttons failed:', e.message); }
    res.render('track-order', Object.assign({
      paySum, journey, addressFix, reorder: reorderLinks, privateView, photoDelete: photoVault.deleteState(order),
      order: order || undefined, searched: true, presetOrderCode: orderCode || '',
      otpNeeded: hasEmail && !verified, maskedEmail: hasEmail ? trackauth.maskEmail(order.email) : ''
    }, extra || {}));
  }
  const otpGate = (req, order) => !(order && order.email) || trackauth.isVerified(req, order.order_code);

  app.post('/track-order/otp/send', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    let otpMessage = null;
    if (order && order.email) {
      const r = await trackauth.sendOtp(order, res.locals.settings.site_name);
      otpMessage = r.error ? { error: r.error } : { ok: `We emailed a 6-digit code to ${trackauth.maskEmail(order.email)}.` };
    }
    await renderTrack(req, res, order, order_code, { otpMessage, otpSent: !!(otpMessage && otpMessage.ok) });
  }));

  app.post('/track-order/otp/verify', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    let otpMessage = null;
    if (order && order.email) {
      const r = await trackauth.verifyOtp(req, order, req.body.otp);
      otpMessage = r.error ? { error: r.error } : { ok: 'Verified. You can now confirm or request changes.' };
    }
    await renderTrack(req, res, order, order_code, { otpMessage, otpSent: true });
  }));


  app.post('/track-order', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    await renderTrack(req, res, order, order_code);
  }));

  app.post('/track-order/confirm', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    if (order && order.final_artwork_image && !order.customer_confirmed && otpGate(req, order)) {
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
    const refreshed = await findOrderByCodeAndPhone(order_code, req.body.phone);
    await renderTrack(req, res, refreshed, order_code);
  }));

  // Customer asks for a small tweak instead of approving. Capped at 3 requests
  // per order so it stays a polish step, not an open-ended redo.
  // "Delete my photos": the customer asks, the owner deletes them from the picture storage (Admin > Orders). It is a request and not an
  // instant delete on purpose: while the artwork is still being made the photo is needed to finish it, so the owner decides when. Only someone
  // who may see the photos (the private link or the emailed code) can ask, and asking twice changes nothing.
  app.post('/track-order/photos/delete-request', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    let photoNote = null;
    if (order && trackauth.canSeePrivate(req, order)) photoNote = { ok: photoRequests.WORDS[await photoRequests.ask(order)] };
    else if (order) photoNote = { error: 'Please enter the 6-digit code we emailed you first.' };
    const refreshed = await findOrderByCodeAndPhone(order_code, req.body.phone);
    await renderTrack(req, res, refreshed, order_code, { photoNote });
  }));

  app.post('/track-order/revision', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const message = String(req.body.revision_message || '').trim().slice(0, 1000);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    let revisionError = null;
    if (order && order.final_artwork_image && !order.customer_confirmed && otpGate(req, order)) {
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
    const refreshed = await findOrderByCodeAndPhone(order_code, req.body.phone);
    await renderTrack(req, res, refreshed, order_code, { revisionError });
  }));

  // The customer fixes the delivery address or phone of their own order (services/address-change.js for the rules).
  // Needs the e-mailed code, works only before the parcel is sent, at most 3 times. The change is saved only if the order is still
  // not sent at the moment of saving. The shop is told what changed and the customer gets a copy, so a change they did not make is noticed.
  app.post('/track-order/address', trackLimiter, ah(async (req, res) => {
    const order_code = orderCodeOf(req.body.order_code);
    const order = await findOrderByCodeAndPhone(order_code, req.body.phone);
    let addressError = null, addressOk = null;
    if (order) {
      const can = addressChange.availability(order);
      if (!can.ok) addressError = addressChange.MESSAGES[can.reason];
      else if (!otpGate(req, order)) addressError = addressChange.MESSAGES.verify;
      else {
        const r = addressChange.clean(req.body, order);
        if (!r.ok) addressError = r.error;
        else if (!r.changed.length) addressOk = 'Everything was already the same, so nothing was changed.';
        else {
          const at = new Date().toISOString();
          const mdb = await db.getDB();
          const saved = await mdb.collection('orders').updateOne(
            { _id: new db.ObjectId(order.id), status: { $nin: addressChange.CLOSED_STATUS }, flow_status: { $nin: addressChange.CLOSED_FLOW } },
            { $set: Object.assign({}, r.values, { address_changed_at: at }), $push: { address_changes: { at, changed: r.changed, before: r.before, after: r.values } } });
          if (!saved || saved.matchedCount !== 1) {
            // The order was sent or cancelled a moment ago: say which, in words.
            const now = addressChange.availability(db.normalize(await db.findById('orders', order.id)));
            addressError = addressChange.MESSAGES[now.ok ? 'shipped' : now.reason];
          } else {
            addressOk = 'Saved. We have e-mailed you a copy, and your parcel will go to these new details.';
            const siteName = (res.locals.settings && res.locals.settings.site_name) || 'Kishor Kanna Arts';
            try {
              await mailer.sendMail({ to: order.email, subject: `Your delivery details were updated - ${order.order_code}`,
                html: `<p>Hi ${escapeHtml(order.name)},</p><p>The delivery details of your order <b>${escapeHtml(order.order_code)}</b> were changed on our website.</p><p><b>New:</b> ${escapeHtml(addressChange.describe(r.values))}</p><p><b>Before:</b> ${escapeHtml(addressChange.describe(r.before))}</p><p>If you did not do this, please message us on WhatsApp right away.</p><p>${escapeHtml(siteName)}</p>` });
              if (process.env.NOTIFY_EMAIL) {
                await mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: `Address changed by customer - ${order.order_code}`,
                  html: `<h2>Delivery details changed</h2><p><b>Order:</b> ${escapeHtml(order.order_code)} (${escapeHtml(order.status || '')})</p><p><b>Customer:</b> ${escapeHtml(order.name)}</p><p><b>New:</b> ${escapeHtml(addressChange.describe(r.values))}</p><p><b>Before:</b> ${escapeHtml(addressChange.describe(r.before))}</p><p>If the parcel label was already printed, please print it again. Find this order in Admin &gt; Orders.</p>` });
              }
            } catch (e) { console.error('[track-order] address e-mail failed:', e.message); }
          }
        }
      }
    }
    const refreshed = order ? db.normalize(await db.findById('orders', order.id)) : null;   // the phone may be new, and every form on the page carries it
    // When something was wrong the boxes are filled with what the customer typed, so nothing has to be typed again.
    const b = req.body || {};
    const typed = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const addressTyped = addressError ? { address_line: typed(b.address_line, 300), city: typed(b.city, 120), state: typed(b.state, 120), pincode: typed(b.pincode, 30), new_phone: typed(b.new_phone, 40) } : null;
    await renderTrack(req, res, refreshed, order_code, { addressError, addressOk, addressTyped });
  }));

  app.post('/coupon/validate', express.json(), ah(async (req, res) => {
    const result = await checkCoupon(req.body.code);
    if (!result.valid) return res.json({ valid: false, message: result.message });
    res.json({ valid: true, discount_percent: result.coupon.discount_percent, message: `Coupon applied: ${result.coupon.discount_percent}% off` });
  }));

  // ---- Abandoned order recovery: silent auto-save while the customer fills the form ----
  // Fired on a debounce from order.ejs once an email address is present. Upserts on email so re-saving overwrites the same row.
  // Never blocks or errors visibly to the customer: this is a best-effort background save, not part of the order itself.
  // Safety (services/order-recovery.js): rate limited, everything cleaned and capped, nothing saved for an address that has unsubscribed,
  // and typing an address again never earns it a second reminder inside 14 days.
  app.post('/order/save-progress', progressLimiter, express.json(), ah(async (req, res) => {
    const row = recovery.cleanProgress(req.body);
    if (!row) return res.json({ saved: false });
    const mdb = await db.getDB();
    if (await mdb.collection('email_optouts').findOne({ email: row.email })) return res.json({ saved: false });
    const now = Date.now();
    const existing = await mdb.collection('order_progress').findOne({ email: row.email });
    await mdb.collection('order_progress').updateOne(
      { email: row.email },
      {
        $set: Object.assign(row, {
          customer_id: (req.session && req.session.customerId) || null,
          updated_at: new Date(now).toISOString(),
          // Editing the form again earns a fresh reminder, unless this address was reminded in the last 14 days.
          reminder_sent: !recovery.rearm(existing, now)
        }),
        $setOnInsert: { created_at: new Date(now).toISOString(), converted: false }
      },
      { upsert: true }
    );
    res.json({ saved: true });
  }));};
