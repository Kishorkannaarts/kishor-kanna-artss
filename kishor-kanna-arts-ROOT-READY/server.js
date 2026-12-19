require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const path = require('path');
const cloudinary = require('cloudinary').v2;
const compression = require('compression');
const helmet = require('helmet');
const db = require('./db');
const siteLayout = require('./layout-config');
const homeConfig = require('./home-config');
const realNumbers = require('./services/real-numbers');   // orders, customers and star rating counted from real orders and reviews
const imageUrls = require('./services/image-urls');             // cld() and photoUrl(): how a page shows a picture, a customer's private photo included
const analyticsGuard = require('./services/analytics-guard');   // which pages are never sent to Google Analytics or the Meta Pixel
const { priceForSize, FACE_LABELS } = require('./services/helpers');
const csrf = require('./services/csrf');
const traffic = require('./services/traffic');
const pricing = require('./services/pricing');
const { runAbandonedRecoveryJob, runGiftReminderJob } = require('./services/cron');
const { processOutbox } = require('./services/outbox');
const { generalLimiter } = require('./services/limiters');

const app = express();
// Variables the page templates assign to without declaring them (kept per page; see the global middleware below).
const PAGE_VARS = ['pageTitle', 'pageDescription', 'pageImage', 'crumbs', 'activeTab', 'active'];
// Icons/fonts/menu helpers used by the header, trust bar and promise strip views.
app.locals.siteLayout = siteLayout;
app.locals.homeConfig = homeConfig;
// One way to write money in every page: ₹1,500 (see services/money.js).
app.locals.inr = require('./services/money').inr;
app.locals.sizeScene = require('./services/size-scene').scene; // "How big is it?" picture (views/partials/size-visual.ejs)
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// Safe way to print data as JSON inside a <script> tag in a view. Plain
// JSON.stringify does NOT escape "</script>", so user-controlled text (like a
// ?price= value in a link) could break out of the script and run code.
// Use <%- safeJson(value) %> in views instead of <%- JSON.stringify(value) %>.
app.locals.safeJson = function (value) {
  const json = JSON.stringify(value === undefined ? null : value);
  return json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
};

// Simple health check for Render and uptime pingers. Registered before the
// session/settings middleware so it stays fast and never touches MongoDB.
app.get('/healthz', (req, res) => res.type('text/plain').send('ok'));

// [P1] Readiness: confirms the database actually answers (use this for deeper monitoring).
app.get('/readyz', async (req, res) => {
  try { const mdb = await require('./db').getDB(); await mdb.command({ ping: 1 }); res.json({ ok: true }); }
  catch (e) { res.status(503).json({ ok: false }); }
});

// [P1] Correlation ID + one structured log line per request (path only - never query strings,
// customer photo URLs or secrets). Lets a failed payment/upload be traced by request ID.
app.use((req, res, next) => {
  req.id = req.get('x-request-id') || crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path.startsWith('/public/') || req.path === '/healthz') return;
    console.log(JSON.stringify({ t: new Date().toISOString(), id: req.id, m: req.method, p: req.path, s: res.statusCode, ms: Number((process.hrtime.bigint() - t0) / 1000000n) }));
  });
  next();
});

// Gzip/Brotli-style compression for every response — meaningful win for
// Lighthouse/Core Web Vitals with near-zero code cost.
app.use(compression());

// Security headers. CSP is relaxed for the specific third parties this site
// actually uses (Google Fonts, Cloudinary images, embedded YouTube videos) —
// a default-deny CSP would silently break the hero fonts and video embeds.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // YouTube's player script (iframe_api) must be allowed, otherwise the page never hears "video ended" and the next video cannot start by itself.
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://www.googletagmanager.com', 'https://connect.facebook.net', 'https://www.youtube.com', 'https://s.ytimg.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https:'],
      // Google Maps (contact page embed) and Google Drive (video embeds) need
      // their own domains here too — without these the browser silently
      // blocks the iframe and it just shows blank.
      frameSrc: ["'self'", 'https://www.youtube.com', 'https://player.vimeo.com', 'https://www.google.com', 'https://maps.google.com', 'https://drive.google.com'],
      connectSrc: ["'self'", 'https://www.google-analytics.com', 'https://www.facebook.com']
    }
  },
  crossOriginEmbedderPolicy: false,
  // Helmet defaults to "no-referrer", which makes YouTube refuse to play embeds
  // ("Video player configuration error – Error 153"). YouTube needs the referrer.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
}));
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const cloudinaryTransform = require('./cloudinary-transform');
// ---------- Basic setup ----------
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
// The `verify` hook stashes the exact raw bytes of every JSON request body
// on req.rawBody. Razorpay's webhook signature is computed over those exact
// raw bytes, not the re-serialized object — capturing it here (once,
// globally) is simpler than giving the webhook route its own body parser.
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use('/public', express.static(path.join(__dirname, 'public'), {
  // CSS/JS here are versionless (no content-hash in the filename), so a long
  // cache without validation would strand visitors on stale assets after a
  // deploy. maxAge gives fast repeat-visit loads, etag lets the browser
  // revalidate cheaply (304) when a file actually changes.
  maxAge: '7d',
  etag: true
}));

// Sessions now live in MongoDB (see app.use(session(...)) below) instead of
// local disk, so they survive restarts/redeploys on hosts with ephemeral
// filesystems (e.g. Render free/starter tier) instead of randomly
// invalidating mid-login with a CSRF/session-expired error.

// If this is a production deploy and no SESSION_SECRET env var has been set,
// sessions would be signed with the public fallback string below — anyone
// who can read this source (e.g. a public GitHub repo) could forge a valid
// admin/customer session cookie. This doesn't stop the server (some hosts
// don't let you set env vars before first boot), but it makes the risk loud
// and impossible to miss in the logs instead of failing silently.
if (process.env.NODE_ENV === 'production' &&
    (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  // [P0] Fail closed: never run production with a missing/short/public secret.
  console.error('\n*** FATAL: SESSION_SECRET must be set to a random value of 32+ characters in production. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))" ***\n');
  process.exit(1);
}

if (!process.env.MONGODB_URI) {
  console.error('\n*** MONGODB_URI is not set. Add your MongoDB Atlas connection string to your .env file (local) or Environment settings (Render), then restart. ***\n');
  process.exit(1);
}

const sessionStore = MongoStore.create({
  mongoUrl: process.env.MONGODB_URI,
  dbName: 'kishorkannaarts',
  collectionName: 'sessions',
  ttl: 60 * 60 * 8 // 8 hours, matches cookie maxAge below
});
sessionStore.on('error', (err) => {
  console.error('SESSION STORE ERROR:', err);
});

app.use(session({
  store: sessionStore,
  secret: process.env.SESSION_SECRET || 'insecure_dev_secret_change_me', // dev only: production exits above if unset
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 8,
    httpOnly: true,
    sameSite: 'lax',
    // Only require HTTPS for the cookie in production — keeps local dev
    // (plain http://localhost) working without needing a cert.
    secure: process.env.NODE_ENV === 'production'
  }
}));

// Make site settings available to every view
app.use(async (req, res, next) => {
  try {
    // Page templates set these without declaring them (for example <% pageTitle = 'Track Order' %>). JavaScript then
    // keeps such a value for the WHOLE server, so one page's description, picture, breadcrumbs or menu highlight could
    // show up on the next page somebody opened (for example a link preview showing another artwork's photo). Declaring
    // them here keeps each value inside its own page. tests/audit-fixes.test.js checks this list against every template.
    PAGE_VARS.forEach((k) => { res.locals[k] = undefined; });
    res.locals.settings = siteLayout.applyTheme(await db.getAllSettings());   // old default colours -> the Black & Gold brand colours
    // The real customer count and star rating (kept for a minute; never throws), so every page shows the same true numbers.
    res.locals.realNumbers = await realNumbers.get();
    // Admin-editable header menu + fonts (Admin > Site Layout).
    res.locals.navItems = siteLayout.getNav(res.locals.settings);
    res.locals.fontCfg = siteLayout.getFonts(res.locals.settings);
    res.locals.isAdmin = !!(req.session && req.session.isAdmin);
    res.locals.isCustomer = !!(req.session && req.session.customerId);
    res.locals.customerName = (req.session && req.session.customerName) || '';
    res.locals.unreadNotifCount = res.locals.isCustomer
      ? await db.count('notifications', { customer_id: req.session.customerId, read: false })
      : 0;
    // Wallet balance from referral rewards — available on every page so the
    // order form can offer "use my wallet balance" without a separate lookup.
    res.locals.walletBalance = 0;
    if (res.locals.isCustomer) {
      const _c = await db.findById('customers', req.session.customerId);
      res.locals.walletBalance = (_c && _c.wallet_balance) || 0;
    }
    res.locals.popupOffer = await db.findOne('offers', { active: true }, { created_at: -1 });
    res.locals.artTypes = await db.getArtTypes();
    res.locals.sizes = await db.getSizes();
    // Frame / people / express / worldwide-delivery charges set in the admin panel.
    // Every page that shows a price (artwork page, order form) reads this one object.
    res.locals.pricingCfg = await pricing.getConfig();
    res.locals.pricingPublic = pricing.publicConfig(res.locals.pricingCfg);
    res.locals.priceForSize = priceForSize;
    res.locals.newCheckoutToken = () => crypto.randomUUID(); // [P0] idempotency token for checkout form
    res.locals.siteUrl = (process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.locals.currentPath = req.originalUrl.split('?')[0];
    // Pages with a private link, a code or an account behind them never load Google Analytics or the Meta Pixel, and the ones whose address is a
    // secret tell no other page where they came from (services/analytics-guard.js).
    res.locals.analyticsOk = !analyticsGuard.analyticsOff(req.path, req.query);
    if (analyticsGuard.secretAddress(req.path, req.query)) res.set('Referrer-Policy', 'no-referrer');
    res.locals.statusBadgeClass = function (status) {
      if (status === 'Delivered' || status === 'Customer Confirmed') return 'badge-ok';
      if (status === 'Cancelled') return 'badge-danger';
      if (status === 'In Progress' || status === 'Artwork Sent - Awaiting Confirmation') return 'badge-progress';
      return 'badge-new'; // Received, Confirmed, Completed
    };
    // Injects Cloudinary's automatic format (WebP/AVIF where supported) and
    // automatic quality into a delivery URL, plus an optional resize, without
    // re-uploading or touching the original asset. Cuts payload size a lot
    // for the same visual quality. Usage in views: <%= cld(a.image, 'w_800') %>
    // Safe no-op on anything that isn't a Cloudinary URL (e.g. placehold.co
    // fallbacks), so it can wrap every <img src> unconditionally.
    res.locals.cld = imageUrls.cld;
    // For a link that opens a photo itself (the admin pages, "open the full-size photo"): the picture as it was uploaded, or in the size asked for.
    // A photo that is not private comes back unchanged. (services/image-urls.js)
    res.locals.photoUrl = imageUrls.photoUrl;
    next();
  } catch (err) { next(err); }
});
app.use(generalLimiter);

// ---------- CSRF protection ----------
// All of it lives in services/csrf.js (read the top of that file). In short:
//   - every session gets a token, and every form sends it back as the hidden "_csrf" field;
//   - every state-changing request is checked before any route runs, and a request that says it came from another
//     website (Sec-Fetch-Site: cross-site) is refused;
//   - a file-upload form can only be read by its upload step, which checks the token right after reading it
//     (memoryUpload in services/helpers.js does this for every upload route);
//   - a route with no upload step refuses multipart altogether (csrf.protectRoutes below), so a forged "multipart" form
//     can no longer slip past the check on routes that need no form fields.
app.use(csrf.ensureToken);
app.use(csrf.guard);
// The admin pages show customers' photos and details: the browser keeps no copy of them.
app.use('/admin', (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
app.use(traffic.middleware);   // remembers where a visitor came from (Instagram, Google, a friend's link...) so an order can show it
csrf.protectRoutes(app);   // must stay BEFORE the routes below: it wraps app.post / put / patch / delete
app.locals.FACE_LABELS = FACE_LABELS;
app.locals.COUNTRIES = pricing.COUNTRIES;
// ---------- Routes (see routes/ and services/) ----------
require('./routes/public')(app);
require('./routes/orders')(app);
require('./routes/vouchers')(app);
require('./routes/academy')(app);
require('./routes/academy-extras')(app);
require('./routes/webhooks')(app);
require('./routes/account')(app);
require('./routes/privacy')(app);
require('./routes/account-link')(app);
require('./routes/quotes')(app);
require('./routes/admin/core')(app);
require('./routes/admin/orders')(app);
require('./routes/admin/vouchers')(app);
require('./routes/admin/finance')(app);
require('./routes/admin/payment-settings')(app);
require('./routes/admin/payflow')(app);
require('./routes/admin/payment-verification')(app);
require('./routes/admin/notifications')(app);
require('./routes/payflow')(app);
require('./routes/whatsapp-webhook')(app);
require('./routes/admin/production')(app);
require('./routes/admin/fulfilment')(app);
require('./routes/admin/leads')(app);
require('./routes/admin/catalog')(app);
require('./routes/admin/content')(app);


// =========================================================
// 404 — must be the LAST route registered, after everything else
// =========================================================
app.use((req, res) => {
  res.status(404).render('404');
});

// =========================================================
// GLOBAL ERROR HANDLER — catches everything ah() forwards via
// .catch(next), plus any other error passed to next(err).
// Must be registered LAST (after the 404 handler) since Express
// identifies error-handling middleware by its 4-argument signature,
// not by position relative to the 404 route.
// =========================================================
app.use((err, req, res, next) => {
  console.error('[unhandled error]', req.id, req.method, req.path, err && err.message, err && err.stack);
  if (res.headersSent) return next(err);
  res.status(err.status || 500);
  if (req.accepts('html')) {
    // Dedicated "something went wrong" page (views/500.ejs) so visitors never
    // see a raw stack trace. Falls back to the 404 view if rendering fails.
    return res.render('500', {}, (renderErr, html) => {
      if (renderErr) return res.render('404');
      res.send(html);
    });
  }
  res.json({ error: 'Something went wrong. Please try again.' });
});

// =========================================================
// START SERVER
// =========================================================
// Try the database a few times before giving up, so a short MongoDB/DNS
// hiccup during a deploy doesn't immediately take the site down.
async function initDbWithRetry(maxAttempts = 5, delayMs = 5000) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await db.initSchema();
      return;
    } catch (err) {
      console.error(`[db] Failed to initialize database (attempt ${attempt}/${maxAttempts}):`, err.message);
      if (attempt === maxAttempts) throw err;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

initDbWithRetry()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Kishor Kanna Arts running at http://localhost:${PORT}`);

      // Background jobs. These functions existed but were never started, so
      // abandoned-order and gift reminder emails were never sent automatically.
      // They only run while the server is awake (Render's free plan sleeps
      // after ~15 min without visitors - see README).
      const safeJob = (name, fn) => () => fn().catch(err => console.error(`[${name}] job error:`, err.message));
      const abandonedTimer = setInterval(safeJob('abandoned-recovery', runAbandonedRecoveryJob), 30 * 60 * 1000);
      const outboxTimer = setInterval(safeJob('outbox', () => processOutbox(20)), 60 * 1000);
      if (outboxTimer.unref) outboxTimer.unref();
      const notifTimer = setInterval(safeJob('notifications', () => require('./services/notifier').processDue(20)), 60 * 1000);
      if (notifTimer.unref) notifTimer.unref();
      // Reserved original artworks whose payment time ran out: cancel the unpaid order, put the piece back on sale, tell the customer.
      // (Correctness does not depend on this timer: a lapsed reservation is already treated as free by the database updates.)
      const holdTimer = setInterval(safeJob('original-holds', () => require('./services/reservations').expireLapsedHolds()), 10 * 60 * 1000);
      if (holdTimer.unref) holdTimer.unref();
      setTimeout(safeJob('original-holds', () => require('./services/reservations').expireLapsedHolds()), 45 * 1000).unref();
      const giftTimer = setInterval(safeJob('gift-reminder', runGiftReminderJob), 6 * 60 * 60 * 1000);
      abandonedTimer.unref();
      giftTimer.unref();
      // Automatic payment reminder (a day after the customer was asked to pay) and review request (a week after delivery). Email only, once
      // per order, and never for orders from before this was switched on (see services/reminders.js). Two switches in Admin > Settings.
      const reminderTimer = setInterval(safeJob('reminders', () => require('./services/reminders').run()), 30 * 60 * 1000);
      reminderTimer.unref();
      setTimeout(safeJob('reminders', () => require('./services/reminders').run()), 120 * 1000).unref();
      // The morning summary e-mail to the owner: at most one a day, after 8 in the morning India time (see services/morning-summary.js).
      const summaryTimer = setInterval(safeJob('morning-summary', () => require('./services/morning-summary').run()), 30 * 60 * 1000);
      summaryTimer.unref();
      setTimeout(safeJob('morning-summary', () => require('./services/morning-summary').run()), 150 * 1000).unref();
      // First run shortly after boot instead of waiting a full interval.
      setTimeout(safeJob('abandoned-recovery', runAbandonedRecoveryJob), 60 * 1000).unref();
      setTimeout(safeJob('gift-reminder', runGiftReminderJob), 90 * 1000).unref();
    });
  })
  .catch((err) => {
    console.error('[db] Failed to initialize database:', err);
    process.exit(1);
  });
