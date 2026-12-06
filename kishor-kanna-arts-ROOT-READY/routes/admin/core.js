// Admin: login, dashboard, analytics, settings, SEO, coupons, offers, referrals, calendar
const bcrypt = require('bcryptjs');
const db = require('../../db');
const referral = require('../../referral');
const refer = require('../../services/refer');
const { ORDER_STATUSES, ah, csrfCheck, memoryUpload, requireAdmin, safeEqual, uploadImage } = require('../../services/helpers');
const { loginLimiter } = require('../../services/limiters');
const { cleanNumber } = require('../../services/pure');

module.exports = function registerAdminCoreRoutes(app) {


  // =========================================================
  // ADMIN ROUTES
  // =========================================================

  // Live counters for the admin sidebar badges + dashboard to-do list.
  // Only runs for logged-in admins on /admin pages. Failures never block a page.
  app.use('/admin', async (req, res, next) => {
    if (!(req.session && req.session.isAdmin)) return next();
    try {
      const [newOrders, unreadMessages, pendingReviews, pendingGallery, waitlist, pendingPayments] = await Promise.all([
        db.count('orders', { status: 'Received' }),
        db.count('messages', { read: false }),
        db.count('testimonials', { approved: false }),
        db.count('gallery_photos', { approved: false }),
        db.count('course_waitlist'),
        db.count('manual_payments', { status: 'awaiting' })   // UPI payments waiting for you to check your bank
      ]);
      res.locals.adminBadges = { newOrders, unreadMessages, pendingReviews, pendingGallery, waitlist, pendingPayments };
    } catch (e) {
      res.locals.adminBadges = {};
    }
    next();
  });

  app.get('/admin/login', (req, res) => {
    if (req.session && req.session.isAdmin) return res.redirect('/admin/dashboard');
    res.render('admin/login', { error: null });
  });

  app.post('/admin/login', loginLimiter, (req, res) => {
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
      // Regenerate the session on login (session fixation protection) — a
      // fresh session ID is issued now that the user has escalated to admin,
      // instead of reusing whatever pre-login session ID the browser had.
      return req.session.regenerate((err) => {
        if (err) {
          console.error('[admin login] session regenerate failed:', err);
          return res.render('admin/login', { error: 'Login failed, please try again.' });
        }
        req.session.isAdmin = true;
        req.session.adminUser = String(process.env.ADMIN_USERNAME || 'admin').slice(0, 60);   // who is acting, recorded on every payment decision
        res.redirect('/admin/dashboard');
      });
    }
    res.render('admin/login', { error: 'Invalid username or password' });
  });

  app.post('/admin/logout', requireAdmin, (req, res) => req.session.destroy(() => { res.clearCookie('connect.sid'); res.redirect('/admin/login'); }));

  app.get('/admin/dashboard', requireAdmin, ah(async (req, res) => {
    const counts = {
      artworks:     await db.count('artworks'),
      orders:       await db.count('orders'),
      newOrders:    await db.count('orders', { status: 'Received' }),
      messages:     await db.count('messages', { read: false }),
      testimonials: await db.count('testimonials', { approved: false }),
      subscribers:  await db.count('newsletter')
    };
    const recentOrders = db.normalize(await db.find('orders', {}, { created_at: -1 }, 5));

    const allOrders = db.normalize(await db.find('orders', {}, { created_at: -1 }));
    let totalReceived = 0, totalPending = 0, totalExpenses = 0;
    allOrders.forEach(o => {
      const adv = parseFloat(o.advance_amount) || 0;
      const bal = parseFloat(o.balance_amount) || 0;
      const exp = parseFloat(o.expenses) || 0;
      if (o.advance_amount) { if (o.advance_paid) totalReceived += adv; else totalPending += adv; }
      if (o.balance_amount) { if (o.balance_paid) totalReceived += bal; else totalPending += bal; }
      totalExpenses += exp;
    });
    const finance = { totalReceived, totalPending, totalExpenses, totalProfit: totalReceived - totalExpenses };

    // Order status breakdown (for the dashboard bar chart)
    const statusList = ORDER_STATUSES;
    const statusCounts = statusList
      .map(s => ({ status: s, count: allOrders.filter(o => o.status === s).length }))
      .filter(s => s.count > 0);
    const maxStatusCount = Math.max(1, ...statusCounts.map(s => s.count));

    // Orders placed per day, last 14 days
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const count = allOrders.filter(o => String(o.created_at || '').slice(0, 10) === key).length;
      days.push({ label: d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }), count });
    }
    const maxDayCount = Math.max(1, ...days.map(d => d.count));

    // Orders needing admin follow-up
    const now = new Date();
    const soon = new Date(now.getTime() + 3 * 86400000);
    const needsAttention = allOrders.filter(o => {
      if (o.status === 'Delivered' || o.status === 'Cancelled') return false;
      if (o.advance_amount && !o.advance_paid) return true;
      if (o.balance_amount && !o.balance_paid) return true;
      if (o.final_artwork_image && !o.customer_confirmed) return true;
      if (o.delivery_date) { const dd = new Date(o.delivery_date); if (dd >= now && dd <= soon) return true; }
      return false;
    }).slice(0, 8).map(o => {
      let reason = 'Delivery date coming up';
      if (o.advance_amount && !o.advance_paid) reason = 'Advance payment pending';
      else if (o.balance_amount && !o.balance_paid) reason = 'Balance payment pending';
      else if (o.final_artwork_image && !o.customer_confirmed) reason = 'Awaiting customer confirmation';
      return { ...o, reason };
    });

    // This month vs last month (orders placed + money received on those orders)
    const ym = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const thisKey = ym(new Date());
    const lastD = new Date(); lastD.setDate(1); lastD.setMonth(lastD.getMonth() - 1);
    const lastKey = ym(lastD);
    const monthStats = (key) => {
      const list = allOrders.filter(o => String(o.created_at || '').slice(0, 7) === key);
      let received = 0;
      list.forEach(o => {
        if (o.advance_amount && o.advance_paid) received += parseFloat(o.advance_amount) || 0;
        if (o.balance_amount && o.balance_paid) received += parseFloat(o.balance_amount) || 0;
      });
      return { orders: list.length, received };
    };
    const thisMonth = monthStats(thisKey), lastMonth = monthStats(lastKey);

    // Work that is open right now, grouped the way an artist thinks about it
    const open = allOrders.filter(o => o.status !== 'Delivered' && o.status !== 'Cancelled');
    const todo = {
      toConfirm:       allOrders.filter(o => o.status === 'Received').length,
      advancePending:  open.filter(o => o.advance_amount && !o.advance_paid).length,
      inProgress:      allOrders.filter(o => o.status === 'In Progress').length,
      awaitingCustomer: open.filter(o => o.final_artwork_image && !o.customer_confirmed).length,
      balancePending:  open.filter(o => o.balance_amount && !o.balance_paid).length,
      toShip:          allOrders.filter(o => o.status === 'Customer Confirmed' || o.status === 'Packing').length,
      toReview:        allOrders.filter(o => o.status === 'Delivered' && !o.review_requested).length
    };
    const upcoming = open
      .filter(o => o.delivery_date)
      .sort((a, b) => new Date(a.delivery_date) - new Date(b.delivery_date))
      .slice(0, 5);

    res.render('admin/dashboard', { counts, recentOrders, finance, statusCounts, maxStatusCount, days, maxDayCount, needsAttention, thisMonth, lastMonth, todo, upcoming });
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

    // Last 6 months, oldest to newest
    const monthKeys = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - i);
      monthKeys.push({ key: d.toISOString().slice(0, 7), label: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) });
    }

    const revenueByMonth = monthKeys.map(m => {
      let total = 0;
      allOrders.forEach(o => {
        const monthKey = String(o.created_at || '').slice(0, 7);
        if (monthKey !== m.key) return;
        if (o.advance_amount && o.advance_paid) total += parseFloat(o.advance_amount) || 0;
        if (o.balance_amount && o.balance_paid) total += parseFloat(o.balance_amount) || 0;
      });
      return { label: m.label, total };
    });
    const maxMonthRevenue = Math.max(1, ...revenueByMonth.map(m => m.total));

    const customersByMonth = monthKeys.map(m => ({
      label: m.label,
      count: allCustomers.filter(c => String(c.created_at || '').slice(0, 7) === m.key).length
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
      avgOrderValue,
      totalOrders: nonCancelled.length,
      totalCustomers: allCustomers.length
    });
  }));

  // Step-by-step help page for the admin panel
  app.get('/admin/help', requireAdmin, (req, res) => res.render('admin/help', {}));

  // One-click backup of the important business data (JSON). Password hashes are never included.
  app.get('/admin/backup', requireAdmin, ah(async (req, res) => {
    const cols = ['orders','customers','artworks','services','videos','testimonials','messages','newsletter','coupons','offers','faqs','blocks','posts','gallery_photos','instagram_gallery','blocked_dates','awards','timeline_milestones','studio_photos','category_cards','referrals'];
    const out = { exported_at: new Date().toISOString(), site: res.locals.settings.site_name || '', data: {} };
    for (const c of cols) {
      try {
        out.data[c] = db.normalize(await db.find(c, {}, { created_at: -1 })).map(d => { const x = { ...d }; delete x.password_hash; return x; });
      } catch (e) { out.data[c] = []; }
    }
    out.data.settings = res.locals.settings;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename=kishor-kanna-arts-backup-' + new Date().toISOString().slice(0, 10) + '.json');
    res.send(JSON.stringify(out, null, 2));
  }));

  // Small image uploader used by the Homepage Builder (custom sections). Answers
  // with JSON so the page can show the picture without reloading.
  app.post('/admin/upload-image', requireAdmin, (req, res, next) => {
    memoryUpload.single('image')(req, res, (err) => {
      if (err) return res.status(400).json({ error: 'Please choose an image file (JPG or PNG, up to 15 MB).' });
      next();
    });
  }, csrfCheck, ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No image was selected.' });
    if (!process.env.CLOUDINARY_CLOUD_NAME) return res.status(400).json({ error: 'Image uploads are not set up yet (Cloudinary). You can paste an image link instead.' });
    const url = await uploadImage(req.file, 'homepage');
    if (!url) return res.status(500).json({ error: 'Upload failed. Please try again.' });
    res.json({ url });
  }));

  // ---- Settings ----
  app.get('/admin/settings', requireAdmin, ah(async (req, res) => {
    res.render('admin/settings', {});
  }));

  app.post('/admin/settings/save', requireAdmin, memoryUpload.fields([{ name: 'logo', maxCount: 1 }, { name: 'hero_image', maxCount: 1 }, { name: 'about_image', maxCount: 1 }]), csrfCheck, ah(async (req, res) => {
    for (const [key, value] of Object.entries(req.body)) await db.setSetting(key, value);
    // Checkboxes are absent from req.body entirely when unchecked, so the generic
    // loop above can turn this ON but can never turn it back OFF. Handle it explicitly.
    await db.setSetting('courses_enabled', req.body.courses_enabled === 'on' ? 'on' : 'off');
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
      'seo_contact_title', 'seo_contact_description',
      'seo_order_title', 'seo_order_description'
    ];
    for (const key of seoKeys) await db.setSetting(key, req.body[key] || '');
    res.redirect('/admin/seo');
  }));

  // ---- Calendar ----
  app.get('/admin/calendar', requireAdmin, ah(async (req, res) => {
    res.render('admin/calendar', { blocked: await db.find('blocked_dates', {}, { date: 1 }) });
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
  app.post('/admin/referrals/picture', requireAdmin, (req, res, next) => {
    memoryUpload.single('refer_image')(req, res, (err) => {
      if (err) return res.redirect('/admin/referrals?picture=badfile'); // not an image, or larger than 15 MB
      next();
    });
  }, csrfCheck, ah(async (req, res) => {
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
    if (code && discount_percent > 0) {
      // Codes are unique — re-creating an existing code replaces its terms rather
      // than silently creating a confusing duplicate.
      const mdb = await db.getDB();
      await mdb.collection('coupons').deleteMany({ code });
      await db.insertOne('coupons', { code, discount_percent, max_uses, used_count: 0, expires_at, active: true });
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
