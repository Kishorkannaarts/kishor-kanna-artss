// Shared helpers: uploads, pricing, templates, auth guards, CSV, coupons
const cloudinary = require('cloudinary').v2;
const crypto = require('crypto');
const db = require('../db');
const multer = require('multer');


// ---------- Spam protection (honeypot) ----------
// A hidden field named "website" that's invisible to real visitors (and
// meaningless to autofill) but that bots reliably fill in because they
// blindly complete every field on a form. No CAPTCHA, no external API keys,
// no friction for real customers.
function isSpamBot(req) {
  return !!(req.body && req.body.website);
}

// The CSRF check lives in services/csrf.js (token check, upload step, route protection). Re-exported here so every
// route keeps importing it from helpers.
const csrf = require('./csrf');
const csrfCheck = csrf.csrfCheck;

// ---------- Image uploads via Cloudinary ----------
// fileFilter keeps this to real images only — the order form's client-side
// compression already downsizes photos before they reach the server, so this
// limit is a safety net, not something customers should normally hit.
const rawUpload = multer({
  storage: multer.memoryStorage(),
  // fieldSize covers the base64 "compressed_image_data" hidden field (order
  // form's fallback for when the raw file upload goes stale) — multer's
  // 1MB default is too small for a base64-encoded photo.
  limits: { fileSize: 15 * 1024 * 1024, fieldSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype && file.mimetype.startsWith('image/')) return cb(null, true);
    cb(new Error('INVALID_FILE_TYPE'));
  }
});

// Every upload route reads its form through this object. Each step is the plain multer step PLUS the CSRF check that
// has to happen right after the form has been read (the token is inside the form, so it cannot be read earlier).
// Because every upload goes through here, no upload route can forget the check (see services/csrf.js).
const memoryUpload = {
  single: (...a) => csrf.uploadStep(rawUpload.single(...a)),
  array: (...a) => csrf.uploadStep(rawUpload.array(...a)),
  fields: (...a) => csrf.uploadStep(rawUpload.fields(...a)),
  none: (...a) => csrf.uploadStep(rawUpload.none(...a)),
  any: (...a) => csrf.uploadStep(rawUpload.any(...a))
};

const { looksLikeImage, phoneVariants, orderCodeOf } = require('./pure');
// [P1] Upload hardening: verify the real file signature, cap pixel size, strip embedded profile/EXIF data.
const UPLOAD_TRANSFORM = [{ width: 4000, height: 4000, crop: 'limit' }, { flags: 'strip_profile' }];

async function uploadImage(file, folder) {
  if (!file) return null;
  if (!looksLikeImage(file.buffer)) throw new Error('INVALID_FILE_TYPE');
  if (!process.env.CLOUDINARY_CLOUD_NAME) {
    console.log('[uploads] Cloudinary not configured - image not saved. See README.');
    return null;
  }
  const b64 = file.buffer.toString('base64');
  const dataURI = `data:${file.mimetype};base64,${b64}`;
  const result = await cloudinary.uploader.upload(dataURI, { folder: `kishor-kanna-arts/${folder}`, transformation: UPLOAD_TRANSFORM });
  return result.secure_url;
}

// Same as uploadImage, but for when the browser already sent a ready-made
// base64 data URI (the order form's fallback for when the raw <input
// type=file> handle goes stale — see ERR_UPLOAD_FILE_CHANGED on some
// Android Chrome versions with camera-captured photos).
async function uploadImageDataUri(dataUri, folder) {
  if (!dataUri || !dataUri.startsWith('data:image/')) return null;
  if (!process.env.CLOUDINARY_CLOUD_NAME) {
    console.log('[uploads] Cloudinary not configured - image not saved. See README.');
    return null;
  }
  const result = await cloudinary.uploader.upload(dataUri, { folder: `kishor-kanna-arts/${folder}`, transformation: UPLOAD_TRANSFORM });
  return result.secure_url;
}

// ---------- Helpers ----------
// Turns a pasted YouTube or Google Drive link into an embeddable iframe URL.
// Used for both the homepage "Video Showcase" section and video reviews —
// factored out so both stay consistent instead of duplicating the same regex.
function videoEmbedUrl(url) {
  if (!url) return null;
  let m = url.match(/youtu\.be\/([A-Za-z0-9_-]+)/) || url.match(/[?&]v=([A-Za-z0-9_-]+)/) || url.match(/youtube\.com\/shorts\/([A-Za-z0-9_-]+)/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?loop=1&playlist=${m[1]}&autoplay=1&mute=1&playsinline=1&rel=0&enablejsapi=1`;
  m = url.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/);
  if (m) return `https://drive.google.com/file/d/${m[1]}/preview`;
  return null;
}

function genOrderCode() {
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  return 'KKA-' + Date.now().toString().slice(-6) + '-' + rand;
}

// Map a size name to the old fixed column name, so services saved before
// the dynamic sizes/art-types feature still display correctly.
function legacyPriceKey(size) {
  const s = String(size || '').toLowerCase();
  if (s === 'a5') return 'price_a5';
  if (s === 'a4') return 'price_a4';
  if (s === 'a3') return 'price_a3';
  if (s === 'a2') return 'price_a2';
  if (s === 'custom') return 'price_custom';
  return null;
}

// The price in the price list for one art style and size, as plain digits ('2500'), or '' when there is none. It is read by the very function the order form
// and the server use (public/js/pricing-core.js), so a page using this can never show a different number from the order form.
function priceForSize(service, size) {
  const n = Math.round(require('../public/js/pricing-core').servicePrice(service, size));
  return n > 0 ? String(n) : '';
}

// ---- Add-on pricing ----
// Frame, number-of-people multipliers, custom/express fees and worldwide delivery
// charges are no longer hard-coded: they are edited in Admin > Delivery & Extra
// Charges and calculated by public/js/pricing-core.js (see services/pricing.js).
const FACE_LABELS = { '1': '1 person', '2': '2 people / couple', '3': '3+ people / family', '4': '4 people' };
// The same choices for a style that has an exact price list for 2, 3 and 4 people (the old "3+ people / family" becomes exactly 3).
const FACE_LABELS_EXACT = { '1': '1 person', '2': '2 people / couple', '3': '3 people', '4': '4 people' };

// Phone numbers can now be international: keep digits and one leading "+",
// drop spaces/dashes/brackets. Used for orders AND order tracking so both
// sides always compare the same cleaned string.
function cleanPhone(raw) {
  const t = String(raw == null ? '' : raw).trim();
  const digits = t.replace(/\D/g, '');
  return (t.startsWith('+') ? '+' : '') + digits;
}

// How a guest finds their order (tracking and the payment page): the order code AND the phone number together.
// The code is read as plain text only, and the phone number matches however it is written (see phoneVariants).
// Returns the order, or null: a wrong code, a wrong phone and an odd form field all look exactly the same.
async function findOrderByCodeAndPhone(code, phone) {
  const orderCode = orderCodeOf(code);
  const variants = phoneVariants(phone);
  if (!orderCode || !variants.length) return null;
  return db.normalize(await db.findOne('orders', { order_code: orderCode, phone: { $in: variants } }));
}

// Where a ready-made original stands: { state: 'available' | 'reserved' | 'sold' | 'missing', artwork, until }.
// 'reserved' means the admin confirmed another customer's order for it and it is being paid for (see services/originals.js).
// This is about ORDERS THAT ALREADY EXIST (payment, tracking, invoices). The public website no longer sells originals: see getBuyableOriginal.
async function originalAvailability(artworkId) {
  if (!artworkId || !/^[a-f0-9]{24}$/i.test(String(artworkId))) return { state: 'missing', artwork: null, until: null };
  const artwork = db.normalize(await db.findById('artworks', artworkId));
  if (!artwork || artwork.artwork_mode !== 'original') return { state: 'missing', artwork: null, until: null };
  const state = require('./originals').statusOf(artwork);
  return { state, artwork, until: state === 'reserved' ? (artwork.reserved_until || null) : null };
}

// The website no longer sells ready-made originals (no "Buy Original" button, no Ready-to-Buy promotion): every piece in the
// shop and the portfolio is shown as finished work that the customer can have made for them ("Create Artwork Like This").
// So nothing can be bought directly any more and this always answers "nothing". Orders for originals that were placed
// earlier keep working: they run on the order itself (services/originals.js, services/orderflow.js), not on this function.
async function getBuyableOriginal() {
  return null;
}

// The sentence to show a customer who opens an old link or an old form that tries to buy an original.
async function originalUnavailableText() {
  return 'Sorry, we no longer sell ready-made originals on the website. You can order a portrait made just for you, in the same style, with the form below.';
}

// The artwork a customer wants "one like this" of (Create Artwork Like This). Used to pre-fill the order form (art type and size)
// and to remember which piece the order is based on. Every piece counts, also the old ready-made originals, which are shown as
// ordinary finished work now (they can no longer be bought themselves, see getBuyableOriginal).
async function getPricedCommission(artworkId) {
  if (!artworkId || !/^[a-f0-9]{24}$/i.test(String(artworkId))) return null;
  const artwork = db.normalize(await db.findById('artworks', artworkId));
  if (!artwork) return null;
  // Its price is the price list's price for its style and size (withGridPrices): an old ready-made original may still carry a one-off price typed years ago,
  // and that must never reach the order form.
  return withGridPrices(artwork, await getAllServices());
}

// One price list only: commission prices come from the Pricing grid (art type x size). An artwork never
// carries its own commission price, so this always returns null and the grid price is used everywhere.
function commissionOverridePrice() { return null; }

// Shows the Pricing-grid price on every piece so every page (shop cards, artwork page, home, schema) agrees. An unpriced size shows no price.
//
// Ready-made originals are no longer sold on the website, so for the PUBLIC pages (the default) an old original is turned into a piece
// of finished work like any other: it loses its "original" mark, its "sold" mark and its reservation, and it gets the grid price of its
// art style and size, so no page can show "Buy Original", "Sold", "Reserved" or a one-off price. Because this is the default, a new
// page that lists artworks is safe without having to remember anything. The admin pages, which must show the truth, pass
// { keepOriginals: true }.
function withGridPrices(artworks, services, opts) {
  const pricing = require('./pricing');
  const keep = !!(opts && opts.keepOriginals);
  const one = (a) => {
    if (!a) return a;
    if (a.artwork_mode === 'original' && keep) return a;
    let n = 0;
    try { n = Math.round(pricing.core.servicePrice(pricing.core.findService(services || [], a.category), a.size)) || 0; } catch (e) { n = 0; }   // rounded the way the Prices page and the order form round a price
    const out = Object.assign({}, a, { price: n > 0 ? String(n) : '' });
    if (a.artwork_mode === 'original') {
      out.artwork_mode = 'commission';
      out.sold = false;
      delete out.reserved_by_order; delete out.reserved_until; delete out.reserved_at; delete out.sold_to_order;
    }
    return out;
  };
  return Array.isArray(artworks) ? artworks.map(one) : one(artworks);
}

// Shared fetch for the full services/art-types list, used across the
// homepage, portfolio, order form, chatbot, and admin services page —
// previously duplicated inline as db.find('services', ...) 7 times.
async function getAllServices() {
  const raw = db.normalize(await db.find('services', {}, { created_at: -1 }));
  // The same art type can end up saved twice ("Blood Art" and "Blood art"). Merge them
  // into one entry so the shop, order form and server always agree on one price per
  // size. Newest entry wins a conflict; an image from any copy is kept.
  const LEGACY = { price_a5: 'A5', price_a4: 'A4', price_a3: 'A3', price_a2: 'A2', price_custom: 'Custom' };
  const groups = new Map();
  raw.forEach(sv => {
    const k = String(sv.title || '').trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(sv);
  });
  const merged = [];
  groups.forEach(list => {
    const prices = {};
    list.slice().reverse().forEach(sv => { // oldest first, newest overwrites
      Object.keys(LEGACY).forEach(lk => { if (sv[lk]) prices[LEGACY[lk]] = sv[lk]; });
      Object.keys(sv.prices || {}).forEach(sz => { if (sv.prices[sz]) prices[sz] = sv.prices[sz]; });
    });
    const withImage = list.find(sv => sv.image);
    // The price for 2, 3 and 4 people, the note for customers and the "from" price are kept the same way: the newest entry that has one.
    const newest = (field, empty) => {
      const hit = list.find(sv => sv[field] !== undefined && sv[field] !== null && sv[field] !== '' && !(typeof sv[field] === 'object' && !Object.keys(sv[field]).length));
      return hit ? hit[field] : empty;
    };
    merged.push(Object.assign({}, list[0], {
      prices, image: list[0].image || (withImage && withImage.image) || null, duplicate_ids: list.map(sv => sv.id),
      people_prices: newest('people_prices', {}), style_note: newest('style_note', ''), from_price: newest('from_price', '')
    }));
  });

  return merged;
}

// Multipart form bodies (parsed by multer) don't auto-nest bracket-style
// field names the way express.urlencoded (qs) does, so pull `prices[X]`
// fields out of req.body manually.
function extractPrices(body) {
  if (body.prices && typeof body.prices === 'object') return body.prices; // already nested (non-multipart submit)
  const prices = {};
  for (const key of Object.keys(body)) {
    const m = key.match(/^prices\[(.+)\]$/);
    if (m) prices[m[1]] = body[key];
  }
  return prices;
}

function slugify(str) {
  const base = String(str || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'post';
}

// Escapes text before it's dropped into an HTML email body. Every {{field}}
// substituted by renderTemplate ultimately comes from customer-submitted
// input (order name/notes, contact form message, review text, etc.) — without
// this, a customer could put HTML/script markup in their name or notes and
// have it render as live markup inside the confirmation email sent to them,
// or inside the notification email sent to NOTIFY_EMAIL.
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderTemplate(str, data) {
  return (str || '').replace(/{{\s*(\w+)\s*}}/g, (m, key) =>
    (data[key] !== undefined && data[key] !== null) ? escapeHtml(data[key]) : '');
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.redirect('/admin/login');
}

function requireCustomer(req, res, next) {
  if (req.session && req.session.customerId) return next();
  return res.redirect('/account/login?next=' + encodeURIComponent(req.originalUrl));
}

function ah(fn) {
  return (req, res, next) => fn(req, res, next).catch(next);
}

const COURSE_TRACKS = ['Self-Paced Foundations', 'Live Portrait Intensive', 'Hyderabad In-Person Studio', '1-on-1 Mentorship', 'Group Workshop', 'Masterclass', 'Complete Art Programme'];

// ---------- Customer Gallery ----------
// Distinct from Reviews above: this is a pure photo wall of buyers' framed
// portraits in their homes — no rating or review text required, just proof
// the finished piece looks great in real life. Same moderation pattern
// (submit unapproved, admin approves before it goes public).
const GALLERY_PAGE_SIZE = 24;

// Every order status the panel knows about, in the order work normally flows.
const ORDER_STATUSES = ['Received','Confirmed','In Progress','Completed','Artwork Sent - Awaiting Confirmation','Customer Confirmed','Packing','Shipped','Delivered','Cancelled'];

// Small CSV helper (quotes every cell, protects against spreadsheet formula injection).
function csvCell(v) {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(t)) t = "'" + t;
  return '"' + t.replace(/"/g, '""') + '"';
}
function toCsv(headers, rows) {
  return '\ufeff' + [headers.map(csvCell).join(',')].concat(rows.map(r => r.map(csvCell).join(','))).join('\r\n');
}

// Compares two strings without leaking (through timing) how many leading
// characters matched.
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ---- Site Layout: header menu, numbers bar, promise strip, fonts ----
function parseJsonField(v) {
  try { return JSON.parse(v); } catch (e) { return []; }
}

// Shared validity check used by both the live AJAX check and the final
// server-side re-check on order submission — so a customer can never bypass
// the rules by tampering with the client-side request.
//
// `scope` says where the code is being used: 'orders' (art orders, the default)
// or 'courses' (Studio Academy). A coupon is saved with scope 'orders', 'courses'
// or 'both'. Coupons saved before this existed have no scope and keep working on
// art orders only, so an old FESTIVE20 code never starts discounting courses by surprise.
// `reason` is a short machine word the pages use to pick their own wording.
async function checkCoupon(codeRaw, scope = 'orders') {
  const code = String(codeRaw || '').trim().toUpperCase();
  if (!code) return { valid: false, reason: 'empty', message: 'Enter a coupon code.' };
  const coupon = await db.findOne('coupons', { code });
  if (!coupon || !coupon.active) return { valid: false, reason: 'invalid', message: 'That coupon code is not valid.' };
  const where = (coupon.scope === 'courses' || coupon.scope === 'both') ? coupon.scope : 'orders';
  if (where !== 'both' && where !== scope) {
    return { valid: false, reason: 'scope', message: scope === 'courses' ? 'That coupon code is for art orders, not for courses.' : 'That coupon code is for courses, not for art orders.' };
  }
  if (coupon.expires_at && new Date(coupon.expires_at) < new Date(new Date().toDateString())) {
    return { valid: false, reason: 'expired', message: 'That coupon code has expired.' };
  }
  if (coupon.max_uses && (coupon.used_count || 0) >= coupon.max_uses) {
    return { valid: false, reason: 'limit', message: 'That coupon code has reached its usage limit.' };
  }
  return { valid: true, coupon };
}

module.exports = {
  isSpamBot,
  csrfCheck,
  usesUpload: csrf.usesUpload,
  findOrderByCodeAndPhone,
  getPricedCommission,
  commissionOverridePrice, withGridPrices,
  memoryUpload,
  uploadImage,
  uploadImageDataUri,
  videoEmbedUrl,
  genOrderCode,
  legacyPriceKey,
  priceForSize,
  FACE_LABELS, FACE_LABELS_EXACT,
  cleanPhone,
  getBuyableOriginal,
  originalAvailability,
  originalUnavailableText,
  getAllServices,
  extractPrices,
  slugify,
  escapeHtml,
  renderTemplate,
  requireAdmin,
  requireCustomer,
  ah,
  COURSE_TRACKS,
  GALLERY_PAGE_SIZE,
  ORDER_STATUSES,
  csvCell,
  toCsv,
  safeEqual,
  parseJsonField,
  checkCoupon
};
  
