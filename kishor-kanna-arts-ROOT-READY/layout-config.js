// layout-config.js
// Everything the admin "Site Layout" page can change: header menu, the
// numbers bar, the promise strip and fonts. Each list is stored as JSON in a
// normal setting (nav_items_json, trust_stats_json, promise_items_json), so no
// new database tables are needed. If a setting is empty, the defaults below
// (which match the original design) are used.

// ---------- Icons (24x24 line icons, drawn inside <svg>) ----------
const ICONS = {
  none: '',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  truck: '<rect x="1" y="3" width="15" height="13"/><polygon points="16 8 20 8 23 11 23 16 16 16 16 8"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  'check-circle': '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  mail: '<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>',
  'map-pin': '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  award: '<circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  package: '<line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  'credit-card': '<rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/>',
  'thumbs-up': '<path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/>',
  globe: '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  tag: '<path d=\"M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z\"/><line x1=\"7\" y1=\"7\" x2=\"7.01\" y2=\"7\"/>',
  palette: '<path d=\"M12 3a9 9 0 1 0 0 18c1.1 0 2-.9 2-2 0-.6-.3-1-.5-1.4-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.3A3.7 3.7 0 0 0 21 8.6C21 5.5 17 3 12 3Z\"/><circle cx=\"7.5\" cy=\"11\" r=\"1\"/><circle cx=\"10\" cy=\"7\" r=\"1\"/><circle cx=\"15\" cy=\"7\" r=\"1\"/>',
  brush: '<path d=\"M18 3 8 13l3 3L21 6z\"/><path d=\"M8 13c-3 0-4 2-4 4 0 2-1 3-1 3 3 0 7-.5 7-4\"/>',
  home: '<path d=\"M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\"/><polyline points=\"9 22 9 12 15 12 15 22\"/>',
  sparkle: '<path d=\"M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z\"/><path d=\"M19 17l.7 1.8L21.5 19.5l-1.8.7L19 22l-.7-1.8-1.8-.7 1.8-.7z\"/>'
};

function iconSvg(name, size, strokeWidth) {
  const inner = ICONS[name];
  if (!inner) return '';
  const s = size || 22;
  return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" ' +
    'stroke-width="' + (strokeWidth || 2) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
}

// ---------- Fonts (whitelist — admin can only pick from these) ----------
const DISPLAY_FONTS = {
  'Fraunces':           { q: 'Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700', stack: "'Fraunces', Georgia, serif" },
  'Playfair Display':   { q: 'Playfair+Display:wght@400;600;700', stack: "'Playfair Display', Georgia, serif" },
  'Cormorant Garamond': { q: 'Cormorant+Garamond:wght@500;600;700', stack: "'Cormorant Garamond', Georgia, serif" },
  'DM Serif Display':   { q: 'DM+Serif+Display', stack: "'DM Serif Display', Georgia, serif" },
  'Lora':               { q: 'Lora:wght@500;600;700', stack: "'Lora', Georgia, serif" },
  'Merriweather':       { q: 'Merriweather:wght@400;700', stack: "'Merriweather', Georgia, serif" },
  'Poppins':            { q: 'Poppins:wght@500;600;700', stack: "'Poppins', sans-serif" },
  'Montserrat':         { q: 'Montserrat:wght@500;600;700', stack: "'Montserrat', sans-serif" }
};

const BODY_FONTS = {
  'Inter':       { q: 'Inter:wght@400;500;600;700', stack: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif" },
  'Poppins':     { q: 'Poppins:wght@400;500;600;700', stack: "'Poppins', sans-serif" },
  'DM Sans':     { q: 'DM+Sans:wght@400;500;600;700', stack: "'DM Sans', sans-serif" },
  'Nunito':      { q: 'Nunito:wght@400;500;600;700', stack: "'Nunito', sans-serif" },
  'Lato':        { q: 'Lato:wght@400;700', stack: "'Lato', sans-serif" },
  'Roboto':      { q: 'Roboto:wght@400;500;700', stack: "'Roboto', sans-serif" },
  'Open Sans':   { q: 'Open+Sans:wght@400;600;700', stack: "'Open Sans', sans-serif" },
  'Manrope':     { q: 'Manrope:wght@400;500;600;700', stack: "'Manrope', sans-serif" }
};

const FONT_SCALES = { small: 92, normal: 100, large: 108 };

function getFonts(settings) {
  const s = settings || {};
  const d = DISPLAY_FONTS[s.font_display] ? s.font_display : 'Fraunces';
  const b = BODY_FONTS[s.font_body] ? s.font_body : 'Inter';
  const families = [DISPLAY_FONTS[d].q];
  if (b !== d) families.push(BODY_FONTS[b].q);
  const scaleKey = FONT_SCALES[s.font_scale] ? s.font_scale : 'normal';
  return {
    display: d,
    body: b,
    scale: scaleKey,
    scalePct: FONT_SCALES[scaleKey],
    displayStack: DISPLAY_FONTS[d].stack,
    bodyStack: BODY_FONTS[b].stack,
    href: 'https://fonts.googleapis.com/css2?family=' + families.join('&family=') + '&display=swap'
  };
}

// ---------- Defaults (match the original design) ----------
const MORE_LINKS = [
  { label: 'Reviews', url: '/#reviewsTrack' },
  { label: 'Process Videos', url: '/#videosTrack' },
  { label: 'How It Works', url: '/#how-it-works' },
  { label: 'FAQ', url: '/about#faq' },
  { label: 'Contact', url: '/contact' },
  { label: 'Track Order', url: '/track-order' },
  { label: 'Customer Gallery', url: '/gallery' },
  { label: 'Memory Stories', url: '/blog' },
  { label: 'Gift Finder', url: '/portfolio' },
  { label: 'Policies', url: '/privacy-policy' }
];

function defaultNav() {
  return [
    { type: 'link', label: 'Home', url: '/', children: [] },
    { type: 'shop', label: 'Shop', url: '/portfolio', children: [] },
    { type: 'link', label: 'About', url: '/about', children: [] },
    { type: 'dropdown', label: 'More', url: '', children: MORE_LINKS.map(l => Object.assign({}, l)) }
  ];
}

function defaultStats(settings) {
  const s = settings || {};
  const pick = (k, d) => (s[k] && String(s[k]).trim()) || d;
  return [
    { icon: 'users', value: pick('stat_portraits', '1000') + '+', label: 'Portraits Created' },
    { icon: 'users', value: pick('stat_customers', '500') + '+', label: 'Happy Customers' },
    { icon: 'star', value: pick('stat_rating', '4.9') + '★', label: 'Customer Rating' },
    { icon: 'truck', value: 'Pan India', label: 'Delivery' }
  ];
}

function defaultPromises() {
  return [
    { icon: 'pen', title: '100% Handmade', text: 'Drawn or painted by hand from your photo' },
    { icon: 'check', title: 'Approve Before You Pay', text: 'See the finished artwork before the balance payment' },
    { icon: 'lock', title: 'Secure Payments', text: 'UPI, cards & net banking via Razorpay' },
    { icon: 'truck', title: 'Safe Delivery Across India', text: 'Carefully packed, with tracking details shared' }
  ];
}

// ---------- Sanitizers (admin input is trusted but never blindly) ----------
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 100);
}

// Only allow normal site links, anchors and http(s)/mailto/tel — blocks "javascript:" etc.
function cleanUrl(v) {
  const u = cleanText(v, 300);
  if (!u) return '';
  if (/^(\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i.test(u)) return u;
  return '';
}

function cleanIcon(v) {
  return Object.prototype.hasOwnProperty.call(ICONS, v) ? v : 'none';
}

function sanitizeNav(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.slice(0, 12).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const label = cleanText(it.label, 30);
    if (!label) return;
    const type = ['link', 'dropdown', 'shop'].includes(it.type) ? it.type : 'link';
    const item = { type, label, url: cleanUrl(it.url), children: [] };
    if (type === 'dropdown' && Array.isArray(it.children)) {
      it.children.slice(0, 20).forEach(c => {
        const cl = cleanText(c && c.label, 40);
        if (cl) item.children.push({ label: cl, url: cleanUrl(c.url) || '/' });
      });
    }
    if (type === 'link' && !item.url) item.url = '/';
    out.push(item);
  });
  return out;
}

function sanitizeStats(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.slice(0, 8).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const value = cleanText(it.value, 20);
    const label = cleanText(it.label, 40);
    if (!value && !label) return;
    out.push({ icon: cleanIcon(it.icon), value, label });
  });
  return out;
}

function sanitizePromises(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.slice(0, 8).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const title = cleanText(it.title, 60);
    const text = cleanText(it.text, 140);
    if (!title && !text) return;
    out.push({ icon: cleanIcon(it.icon), title, text });
  });
  return out;
}

// ---------- Readers used by the public site ----------
// A stored value (even an empty list "[]", which means "I removed everything")
// wins. Only a missing/blank/corrupt value falls back to the defaults.
function readList(settings, key, sanitize, fallback) {
  const raw = settings && settings[key];
  if (raw == null || String(raw).trim() === '') return fallback();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return sanitize(parsed);
  } catch (e) { /* fall through to defaults */ }
  return fallback();
}

function getNav(settings) { return readList(settings, 'nav_items_json', sanitizeNav, defaultNav); }
function getStats(settings) { return readList(settings, 'trust_stats_json', sanitizeStats, () => defaultStats(settings)); }
function getPromises(settings) { return readList(settings, 'promise_items_json', sanitizePromises, defaultPromises); }

// "30000+" -> { to: 30000, decimals: 0, suffix: '+' }  (so it can count up)
// "Pan India" -> null (shown as plain text)
function parseCountable(value) {
  const m = /^(\d+(?:\.\d+)?)(\D*)$/.exec(String(value || '').trim());
  if (!m) return null;
  const decimals = m[1].indexOf('.') >= 0 ? m[1].split('.')[1].length : 0;
  return { to: parseFloat(m[1]), decimals, suffix: m[2] };
}

module.exports = {
  ICONS, iconSvg, DISPLAY_FONTS, BODY_FONTS, FONT_SCALES, getFonts,
  defaultNav, defaultStats, defaultPromises,
  cleanText, cleanUrl, cleanIcon,
  sanitizeNav, sanitizeStats, sanitizePromises,
  getNav, getStats, getPromises, parseCountable
};
