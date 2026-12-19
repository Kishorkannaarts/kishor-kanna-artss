// Customer accounts, addresses, wishlist, gift reminders, invoices
const bcrypt = require('bcryptjs');
const { button: emailButton } = require('../services/email-links');
const crypto = require('crypto');
const mailer = require('../mailer');
const db = require('../db');
const referral = require('../referral');
const refer = require('../services/refer');
const { ah, requireCustomer, getAllServices, withGridPrices } = require('../services/helpers');
const { nextOccurrence } = require('../services/cron');
const reorder = require('../services/reorder');
const { loginLimiter } = require('../services/limiters');

// Only allow redirects to pages on this site (blocks https://evil.com style links)
const safeNext = n => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//')) ? n : '';

// [P0] New session ID on every successful login/signup (prevents session fixation).
function startCustomerSession(req, res, customer, redirectTo) {
  req.session.regenerate((err) => {
    if (err) { console.error('[session regenerate]', err); return res.redirect('/account/login'); }
    req.session.customerId = customer._id ? customer._id.toString() : customer.id;
    req.session.customerName = customer.name;
    req.session.save(() => res.redirect(redirectTo));
  });
}

module.exports = function registerAccountRoutes(app) {


  // =========================================================
  // Customer Accounts
  // =========================================================
  // A friend who mistypes the referral code must be told. Otherwise the account is made with no discount, and a code
  // cannot be added afterwards.
  const unknownCodeMessage = (typed, where) => `We could not find the referral code "${String(typed).trim().slice(0, 30)}"${where}. Please check it with your friend, or clear the box to sign up without one.`;

  // Draws the sign-up page. `refDiscount` is the friend discount the admin has set (0 = none), so the welcome line
  // never promises a discount that does not exist.
  async function renderSignup(req, res, { error = null, old = {}, refCode = '' } = {}) {
    let refDiscount = 0;
    if (refCode && !error) { try { refDiscount = (await referral.getReferralSettings()).discountPercent; } catch (e) { refDiscount = 0; } }
    return res.render('account/signup', { error, old, refCode, refDiscount, next: safeNext(req.query.next) });
  }

  app.get('/account/signup', ah(async (req, res) => {
    if (req.session && req.session.customerId) return res.redirect('/account/dashboard');
    const wanted = String(req.query.ref || '').trim().slice(0, 60);
    let error = null;
    if (wanted) {
      let known = null;
      try { known = await referral.findReferrerByCode(wanted); } catch (e) { known = true; }   // if the check itself fails, do not scare the visitor
      if (!known) error = unknownCodeMessage(wanted, ' in your link');
    }
    return renderSignup(req, res, { error, refCode: wanted });
  }));

  app.post('/account/signup', loginLimiter, ah(async (req, res) => {
    const { name, email, phone, password, ref_code } = req.body;
    if (!name || !email || !password || password.length < 8) {
      return renderSignup(req, res, { error: 'Please fill all fields. Password must be at least 8 characters.', old: req.body, refCode: ref_code || '' });
    }
    const existing = await db.findOne('customers', { email: email.toLowerCase().trim() });
    if (existing) {
      return renderSignup(req, res, { error: 'An account with this email already exists. Please log in instead.', old: req.body, refCode: ref_code || '' });
    }
    // A code was typed but nobody owns it: say so now, before the account is made.
    if (referral.cleanReferralCode(ref_code) && !(await referral.findReferrerByCode(ref_code))) {
      return renderSignup(req, res, { error: unknownCodeMessage(ref_code, ''), old: req.body, refCode: String(ref_code).trim().slice(0, 60) });
    }
    const password_hash = bcrypt.hashSync(password, 10);
    const referral_code = await referral.generateUniqueReferralCode(name);
    const customer = await db.insertOne('customers', { name, email: email.toLowerCase().trim(), phone: phone || '', password_hash, referral_code, referred_by: null, wallet_balance: 0 });
    if (ref_code) await referral.linkReferralIfAny(customer, ref_code);
    return startCustomerSession(req, res, customer, safeNext(req.query.next) || '/account/dashboard');
  }));

  app.get('/account/login', (req, res) => {
    if (req.session && req.session.customerId) return res.redirect('/account/dashboard');
    res.render('account/login', { error: null, oldEmail: '', next: safeNext(req.query.next) });
  });

  app.post('/account/login', loginLimiter, ah(async (req, res) => {
    const { email, password } = req.body;
    const customer = await db.findOne('customers', { email: (email || '').toLowerCase().trim() });
    if (!customer || !bcrypt.compareSync(password || '', customer.password_hash)) {
      return res.render('account/login', { error: 'Incorrect email or password.', oldEmail: email || '', next: safeNext(req.query.next) });
    }
    return startCustomerSession(req, res, customer, safeNext(req.query.next || req.body.next) || '/account/dashboard');
  }));

  // ---- Forgot / reset password ----
  // The emailed token is random and single-use; only its SHA-256 hash is stored,
  // so a database leak never exposes a usable reset link. Always answer with the
  // same message so the form can't be used to discover which emails have accounts.
  const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

  app.get('/account/forgot-password', (req, res) => res.render('account/forgot-password', { sent: false, error: null }));

  app.post('/account/forgot-password', loginLimiter, ah(async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    const customer = email ? await db.findOne('customers', { email }) : null;
    if (customer) {
      const token = crypto.randomBytes(24).toString('hex');
      await db.updateById('customers', customer._id.toString(), {
        reset_token_hash: hashToken(token),
        reset_expires: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      });
      const s = res.locals.settings;
      const link = `${res.locals.siteUrl}/account/reset-password/${token}`;
      mailer.sendMail({ to: email, subject: `Reset your ${s.site_name} password`,
        html: `<p>Hi ${String(customer.name || '').replace(/[<>&]/g, '')},</p><p>Tap the button below to choose a new password. It works for 1 hour.</p>${emailButton(link, 'Choose a new password')}<p>If you didn't ask for this, you can ignore this email.</p>` });
    }
    res.render('account/forgot-password', { sent: true, error: null });
  }));

  async function findByResetToken(token) {
    return db.findOne('customers', { reset_token_hash: hashToken(token), reset_expires: { $gt: new Date().toISOString() } });
  }

  app.get('/account/reset-password/:token', ah(async (req, res) => {
    const customer = await findByResetToken(req.params.token);
    res.render('account/reset-password', { valid: !!customer, error: null, token: req.params.token });
  }));

  app.post('/account/reset-password/:token', loginLimiter, ah(async (req, res) => {
    const customer = await findByResetToken(req.params.token);
    if (!customer) return res.render('account/reset-password', { valid: false, error: null, token: req.params.token });
    const { new_password, confirm_password } = req.body;
    if (!new_password || new_password.length < 8) {
      return res.render('account/reset-password', { valid: true, error: 'Password must be at least 8 characters.', token: req.params.token });
    }
    if (new_password !== confirm_password) {
      return res.render('account/reset-password', { valid: true, error: 'The two passwords do not match.', token: req.params.token });
    }
    await db.updateById('customers', customer._id.toString(), {
      password_hash: bcrypt.hashSync(new_password, 10),
      reset_token_hash: null,
      reset_expires: null
    });
    res.render('account/login', { error: null, oldEmail: customer.email, notice: 'Password updated. Please log in.' });
  }));

  app.post('/account/logout', (req, res) => {
    // [P0] Destroy the server-side session and clear the cookie.
    req.session.destroy(() => { res.clearCookie('connect.sid'); res.redirect('/'); });
  });

  app.get('/account/dashboard', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    const orders = db.normalize(await db.find('orders', { customer_id: req.session.customerId }, { created_at: -1 }));
    // "Order again" / "Gift this" for the orders that have arrived (services/reorder.js).
    orders.forEach((o) => { try { o.reorder = reorder.links(o); } catch (e) { o.reorder = null; } });
    res.render('account/dashboard', { customer, orders });
  }));

  app.get('/account/referrals', requireCustomer, ah(async (req, res) => {
    let customer = db.normalize(await db.findById('customers', req.session.customerId));
    // Older accounts created before this feature existed won't have a code yet —
    // generate one on first visit so nobody is left without a shareable link.
    if (!customer.referral_code) {
      const code = await referral.generateUniqueReferralCode(customer.name);
      await db.updateById('customers', customer.id, { referral_code: code });
      customer = db.normalize(await db.findById('customers', req.session.customerId));
    }
    const { rewardAmount, discountPercent } = await referral.getReferralSettings();
    const referrals = db.normalize(await db.find('referrals', { referrer_id: customer.id }, { created_at: -1 }));
    // The Refer & Earn card (same one as the public /refer-and-earn page) needs the words, the invite link and the picture.
    const copy = refer.buildReferCopy({ rewardAmount, discountPercent });
    const share = refer.buildShare({ code: customer.referral_code, siteUrl: res.locals.siteUrl, siteName: res.locals.settings.site_name, discountPercent });
    res.render('account/referrals', { customer, referrals, rewardAmount, discountPercent, copy, share, picture: refer.pictureOf(res.locals.settings) });
  }));

  // ---------- Profile ----------
  app.get('/account/profile', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    res.render('account/profile', {
      customer,
      profileSuccess: req.query.saved === '1',
      profileError: null,
      passwordSuccess: req.query.pw === '1',
      passwordError: null
    });
  }));

  app.post('/account/profile', requireCustomer, ah(async (req, res) => {
    const { name, phone } = req.body;
    if (!name || !name.trim()) {
      const customer = db.normalize(await db.findById('customers', req.session.customerId));
      return res.render('account/profile', { customer, profileSuccess: false, profileError: 'Name is required.', passwordSuccess: false, passwordError: null });
    }
    await db.updateById('customers', req.session.customerId, { name: name.trim(), phone: (phone || '').trim() });
    req.session.customerName = name.trim();
    res.redirect('/account/profile?saved=1');
  }));

  app.post('/account/password', requireCustomer, ah(async (req, res) => {
    const { current_password, new_password, confirm_password } = req.body;
    const customer = await db.findById('customers', req.session.customerId);
    const renderErr = (msg) => res.render('account/profile', {
      customer: db.normalize(customer), profileSuccess: false, profileError: null, passwordSuccess: false, passwordError: msg
    });

    if (!bcrypt.compareSync(current_password || '', customer.password_hash)) {
      return renderErr('Your current password is incorrect.');
    }
    if (!new_password || new_password.length < 8) {
      return renderErr('New password must be at least 8 characters.');
    }
    if (new_password !== confirm_password) {
      return renderErr('New password and confirmation do not match.');
    }
    const password_hash = bcrypt.hashSync(new_password, 10);
    await db.updateById('customers', req.session.customerId, { password_hash });
    res.redirect('/account/profile?pw=1');
  }));

  // ---------- Saved Addresses ----------
  app.get('/account/addresses', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    const addresses = db.normalize(await db.find('addresses', { customer_id: req.session.customerId }, { created_at: -1 }));
    res.render('account/addresses', { customer, addresses, addressError: null });
  }));

  app.post('/account/addresses', requireCustomer, ah(async (req, res) => {
    const { label, name, phone, address_line, city, state, pincode } = req.body;
    const country = require('../services/countries').canonicalCountry(req.body.country) || 'India';
    if (!name || !address_line || !city || !state || !pincode) {
      const customer = db.normalize(await db.findById('customers', req.session.customerId));
      const addresses = db.normalize(await db.find('addresses', { customer_id: req.session.customerId }, { created_at: -1 }));
      return res.render('account/addresses', { customer, addresses, addressError: 'Please fill in all the required address fields.' });
    }
    const isDefault = req.body.is_default === '1';
    // Only one address can be marked default — clear the flag on the rest
    // first so we never end up with two "defaults" showing at once.
    if (isDefault) {
      await db.getDB().then(d => d.collection('addresses').updateMany({ customer_id: req.session.customerId }, { $set: { is_default: false } }));
    }
    const existingCount = await db.count('addresses', { customer_id: req.session.customerId });
    await db.insertOne('addresses', {
      customer_id: req.session.customerId,
      label: (label || '').trim() || 'Address',
      name: name.trim(),
      phone: (phone || '').trim(),
      address_line: address_line.trim(),
      city: city.trim(),
      state: state.trim(),
      pincode: pincode.trim(),
      country,
      is_default: isDefault || existingCount === 0 // first saved address defaults automatically
    });
    res.redirect('/account/addresses');
  }));

  app.post('/account/addresses/:id/default', requireCustomer, ah(async (req, res) => {
    // Ownership check — only the address owner may change it.
    const address = await db.findById('addresses', req.params.id);
    if (address && address.customer_id === req.session.customerId) {
      const db_ = await db.getDB();
      await db_.collection('addresses').updateMany({ customer_id: req.session.customerId }, { $set: { is_default: false } });
      await db.updateById('addresses', req.params.id, { is_default: true });
    }
    res.redirect('/account/addresses');
  }));

  app.post('/account/addresses/:id/delete', requireCustomer, ah(async (req, res) => {
    // Ownership check — a customer can only ever delete their own saved address,
    // never one belonging to someone else even if they guess the id.
    const address = await db.findById('addresses', req.params.id);
    if (address && address.customer_id === req.session.customerId) {
      await db.deleteById('addresses', req.params.id);
    }
    res.redirect('/account/addresses');
  }));

  // ---------- Gift Reminders ----------
  app.get('/account/gift-reminders', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    const reminders = db.normalize(await db.find('gift_reminders', { customer_id: req.session.customerId }, { event_date: 1 }));
    res.render('account/gift-reminders-account', { customer, reminders, reminderError: null });
  }));

  app.post('/account/gift-reminders', requireCustomer, ah(async (req, res) => {
    const { recipient_name, occasion, event_date, remind_days_before, phone } = req.body;
    const isRecurring = req.body.recurring === '1';
    if (!recipient_name || !occasion || !event_date) {
      const customer = db.normalize(await db.findById('customers', req.session.customerId));
      const reminders = db.normalize(await db.find('gift_reminders', { customer_id: req.session.customerId }, { event_date: 1 }));
      return res.render('account/gift-reminders-account', { customer, reminders, reminderError: 'Please fill in the recipient, occasion and date.' });
    }
    const customer = await db.findById('customers', req.session.customerId);
    await db.insertOne('gift_reminders', {
      customer_id: req.session.customerId,
      name: customer.name,
      email: customer.email,
      phone: (phone || customer.phone || '').trim(),
      recipient_name: recipient_name.trim(),
      occasion: occasion.trim(),
      event_date: nextOccurrence(event_date, isRecurring),
      recurring: isRecurring,
      remind_days_before: Math.max(1, parseInt(remind_days_before, 10) || 7),
      reminder_sent: false
    });
    res.redirect('/account/gift-reminders');
  }));

  app.post('/account/gift-reminders/:id/delete', requireCustomer, ah(async (req, res) => {
    const reminder = await db.findById('gift_reminders', req.params.id);
    if (reminder && reminder.customer_id === req.session.customerId) {
      await db.deleteById('gift_reminders', req.params.id);
    }
    res.redirect('/account/gift-reminders');
  }));

  // ---------- Wishlist ----------
  app.post('/wishlist/:artworkId/toggle', requireCustomer, ah(async (req, res) => {
    const existing = await db.findOne('wishlist', { customer_id: req.session.customerId, artwork_id: req.params.artworkId });
    if (existing) {
      await db.deleteById('wishlist', existing._id.toString());
    } else {
      await db.insertOne('wishlist', { customer_id: req.session.customerId, artwork_id: req.params.artworkId });
    }
    // Send the visitor back to wherever they clicked the heart from (portfolio
    // grid, artwork detail page, or the wishlist page itself when removing).
    res.redirect(req.body.redirect_to || req.get('Referer') || '/portfolio');
  }));

  app.get('/account/wishlist', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    const wishRows = await db.find('wishlist', { customer_id: req.session.customerId }, { created_at: -1 });
    const artworkIds = wishRows.map(w => w.artwork_id).filter(Boolean);
    let artworks = [];
    if (artworkIds.length) {
      const db_ = await db.getDB();
      const validIds = artworkIds.filter(id => { try { new db.ObjectId(id); return true; } catch { return false; } });
      artworks = db.normalize(await db_.collection('artworks').find({ _id: { $in: validIds.map(id => new db.ObjectId(id)) } }).toArray());
      // Preserve most-recently-wished-first order rather than whatever order Mongo returns
      const orderIndex = artworkIds.reduce((acc, id, i) => { acc[id] = i; return acc; }, {});
      artworks.sort((a, b) => (orderIndex[a.id] ?? 999) - (orderIndex[b.id] ?? 999));
      // The price shown here is the price list's price for that style and size, like the shop's (never a price typed on the artwork itself).
      artworks = withGridPrices(artworks, await getAllServices());
    }
    res.render('account/wishlist', { customer, artworks });
  }));

  // ---------- Notifications ----------
  app.get('/account/notifications', requireCustomer, ah(async (req, res) => {
    const customer = db.normalize(await db.findById('customers', req.session.customerId));
    const notifications = db.normalize(await db.find('notifications', { customer_id: req.session.customerId }, { created_at: -1 }));
    // Viewing the page marks everything read — the bell badge clears next request.
    const mdb = await db.getDB();
    await mdb.collection('notifications').updateMany({ customer_id: req.session.customerId, read: false }, { $set: { read: true } });
    res.render('account/notifications', { customer, notifications });
  }));

  // ---------- Invoice ----------
  app.get('/account/invoice/:id', requireCustomer, ah(async (req, res) => {
    const order = db.normalize(await db.findById('orders', req.params.id));
    if (!order || order.customer_id !== req.session.customerId) {
      return res.status(404).send('Invoice not found.');
    }
    const artwork = order.artwork_id ? db.normalize(await db.findById('artworks', order.artwork_id)) : null;
    // The same money lines as the artist's Orders page (what was received, what is still due).
    const led = await require('../services/ledger').totalsForOrder(order.id).catch(() => null);
    res.render('account/invoice', { order, artwork, mode: 'customer', money: require('../services/invoice').money(order, led) });
  }));};
