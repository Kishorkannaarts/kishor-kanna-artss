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

function csrfCheck(req, res, next) {
  let sent = (req.body && req.body._csrf) || req.headers['x-csrf-token'];
  if (Array.isArray(sent)) sent = sent[sent.length - 1]; // tolerate a form that accidentally carries the token twice
  const expected = req.session && req.session.csrfToken;
  const same = typeof sent === 'string' && typeof expected === 'string' && sent.length === expected.length &&
    require('crypto').timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
  if (!same) {
    return res.status(403).send('Your session expired or the form was submitted incorrectly. Please go back, refresh the page, and try again.');
  }
  next();
}

// ---------- Image uploads via Cloudinary ----------
// fileFilter keeps this to real images only — the order form's client-side
// compression already downsizes photos before they reach the server, so this
// limit is a safety net, not something customers should normally hit.
const memoryUpload = multer({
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

const { looksLikeImage } = require('./pure');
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

function priceForSize(service, size) {
  if (!service) return '';
  if (service.prices && service.prices[size]) return service.prices[size];
  const lk = legacyPriceKey(size);
  if (lk && service[lk]) return service[lk];
  return '';
}

// ---- Add-on pricing ----
// Frame, number-of-people multipliers, custom/express fees and worldwide delivery
// charges are no longer hard-coded: they are edited in Admin > Delivery & Extra
// Charges and calculated by public/js/pricing-core.js (see services/pricing.js).
const FACE_LABELS = { '1': '1 person', '2': '2 people / couple', '3': '3+ people / family' };

// Phone numbers can now be international: keep digits and one leading "+",
// drop spaces/dashes/brackets. Used for orders AND order tracking so both
// sides always compare the same cleaned string.
function cleanPhone(raw) {
  const t = String(raw == null ? '' : raw).trim();
  const digits = t.replace(/\D/g, '');
  return (t.startsWith('+') ? '+' : '') + digits;
}

// Returns the artwork if it can be bought directly as a ready-made original.
async function getBuyableOriginal(artworkId) {
  if (!artworkId || !/^[a-f0-9]{24}$/i.test(String(artworkId))) return null;
  const artwork = db.normalize(await db.findById('artworks', artworkId));
  if (!artwork || artwork.artwork_mode !== 'original' || artwork.sold) return null;
  return artwork;
}

// A commission artwork that carries its own price (e.g. Blood Art A2 = 3000). Used to pre-fill the
// order form and to price the matching art type + size. Originals are handled by getBuyableOriginal().
async function getPricedCommission(artworkId) {
  if (!artworkId || !/^[a-f0-9]{24}$/i.test(String(artworkId))) return null;
  const artwork = db.normalize(await db.findById('artworks', artworkId));
  if (!artwork || artwork.artwork_mode === 'original') return null;
  return artwork;
}

// Per-artwork price override: applies only to the artwork's own category + saved size.
// Any other size falls back to the category price list. Returns a number, or null.
function commissionOverridePrice(artwork, artType, size) {
  if (!artwork) return null;
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  if (!same(artwork.category, artType) || !same(artwork.size, size)) return null;
  const n = parseFloat(String(artwork.price || '').replace(/[^0-9.]/g, ''));
  return n > 0 ? n : null;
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
    merged.push(Object.assign({}, list[0], { prices, image: list[0].image || (withImage && withImage.image) || null, duplicate_ids: list.map(sv => sv.id) }));
  });

  // Artworks carry a category, size and price too. Use them to fill any size the price
  // list doesn't cover, so the shop cards, order form and server quote all agree.
  // A price typed in Services always wins over one derived from an artwork.
  try {
    const [artworks, sizeList] = await Promise.all([
      db.normalize(await db.find('artworks', {}, { created_at: -1 })),
      db.getSizes()
    ]);
    const norm = (v) => String(v || '').trim().toLowerCase();
    artworks.forEach(a => {
      if (a.artwork_mode === 'original' || a.sold || !a.category || !a.size) return;
      const n = parseFloat(String(a.price || '').replace(/[^0-9.]/g, ''));
      if (!(n > 0)) return;
      const sizeName = (sizeList || []).find(sz => norm(sz) === norm(a.size));
      if (!sizeName || norm(sizeName) === 'custom') return;
      let sv = merged.find(m => norm(m.title) === norm(a.category));
      if (!sv) {
        sv = { id: null, title: a.category, description: '', image: null, prices: {}, duplicate_ids: [], virtual: true };
        merged.push(sv);
      }
      if (!sv.prices[sizeName]) sv.prices[sizeName] = String(n); // newest artwork seen first wins
    });
  } catch (e) { console.error('Could not derive prices from artworks:', e.message); }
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

const COURSE_TRACKS = ['Self-Paced Foundations', 'Live Portrait Intensive', 'Hyderabad In-Person Studio', '1-on-1 Mentorship'];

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
async function checkCoupon(codeRaw) {
  const code = String(codeRaw || '').trim().toUpperCase();
  if (!code) return { valid: false, message: 'Enter a coupon code.' };
  const coupon = await db.findOne('coupons', { code });
  if (!coupon || !coupon.active) return { valid: false, message: 'That coupon code is not valid.' };
  if (coupon.expires_at && new Date(coupon.expires_at) < new Date(new Date().toDateString())) {
    return { valid: false, message: 'That coupon code has expired.' };
  }
  if (coupon.max_uses && (coupon.used_count || 0) >= coupon.max_uses) {
    return { valid: false, message: 'That coupon code has reached its usage limit.' };
  }
  return { valid: true, coupon };
}

module.exports = {
  isSpamBot,
  csrfCheck,
  getPricedCommission,
  commissionOverridePrice,
  memoryUpload,
  uploadImage,
  uploadImageDataUri,
  videoEmbedUrl,
  genOrderCode,
  legacyPriceKey,
  priceForSize,
  FACE_LABELS,
  cleanPhone,
  getBuyableOriginal,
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
  
