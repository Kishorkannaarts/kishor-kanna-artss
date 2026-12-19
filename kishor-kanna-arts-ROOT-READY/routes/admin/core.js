// Admin: login, dashboard, analytics, settings, SEO, coupons, offers, referrals, calendar
const bcrypt = require('bcryptjs');
const db = require('../../db');
const referral = require('../../referral');
const refer = require('../../services/refer');
const { ah, csrfCheck, memoryUpload, requireAdmin, safeEqual, uploadImage, usesUpload } = require('../../services/helpers');
const { loginLimiter, adminCodeLimiter } = require('../../services/limiters');
const { cleanNumber } = require('../../services/pure');
const dashboard = require('../../services/dashboard');
const dashboardData = require('../../services/dashboard-data');
const morningSummary = require('../../services/morning-summary');
const trackauth = require('../../services/trackauth');
const audit = require('../../services/audit');
const traffic = require('../../services/traffic');
const gifts = require('../../services/gifts');
const readyBy = require('../../services/ready-by');
const backup = require('../../services/backup');
const adminCode = require('../../services/admin-code');

module.exports = function registerAdminCoreRoutes(app) {


  // =========================================================
  // ADMIN ROUTES
  // =========================================================

  // Live counters for the admin sidebar badges + dashboard to-do list.
  // Only runs for logged-in admins on /admin pages. Failures never block a page.
  app.use('/admin', async (req, res, next) => {
    if (!(req.session && req.session.isAdmin)) return next();
    try {
      const [newOrders, unreadMessages, pendingReviews, pendingGallery, waitlist, pendingPayments, pendingVouchers] = await Promise.all([
        db.count('orders', { status: 'Received' }),
        db.count('messages', { read: false }),
        db.count('testimonials', { approved: false }),
        db.count('gallery_photos', { approved: false }),
        db.count('course_waitlist'),
        db.count('manual_payments', { status: 'awaiting' }),   // UPI payments waiting for you to check your bank
        db.count('gift_vouchers', { status: 'payment_submitted' })   // gift voucher payments waiting for the same check
      ]);
      res.locals.adminBadges = { newOrders, unreadMessages, pendingReviews, pendingGallery, waitlist, pendingPayments, pendingVouchers };
    } catch (e) {
      res.locals.adminBadges = {};
    }
    next();
  });

  // ---- Login ----
  // With the "login code" switched on in Settings (services/admin-code.js), the right password is not enough in a browser the website does
  // not know: a 6-digit code that was e-mailed to the owner has to be typed too. It is off until the owner switches it on, and it asks
  // for nothing while e-mail is not set up, so it cannot lock the owner out.
  const SORRY = 'The login is not available for a moment. Please try again in a minute.';
  const NO_MAIL = 'We could not send your login code (the e-mail did not go out). Please try again in a minute.';
  const CODE_GONE = 'That code is no longer valid. Please log in again to get a new code.';

  // The login page: the password step or, while a code is waiting in this browser's session, the step where it is typed.
  const loginPage = (req, res, extra) => {
    const waiting = adminCode.pending(req.session, adminCode.LOGIN);
    res.render('admin/login', Object.assign({ error: null }, waiting ? { step: 'code', sentTo: waiting.sentTo, minutes: waiting.minutes, help: true } : {}, extra || {}));
  };

  // The login is complete. A brand-new session starts now (session fixation protection): a session id seen before logging in is useless
  // afterwards. remember = this browser is trusted for 30 days, so the code is not asked here again. -> whether it is remembered.
  const finishLogin = (req, res, remember) => new Promise((resolve) => {
    req.session.regenerate(async (err) => {
      if (err) {
        console.error('[admin login] session regenerate failed:', err);
        res.render('admin/login', { error: 'Login failed, please try again.' });
        return resolve(false);
      }
      req.session.isAdmin = true;
      req.session.adminUser = String(process.env.ADMIN_USERNAME || 'admin').slice(0, 60);   // who is acting, recorded on every payment decision
      let remembered = false;
      if (remember) {
        try { await adminCode.trustThisBrowser(req, res); remembered = true; } catch (e) { console.error('[admin login] could not remember this device:', e.message); }
      }
      res.redirect('/admin/dashboard');
      resolve(remembered);
    });
  });

  app.get('/admin/login', (req, res) => {
    if (req.session && req.session.isAdmin) return res.redirect('/admin/dashboard');
    loginPage(req, res);
  });

  app.post('/admin/login', loginLimiter, ah(async (req, res) => {
    // If the admin credentials were never configured, refuse every login.
    // (Otherwise an empty username/password could match "undefined"/"".)
    if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
      console.error('[admin login] ADMIN_USERNAME / ADMIN_PASSWORD are not set - login disabled.');
      return res.render('admin/login', { error: 'Admin login is not configured on the server yet.' });
    }
    const username = typeof req.body.username === 'string' ? req.body.username : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const validUser = safeEqual(username, process.env.ADMIN_USERNAME);
    const storedPass = process.env.ADMIN_PASSWORD;
    // ADMIN_PASSWORD may be a bcrypt hash (starts with $2) or plain text.
    // A hash is strongly recommended - see README.
    const validPass = storedPass.startsWith('$2') ? bcrypt.compareSync(password, storedPass) : safeEqual(password, storedPass);
    if (validUser && validPass) {
      // The right password. A browser the owner trusts goes straight in; with the login code on, any other browser is sent a code first.
      // (A wrong password never gets this far, so it never sends an e-mail.)
      let ask;
      try { ask = await adminCode.mustAsk(req); } catch (e) {
        console.error('[admin login] could not check the login code setting:', e);
        return res.render('admin/login', { error: SORRY, help: true });
      }
      if (!ask.ask) return finishLogin(req, res, false);
      const sent = await adminCode.issue(req, adminCode.LOGIN, 'login');
      if (sent.error) return res.render('admin/login', { error: NO_MAIL, help: true });
      // (sent.wait: a code went out less than a minute ago in this same browser. Nothing new is sent; the one that is waiting still works.)
      return res.redirect('/admin/login');
    }
    res.render('admin/login', { error: 'Invalid username or password' });
  }));

  // Typing the code. The ticked box "Remember this device" trusts this browser for 30 days.
  app.post('/admin/login/code', adminCodeLimiter, ah(async (req, res) => {
    if (req.session && req.session.isAdmin) return res.redirect('/admin/dashboard');
    const r = adminCode.check(req, adminCode.LOGIN, req.body && req.body.code);
    if (r.ok) {
      const remembered = await finishLogin(req, res, req.body.remember === '1');
      return audit.log(req, 'login.new_device', 'admin', null, { remembered });
    }
    if (r.error === 'locked') audit.log(req, 'login.code_locked', 'admin', null, null);
    // The page shows the code step only while a code is still waiting (after a typing mistake or a wrong code); after a lock-out, a
    // used-up or an old code the password step comes back.
    loginPage(req, res, { error: {
      format: 'Please type the 6 digits from the e-mail.',
      wrong: 'That code is not correct. You have ' + r.left + (r.left === 1 ? ' try' : ' tries') + ' left.',
      locked: 'Too many wrong codes. Please log in again to get a new code.'
    }[r.error] || CODE_GONE });
  }));

  app.post('/admin/login/code/resend', adminCodeLimiter, ah(async (req, res) => {
    if (req.session && req.session.isAdmin) return res.redirect('/admin/dashboard');
    if (!adminCode.pending(req.session, adminCode.LOGIN)) return res.render('admin/login', { error: CODE_GONE });
    const r = await adminCode.issue(req, adminCode.LOGIN, 'login');
    if (r.wait) return loginPage(req, res, { error: 'Please wait ' + r.wait + ' seconds before asking for another code.' });
    if (r.error) return loginPage(req, res, { error: NO_MAIL });
    loginPage(req, res, { notice: 'A new code was sent. The old one no longer works.' });
  }));

  // "Start over": forget the code that is waiting and go back to the password step.
  app.post('/admin/login/code/cancel', (req, res) => {
    delete req.session[adminCode.LOGIN];
    res.redirect('/admin/login');
  });

  app.post('/admin/logout', requireAdmin, (req, res) => req.session.destroy(() => { res.clearCookie('connect.sid'); res.redirect('/admin/login'); }));

  // The Dashboard. All the counting lives in services/dashboard.js (one definition per number, shared with the Orders page
  // filters), so every card opens a list with exactly that many rows. The numbers are loaded by services/dashboard-data.js, which the
  // morning summary e-mail uses too. Dates and the greeting use India time.
  app.get('/admin/dashboard', requireAdmin, ah(async (req, res) => {
    const { d, shop } = await dashboardData.load(new Date(), res.locals.pricingCfg);
    res.render('admin/dashboard', { d, shop });
  }));

  // ---- Analytics ----
  // Deeper trends than the Dashboard's snapshot: revenue and customer growth
  // over time, and top-performing art types. All computed from existing
  // collections — no new schema. Google Analytics traffic itself can't be
  // embedded here without Google API/OAuth credentials, so this just surfaces
  // whether GA is connected (via the Measurement ID already in Site Settings)
  // and links out to the real GA dashboard.
  app.get('/admin/analytics', requireAdmin, ah(async (req, res) => {
    const allOrders = db.normalize(await db.find('orders', {}, { created_at: -1 }));
    const allCustomers = db.normalize(await db.find('customers', {}, { created_at: -1 }));

    // Last 6 months (India calendar months), oldest to newest
    const monthKeys = [];
    for (let key = dashboard.istMonth(new Date()), i = 0; i < 6; i++, key = dashboard.previousMonth(key)) monthKeys.unshift({ key, label: dashboard.monthShort(key) });

    // Money collected in each month, counted the same way as the Dashboard (payment ledger + the older paid ticks, each payment once).
    const ledgerRows = await db.find('payment_transactions', {}, { created_at: 1 }, 0, { order_id: 1, type: 1, amount_minor: 1, created_at: 1 }).catch(() => []);
    const led = dashboard.ledgerIndex(ledgerRows);
    const revenueByMonth = monthKeys.map(m => ({ label: m.label, total: Math.max(0, dashboard.monthReceived(m.key, allOrders, ledgerRows, led)) }));
    const maxMonthRevenue = Math.max(1, ...revenueByMonth.map(m => m.total));

    const customersByMonth = monthKeys.map(m => ({
      label: m.label,
      count: allCustomers.filter(c => dashboard.istMonth(c.created_at) === m.key).length
    }));
    const maxMonthCustomers = Math.max(1, ...customersByMonth.map(m => m.count));

    // Top art types by order count
    const typeCounts = {};
    allOrders.forEach(o => {
      if (!o.art_type) return;
      typeCounts[o.art_type] = (typeCounts[o.art_type] || 0) + 1;
    });
    const topArtTypes = Object.entries(typeCounts)
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
    const maxTypeCount = Math.max(1, ...topArtTypes.map(t => t.count));

    const nonCancelled = allOrders.filter(o => o.status !== 'Cancelled');
    const pricedOrders = nonCancelled.filter(o => o.estimated_price);
    const avgOrderValue = pricedOrders.length
      ? pricedOrders.reduce((sum, o) => sum + (parseFloat(o.estimated_price) || 0), 0) / pricedOrders.length
      : 0;

    res.render('admin/analytics', {
      revenueByMonth, maxMonthRevenue,
      customersByMonth, maxMonthCustomers,
      topArtTypes, maxTypeCount,
      sources: traffic.summarize(allOrders, 8),
      giftStats: gifts.summarize(allOrders, 8),
      avgOrderValue,
      totalOrders: nonCancelled.length,
      totalCustomers: allCustomers.length
    });
  }));

  // Step-by-step help page for the admin panel
  app.get('/admin/help', requireAdmin, ah(async (req, res) => {
    let last = '';
    try { last = await db.getSetting('last_backup_at'); } catch (e) { last = ''; }
    const st = backup.status(last, Date.now());
    res.render('admin/help', { lastBackup: st.never ? '' : dashboard.istStamp(last), backupDue: st.due });
  }));

  // One-click backup of the important business data (JSON), see services/backup.js. Passwords and sign-in codes are never included.
  // When every part could be read, the time is written down so the Dashboard knows the backup is fresh (and reminds the owner after a week).
  app.get('/admin/backup', requireAdmin, ah(async (req, res) => {
    const now = Date.now();
    const out = await backup.build(db, { site: res.locals.settings.site_name || '', settings: res.locals.settings, now });
    if (!out.problems.length) { try { await db.setSetting('last_backup_at', new Date(now).toISOString()); } catch (e) { console.error('[backup] could not note the time:', e && e.message); } }
    audit.log(req, 'backup.download', 'backup', 'json', { problems: out.problems.length });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=kishor-kanna-arts-backup-' + dashboard.istDay(new Date(now)) + '.json');
    res.send(JSON.stringify(out, null, 2));
  }));

  // Small image uploader used by the Homepage Builder (custom sections). Answers
  // with JSON so the page can show the picture without reloading.
  app.post('/admin/upload-image', requireAdmin, usesUpload((req, res, next) => {
    memoryUpload.single('image')(req, res, (err) => {
      if (err) return res.status(400).json({ error: 'Please choose an image file (JPG or PNG, up to 15 MB).' });
      next();
    });
  }), csrfCheck, ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image was selected.' });
    if (!process.env.CLOUDINARY_CLOUD_NAME) return res.status(400).json({ error: 'Image uploads are not set up yet (Cloudinary). You can paste an image link instead.' });
    const url = await uploadImage(req.file, 'homepage');
    if (!url) return res.status(500).json({ error: 'Upload failed. Please try again.' });
    res.json({ url });
  }));

  // ---- Settings ----
  app.get('/admin/settings', requireAdmin, ah(async (req, res) => {
    const owner = morningSummary.ownerEmail();
    res.render('admin/settings', {
      summaryTo: owner ? trackauth.maskEmail(owner) : '',
      notice: String(req.query.notice || '').slice(0, 300), noticeWarn: req.query.warn === '1',
      loginCode: await adminCode.overview(req),
      lcNotice: String(req.query.lc || '').slice(0, 300), lcWarn: req.query.lcwarn === '1'
    });
  }));

  // "Send me the summary now": the same e-mail the website sends each morning, sent right away so the owner can see it.
  app.post('/admin/settings/morning-test', requireAdmin, csrfCheck, ah(async (req, res) => {
    const r = await morningSummary.sendNow();
    audit.log(req, 'settings.morning_test', 'setting', 'morning_summary', { ok: r.ok });
    const go = (msg, warn) => res.redirect('/admin/settings?notice=' + encodeURIComponent(msg) + (warn ? '&warn=1' : ''));
    if (r.ok) return go('A test summary was sent to ' + trackauth.maskEmail(r.to) + '. Please check your inbox (and the spam folder).');
    if (r.reason === 'no-address') return go('Your e-mail address is not set up on Render yet (NOTIFY_EMAIL), so there is nowhere to send it.', true);
    go('The test summary could not be sent: ' + (r.detail || 'please try again') + '.', true);
  }));

  // ---- Settings: the login code (the on/off switch is kept in its own place, not in the shop settings: see services/admin-code.js) ----
  // It can only be switched ON by typing back a test code that was e-mailed to NOTIFY_EMAIL, so a wrong address can never lock the owner out.
  const lcGo = (res, msg, warn) => res.redirect('/admin/settings?lc=' + encodeURIComponent(msg) + (warn ? '&lcwarn=1' : '') + '#login-code');
  const lcBlocked = () => (adminCode.emergencyOff() ? 'The login code is switched off by the ADMIN_LOGIN_CODE setting on Render, so it cannot be used now.'
    : (!adminCode.ownerEmail() ? 'Your e-mail address is not set up on Render yet (NOTIFY_EMAIL), so there is nowhere to send the code.' : ''));
  const TEST_PROBLEM = {
    none: () => 'There is no test code waiting. Press "Send me a test code" first.',
    expired: () => 'That test code has run out of time. Please send a new test code.',
    format: () => 'Please type the 6 digits from the e-mail.',
    wrong: (r) => 'That code is not correct. You have ' + r.left + (r.left === 1 ? ' try' : ' tries') + ' left.',
    locked: () => 'Too many wrong codes. Please send a new test code.'
  };

  app.post('/admin/settings/login-code/send-test', requireAdmin, csrfCheck, ah(async (req, res) => {
    const blocked = lcBlocked();
    if (blocked) return lcGo(res, blocked, true);
    if (await adminCode.isOn()) return lcGo(res, 'The login code is already on.');
    const r = await adminCode.issue(req, adminCode.TEST, 'test');
    if (r.wait) return lcGo(res, 'A test code was sent a moment ago. Please check your e-mail, or wait ' + r.wait + ' seconds and ask again.', true);
    if (r.error) return lcGo(res, 'The test code could not be sent, so the login code stays off. Please check that your e-mail works (Brevo or SMTP on Render), then try again.', true);
    lcGo(res, 'A test code was sent to ' + trackauth.maskEmail(r.to) + '. Type it below to switch the login code on. (Please look in the spam folder too.)');
  }));

  app.post('/admin/settings/login-code/on', requireAdmin, csrfCheck, ah(async (req, res) => {
    const blocked = lcBlocked();
    if (blocked) return lcGo(res, blocked, true);
    const r = adminCode.check(req, adminCode.TEST, req.body && req.body.code);
    if (!r.ok) return lcGo(res, TEST_PROBLEM[r.error](r), true);
    await adminCode.switchOn(req, res);   // this browser is trusted at the same time, so the owner is not asked again on the spot
    audit.log(req, 'login_code.on', 'setting', 'login_code', null);
    lcGo(res, 'The login code is now ON. This browser is trusted for ' + adminCode.TRUST_DAYS + ' days, so you will not be asked here.');
  }));

  app.post('/admin/settings/login-code/off', requireAdmin, csrfCheck, ah(async (req, res) => {
    const n = await adminCode.switchOff(res);
    audit.log(req, 'login_code.off', 'setting', 'login_code', { forgotten: n });
    lcGo(res, 'The login code is now OFF. Every trusted device was forgotten.');
  }));

  app.post('/admin/settings/login-code/forget', requireAdmin, csrfCheck, ah(async (req, res) => {
    const n = await adminCode.forgetAll(res);
    audit.log(req, 'login_code.forget', 'setting', 'login_code', { forgotten: n });
    lcGo(res, n ? 'All trusted devices were forgotten. Each one, this browser too, will ask for a code the next time it logs in.' : 'There were no trusted devices to forget.');
  }));

  app.post('/admin/settings/save', requireAdmin, memoryUpload.fields([{ name: 'logo', maxCount: 1 }, { name: 'hero_image', maxCount: 1 }, { name: 'about_image', maxCount: 1 }]), csrfCheck, ah(async (req, res) => {
    for (const [key, value] of Object.entries(req.body)) await db.setSetting(key, value);
    // Checkboxes are absent from req.body entirely when unchecked, so the generic
    // loop above can turn this ON but can never turn it back OFF. Handle it explicitly.
    await db.setSetting('courses_enabled', req.body.courses_enabled === 'on' ? 'on' : 'off');
    // The two reminder switches are checkboxes too. The hidden marker says "this page had them", so an old page that is still open in a
    // browser tab can never switch them off by accident. (Reminders are on until the owner unticks them.)
    // "1" = a page that had the payment and review boxes (an older page still open in a tab); "2" = a page that also has the quote box.
    if (req.body.auto_remind_form === '1' || req.body.auto_remind_form === '2') {
      await db.setSetting('auto_remind_payment', req.body.auto_remind_payment === 'on' ? 'on' : 'off');
      await db.setSetting('auto_remind_review', req.body.auto_remind_review === 'on' ? 'on' : 'off');
    }
    if (req.body.auto_remind_form === '2') await db.setSetting('auto_remind_quote', req.body.auto_remind_quote === 'on' ? 'on' : 'off');
    // The morning summary e-mail to the owner is on until unticked (the hidden marker keeps an old open page from switching it off by accident).
    if (req.body.morning_summary_form === '1') await db.setSetting('morning_summary', req.body.morning_summary === 'on' ? 'on' : 'off');
    const logoFile = req.files && req.files.logo && req.files.logo[0];
    const heroFile = req.files && req.files.hero_image && req.files.hero_image[0];
    const uploadedLogo = await uploadImage(logoFile, 'logo');
    if (uploadedLogo) await db.setSetting('logo_url', uploadedLogo);
    const uploadedHero = await uploadImage(heroFile, 'hero');
    if (uploadedHero) await db.setSetting('hero_image_url', uploadedHero);
    const aboutFile = req.files && req.files.about_image && req.files.about_image[0];
    const uploadedAbout = await uploadImage(aboutFile, 'about');
    if (uploadedAbout) await db.setSetting('about_image_url', uploadedAbout);
    res.redirect('/admin/settings');
  }));

  // ---- Per-Page SEO (title/description for key pages, no code changes needed) ----
  app.get('/admin/seo', requireAdmin, ah(async (req, res) => {
    res.render('admin/seo', {});
  }));

  app.post('/admin/seo/save', requireAdmin, ah(async (req, res) => {
    const seoKeys = [
      'seo_home_title', 'seo_home_description',
      'seo_shop_title', 'seo_shop_description',
      'seo_about_title', 'seo_about_description',
      'seo_how_title', 'seo_how_description',
      'seo_prices_title', 'seo_prices_description',
      'seo_contact_title', 'seo_contact_description',
      'seo_order_title', 'seo_order_description'
    ];
    for (const key of seoKeys) await db.setSetting(key, req.body[key] || '');
    res.redirect('/admin/seo');
  }));

  // ---- Calendar ----
  app.get('/admin/calendar', requireAdmin, ah(async (req, res) => {
    res.render('admin/calendar', {
      blocked: await db.find('blocked_dates', {}, { date: 1 }),
      ready: readyBy.settingsFrom(await db.getAllSettings()),
      shown: await readyBy.forForm(db), // what customers see on the order form right now (null when switched off)
      notice: String(req.query.msg || '').slice(0, 200)
    });
  }));

  // "Ready by" numbers: how long a portrait takes and how many the artist can finish in a week. Whole numbers only; anything else is refused, nothing is changed.
  app.post('/admin/calendar/lead-time', requireAdmin, ah(async (req, res) => {
    const days = readyBy.wholeNumber(req.body.lead_days, null, 1, 120);
    const cap = readyBy.wholeNumber(req.body.weekly_capacity, null, 1, 500);
    if (days === null || cap === null) return res.redirect('/admin/calendar?msg=' + encodeURIComponent('Not saved. Please use whole numbers: days from 1 to 120, portraits per week from 1 to 500.'));
    await db.setSetting('ready_by_enabled', req.body.enabled === '0' ? '0' : '1');
    await db.setSetting('ready_by_lead_days', String(days));
    await db.setSetting('ready_by_weekly_capacity', String(cap));
    res.redirect('/admin/calendar?msg=' + encodeURIComponent('Saved.'));
  }));

  app.post('/admin/calendar/block', requireAdmin, ah(async (req, res) => {
    const { date, reason } = req.body;
    if (date) {
      const mdb = await db.getDB();
      await mdb.collection('blocked_dates').updateOne({ date }, { $set: { date, reason: reason || '' } }, { upsert: true });
    }
    res.redirect('/admin/calendar');
  }));

  app.post('/admin/calendar/unblock', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('blocked_dates').deleteOne({ date: req.body.date });
    res.redirect('/admin/calendar');
  }));

  // ---- Email Templates ----
  app.get('/admin/email-templates', requireAdmin, (req, res) => res.render('admin/email-templates'));

  app.post('/admin/email-templates/save', requireAdmin, ah(async (req, res) => {
    for (const [key, value] of Object.entries(req.body)) {
      if (key.startsWith('tmpl_') || key === 'default_payment_link') await db.setSetting(key, value);
    }
    res.redirect('/admin/email-templates');
  }));

  // ---- Offers ----
  app.get('/admin/offers', requireAdmin, ah(async (req, res) => {
    res.render('admin/offers', { offers: db.normalize(await db.find('offers', {}, { created_at: -1 })) });
  }));

  app.post('/admin/offers/save', requireAdmin, memoryUpload.single('image'), csrfCheck, ah(async (req, res) => {
    const discount = cleanNumber(req.body.discount_percent, { fallback: 0, min: 0, max: 100 });
    const uploadedUrl = await uploadImage(req.file, 'offers');
    // A newly published offer becomes the one live offer, so the popup/banner
    // never end up showing more than one offer at once.
    const mdb = await db.getDB();
    await mdb.collection('offers').updateMany({}, { $set: { active: false } });
    await db.insertOne('offers', { title: req.body.title, message: req.body.message, discount_percent: discount, image: uploadedUrl, active: true });
    res.redirect('/admin/offers');
  }));

  app.post('/admin/offers/:id/toggle', requireAdmin, ah(async (req, res) => {
    const offer = await db.findById('offers', req.params.id);
    if (offer) {
      if (!offer.active) {
        // Turning one offer on turns every other offer off, so there is only
        // ever one live offer showing in the popup and homepage banner.
        const mdb = await db.getDB();
        await mdb.collection('offers').updateMany({}, { $set: { active: false } });
        await db.updateById('offers', req.params.id, { active: true });
      } else {
        await db.updateById('offers', req.params.id, { active: false });
      }
    }
    res.redirect('/admin/offers');
  }));

  app.post('/admin/offers/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('offers', req.params.id);
    res.redirect('/admin/offers');
  }));

  // ---- Coupon Codes ----
  app.get('/admin/referrals', requireAdmin, ah(async (req, res) => {
    const referrals = db.normalize(await db.find('referrals', {}, { created_at: -1 }));
    // Look up names/emails for display without an N+1 query per row.
    const customerIds = [...new Set(referrals.flatMap(r => [r.referrer_id, r.referred_id]).filter(Boolean))];
    const mdb = await db.getDB();
    const customers = await mdb.collection('customers').find({ _id: { $in: customerIds.map(id => new db.ObjectId(id)) } }).toArray();
    const byId = {};
    customers.forEach(c => { byId[c._id.toString()] = c; });
    const rows = referrals.map(r => ({
      ...r,
      referrer_name: byId[r.referrer_id] ? byId[r.referrer_id].name : '—',
      referrer_email: byId[r.referrer_id] ? byId[r.referrer_id].email : '',
    }));
    const { rewardAmount, discountPercent } = await referral.getReferralSettings();
    res.render('admin/referrals', {
      referrals: rows, rewardAmount, discountPercent,
      picture: refer.pictureOf(res.locals.settings),
      pictureFlash: ['saved', 'failed', 'badfile'].includes(req.query.picture) ? req.query.picture : '',
      cloudinaryReady: !!process.env.CLOUDINARY_CLOUD_NAME
    });
  }));

  // The picture on the Refer & Earn card (the place where the two friends are in the design). Upload a new one,
  // choose which part stays visible, or remove it to go back to the card's own drawing.
  app.post('/admin/referrals/picture', requireAdmin, usesUpload((req, res, next) => {
    memoryUpload.single('refer_image')(req, res, (err) => {
      if (err) return res.redirect('/admin/referrals?picture=badfile'); // not an image, or larger than 15 MB
      next();
    });
  }), csrfCheck, ah(async (req, res) => {
    const b = req.body || {};
    await db.setSetting('refer_image_focus', ['top', 'center', 'bottom'].includes(b.refer_image_focus) ? b.refer_image_focus : 'top');
    let flag = 'saved';
    if (b.remove_picture === 'on') {
      await db.setSetting('refer_image_url', '');
    } else if (req.file) {
      try {
        const url = await uploadImage(req.file, 'refer');
        if (url) await db.setSetting('refer_image_url', url); else flag = 'failed';
      } catch (e) {
        flag = (e && e.message === 'INVALID_FILE_TYPE') ? 'badfile' : 'failed';
        if (flag === 'failed') console.error('[refer picture] upload failed:', e && e.message);
      }
    }
    res.redirect('/admin/referrals?picture=' + flag);
  }));

  app.post('/admin/referrals/settings', requireAdmin, ah(async (req, res) => {
    // 0 is a real choice here (it switches the reward, or the friend's discount, off). Only a blank or unreadable box
    // keeps what was saved before. A discount can never be above 100%, and nothing can be negative.
    const current = await referral.getReferralSettings();
    await db.setSetting('referral_reward_amount', String(cleanNumber(req.body.reward_amount, { fallback: current.rewardAmount, min: 0, max: 100000 })));
    await db.setSetting('referral_discount_percent', String(cleanNumber(req.body.discount_percent, { fallback: current.discountPercent, min: 0, max: 100 })));
    res.redirect('/admin/referrals');
  }));

  app.get('/admin/coupons', requireAdmin, ah(async (req, res) => {
    res.render('admin/coupons', { coupons: db.normalize(await db.find('coupons', {}, { created_at: -1 })) });
  }));

  app.post('/admin/coupons/save', requireAdmin, ah(async (req, res) => {
    const code = String(req.body.code || '').trim().toUpperCase();
    const discount_percent = cleanNumber(req.body.discount_percent, { fallback: 0, min: 0, max: 100 });
    // Maximum uses: a whole number of 1 or more. Blank (or anything else) means unlimited.
    const maxUsesRaw = cleanNumber(req.body.max_uses, { fallback: 0, min: 0, max: 10000000, decimals: 0 });
    const max_uses = maxUsesRaw >= 1 ? maxUsesRaw : null;
    const expires_at = req.body.expires_at || null;
    // Where the code works: art orders, Studio Academy courses, or both. (Codes made before this existed work on orders only.)
    const scope = ['orders', 'courses', 'both'].includes(req.body.scope) ? req.body.scope : 'orders';
    if (code && discount_percent > 0) {
      // Codes are unique — re-creating an existing code replaces its terms rather
      // than silently creating a confusing duplicate.
      const mdb = await db.getDB();
      await mdb.collection('coupons').deleteMany({ code });
      await db.insertOne('coupons', { code, discount_percent, max_uses, used_count: 0, expires_at, active: true, scope });
    }
    res.redirect('/admin/coupons');
  }));

  app.post('/admin/coupons/:id/toggle', requireAdmin, ah(async (req, res) => {
    const coupon = await db.findById('coupons', req.params.id);
    if (coupon) await db.updateById('coupons', req.params.id, { active: !coupon.active });
    res.redirect('/admin/coupons');
  }));

  app.post('/admin/coupons/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('coupons', req.params.id);
    res.redirect('/admin/coupons');
  }));};
