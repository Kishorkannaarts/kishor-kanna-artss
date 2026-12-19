// layout-config.js — site layout helpers: icons, fonts, header menu, trust stats, promise strip.
// Rebuilt as a working replacement; defaults can be edited in Admin > Site Layout.

const proofNumbers = require('./services/proof-numbers');   // the real customer count and star rating (no database in it)
const academySwitch = require('./services/academy-switch');   // which Academy pages are closed while the switch is OFF (no database in it)

const ICONS = {
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.8-.5-1.2-.3-.3-.5-.7-.5-1.1 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4c0-4.4-4-7.4-9-7.4z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="15.5" cy="7" r="1"/>',
  camera: '<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="4"/>',
  package: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  truck: '<path d="M2 6h12v10H2zM14 9h4l4 4v3h-8z"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>',
  message: '<path d="M21 12a8 8 0 0 1-11.7 7L3 21l2-5.5A8 8 0 1 1 21 12z"/>',
  brush: '<path d="M18 3l3 3-9 9-3-3z"/><path d="M9 12c-3 0-5 2-5 5 0 2-1 3-1 3s5 1 7-1c1-1 1.5-2 1.5-3"/>',
  star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.2 6.4 20.2l1.1-6.2L3 9.600l6.2-.9z"/>',
  heart: '<path d="M12 21s-8-5.3-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.7-8 11-8 11z"/>',
  gift: '<rect x="3" y="8" width="18" height="4"/><path d="M5 12v9h14v-9M12 8v13M12 8S9 8 8 6s1-3 2.5-2S12 8 12 8zm0 0s3 0 4-2-1-3-2.5-2S12 8 12 8z"/>',
  shield: '<path d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2.5.6 4 2.5 4 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
  award: '<circle cx="12" cy="9" r="6"/><path d="M8.5 14L7 22l5-3 5 3-1.5-8"/>',
  mapPin: '<path d="M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z"/>'
};
function iconSvg(name, size, strokeWidth) {
  const inner = ICONS[name];
  if (!inner) return '';
  const s = Number(size) > 0 ? Number(size) : 20;
  const w = Number(strokeWidth) > 0 ? Number(strokeWidth) : 2;
  return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
}

// ---------- Fonts ----------
const DISPLAY_FONTS = {
  'Fraunces':          { q: 'Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700', stack: "'Fraunces', Georgia, serif" },
  'Playfair Display':  { q: 'Playfair+Display:wght@400;600;700', stack: "'Playfair Display', Georgia, serif" },
  'Cormorant Garamond':{ q: 'Cormorant+Garamond:wght@500;600;700', stack: "'Cormorant Garamond', Georgia, serif" },
  'Lora':              { q: 'Lora:wght@400;600;700', stack: "'Lora', Georgia, serif" },
  'DM Serif Display':  { q: 'DM+Serif+Display', stack: "'DM Serif Display', Georgia, serif" },
  'Poppins':           { q: 'Poppins:wght@500;600;700', stack: "'Poppins', sans-serif" }
};
const BODY_FONTS = {
  'Inter':       { q: 'Inter:wght@400;500;600;700', stack: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif" },
  'Poppins':     { q: 'Poppins:wght@400;500;600', stack: "'Poppins', -apple-system, sans-serif" },
  'DM Sans':     { q: 'DM+Sans:wght@400;500;700', stack: "'DM Sans', -apple-system, sans-serif" },
  'Lato':        { q: 'Lato:wght@400;700', stack: "'Lato', -apple-system, sans-serif" },
  'Open Sans':   { q: 'Open+Sans:wght@400;600;700', stack: "'Open Sans', -apple-system, sans-serif" },
  'Nunito':      { q: 'Nunito:wght@400;600;700', stack: "'Nunito', -apple-system, sans-serif" }
};
const FONT_SCALES = { small: 92, normal: 100, large: 108 };

function getFonts(settings) {
  const s = settings || {};
  const dName = DISPLAY_FONTS[s.font_display] ? s.font_display : 'Fraunces';
  const bName = BODY_FONTS[s.font_body] ? s.font_body : 'Inter';
  const fams = [DISPLAY_FONTS[dName].q];
  if (BODY_FONTS[bName].q !== DISPLAY_FONTS[dName].q) fams.push(BODY_FONTS[bName].q);
  return {
    href: 'https://fonts.googleapis.com/css2?family=' + fams.join('&family=') + '&display=swap',
    displayStack: DISPLAY_FONTS[dName].stack,
    bodyStack: BODY_FONTS[bName].stack,
    scalePct: FONT_SCALES[s.font_scale] || 100
  };
}

// ---------- Defaults ----------
const HOW_PAGE = '/how-it-works';
const PRICES_PAGE = '/prices';
const MORE_LINKS = [
  { label: 'How It Works', url: HOW_PAGE },
  { label: 'Prices', url: PRICES_PAGE },
  { label: 'About Us', url: '/about' },
  { label: 'Blog', url: '/blog' },
  { label: 'Refer & Earn', url: '/refer-and-earn' },
  { label: 'Track Order', url: '/track-order' },
  { label: 'Contact', url: '/contact' }
];
function defaultNav() {
  return [
    { type: 'link', label: 'Home', url: '/', children: [] },
    { type: 'shop', label: 'Portraits', url: '/portfolio', children: [] },
    { type: 'link', label: 'Gallery', url: '/gallery', children: [] },
    { type: 'dropdown', label: 'More', url: '', children: MORE_LINKS.map(l => ({ label: l.label, url: l.url })) }
  ];
}
// The recommended menu with the Learn dropdown (used by the "Use the recommended menu" button in Admin > Site Layout).
function recommendedNav() {
  return [
    { type: 'link', label: 'Home', url: '/', children: [] },
    { type: 'shop', label: 'Art Collections', url: '/portfolio', children: [] },
    { type: 'link', label: 'Custom Artwork', url: CUSTOM_ARTWORK_PAGE, children: [] },
    { type: 'dropdown', label: 'Learn', url: '', children: [{ label: 'Art Courses & Academy', url: '/courses' }, { label: 'Workshops', url: '/workshops' }] },
    { type: 'link', label: 'Our Journey', url: '/about', children: [] },
    { type: 'dropdown', label: 'More', url: '', children: [
      { label: 'How It Works', url: HOW_PAGE }, { label: 'Prices', url: PRICES_PAGE }, { label: 'Track Order', url: '/track-order' }, { label: 'Contact', url: '/contact' },
      { label: 'About Us', url: '/about' }, { label: 'Blog', url: '/blog' }, { label: 'Refer & Earn', url: '/refer-and-earn' }, { label: 'Gallery', url: '/gallery' }
    ] }
  ];
}
// The counted boxes carry `auto`: their number is NOT written here. The website fills in the real figure when the page is shown
// (services/proof-numbers.js), and the box is left out until there is a true number to show. No sample "500+" or "4.9" any more.
function defaultStats() {
  return [
    { icon: 'package', auto: 'orders', value: '', label: 'Orders Received' },
    { icon: 'users', auto: 'customers', value: '', label: 'Happy Customers' },
    { icon: 'star', auto: 'rating', value: '', label: 'Average Rating' },
    { icon: 'palette', value: '100%', label: 'Hand-drawn' },
    { icon: 'truck', value: 'Worldwide', label: 'Shipping' }
  ];
}
function defaultPromises() {
  return [
    { icon: 'shield', title: 'Preview Before You Pay', text: 'Approve your artwork before final payment.' },
    { icon: 'palette', title: '100% Hand-drawn', text: 'Every portrait is drawn by hand, never printed.' },
    { icon: 'package', title: 'Tracked Delivery', text: 'Carefully packed and shipped worldwide.' }
  ];
}

// ---------- Sanitizers ----------
function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
}
function cleanUrl(v) {
  const u = String(v == null ? '' : v).trim().slice(0, 300);
  if (!u) return '';
  if (/^(\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i.test(u)) return u;
  return '';
}
function cleanIcon(v) {
  const n = String(v == null ? '' : v).trim();
  return (ICONS[n] || n === 'none') ? n : 'none';
}
function sanitizeNav(list) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, 12).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const label = cleanText(it.label, 30);
    if (!label) return;
    const type = ['link', 'shop', 'dropdown'].indexOf(it.type) >= 0 ? it.type : 'link';
    const children = type === 'dropdown'
      ? (Array.isArray(it.children) ? it.children : []).slice(0, 12).map(c => ({ label: cleanText(c && c.label, 30), url: cleanUrl(c && c.url) })).filter(c => c.label && c.url)
      : [];
    out.push({ type, label, url: cleanUrl(it.url), children });
  });
  return out;
}
// A box can fill its own number from real data: auto 'orders' (orders received, starting from the owner's 10,000), 'customers' (customers counted
// from delivered orders), 'portraits' (delivered orders) or 'rating' (average of approved reviews).
const AUTO_LABELS = { orders: 'Orders Received', customers: 'Happy Customers', portraits: 'Portraits Completed', rating: 'Average Rating' };
function sanitizeStats(list) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, 6).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const auto = Object.prototype.hasOwnProperty.call(AUTO_LABELS, it.auto) ? it.auto : '';
    const label = cleanText(it.label, 40) || (auto ? AUTO_LABELS[auto] : '');
    if (auto) { out.push({ icon: cleanIcon(it.icon), auto, value: '', label }); return; }   // a counted box has no number of its own, whatever was typed
    const value = cleanText(it.value, 20);
    if (!value && !label) return;
    out.push({ icon: cleanIcon(it.icon), value, label });
  });
  return out;
}
function sanitizePromises(list) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, 6).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const title = cleanText(it.title, 50), text = cleanText(it.text, 120);
    if (!title && !text) return;
    out.push({ icon: cleanIcon(it.icon), title, text });
  });
  return out;
}

// ---------- Brand colours (Black & Gold) ----------
// The website colours are saved in Admin > Settings. A site that saved the Settings page once also saved the OLD
// default colours, which would hide the new brand colours forever. So a saved value that is still one of the old
// defaults (or empty) is shown as the new default; any colour the owner really chose is kept as it is.
const THEME_DEFAULTS = { theme_accent: '#8F6A14', theme_accent_dark: '#6E500E', theme_gold: '#C99A3A', theme_paper: '#F8F7F4', theme_ink: '#0B0B0B' };
const THEME_OLD_DEFAULTS = { theme_accent: '#b5451b', theme_accent_dark: '#8c3413', theme_gold: '#c99a3a', theme_paper: '#faf6f0', theme_ink: '#221a16' };
function applyTheme(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  Object.keys(THEME_DEFAULTS).forEach(k => {
    const v = String(settings[k] == null ? '' : settings[k]).trim().toLowerCase();
    if (!v || v === THEME_OLD_DEFAULTS[k]) settings[k] = THEME_DEFAULTS[k];
  });
  return settings;
}

// A stored JSON value (even "[]") wins; missing or corrupt falls back to defaults.
function readList(settings, key, sanitize, fallback) {
  const raw = settings && settings[key];
  if (raw != null && String(raw).trim() !== '') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return sanitize(parsed);
    } catch (e) { /* fall through */ }
  }
  return fallback();
}

// "Custom Artwork" has its own enquiry page (/custom-artwork). A menu saved when that link still pointed at the order form
// (label "Custom Artwork", address /order) is shown with the new page instead; any other link is left exactly as it is.
const CUSTOM_ARTWORK_PAGE = '/custom-artwork';
const isCustomArtworkToOrder = (i) => !!i && String(i.label || '').trim().toLowerCase() === 'custom artwork' && /^\/order\/?$/i.test(String(i.url || '').trim());
// The menu a VISITOR sees while the Academy switch is OFF: every link to a page that is closed while it is OFF (Courses, Workshops, a course's
// page: the same rule as services/academy-switch.js) is left out, and a dropdown that held only such links (the "Learn" dropdown of the
// recommended menu) goes with them. The SAVED menu is not touched (the Site Layout page keeps showing it whole), so switching the Academy
// ON again brings every link back exactly as it was.
const isAcademyUrl = (url) => academySwitch.isClosedPath(String(url == null ? '' : url).trim().split(/[?#]/)[0]);
function withoutAcademy(nav) {
  const out = [];
  (Array.isArray(nav) ? nav : []).forEach(item => {
    if (!item) return;
    if (item.type === 'dropdown' && Array.isArray(item.children) && item.children.length) {
      const kept = item.children.filter(c => !isAcademyUrl(c && c.url));
      if (!kept.length) return;
      out.push(kept.length === item.children.length ? item : Object.assign({}, item, { children: kept }));
      return;
    }
    if (isAcademyUrl(item.url)) return;
    out.push(item);
  });
  return out;
}
function getNav(settings) {
  const nav = readList(settings, 'nav_items_json', sanitizeNav, defaultNav);
  nav.forEach((i) => {
    if (isCustomArtworkToOrder(i)) i.url = CUSTOM_ARTWORK_PAGE;
    if (Array.isArray(i.children)) i.children.forEach((c) => { if (isCustomArtworkToOrder(c)) c.url = CUSTOM_ARTWORK_PAGE; });
  });
  if (settings && settings.courses_enabled === 'on' && !nav.some(i => i.url === '/courses' || (Array.isArray(i.children) && i.children.some(c => c && c.url === '/courses')))) {
    const moreIdx = nav.findIndex(i => i.type === 'dropdown');
    const courseItem = { type: 'link', label: 'Courses', url: '/courses', children: [] };
    if (moreIdx !== -1) nav.splice(moreIdx, 0, courseItem);
    else nav.push(courseItem);
  }
  // The Portfolio page (/our-portfolio) shows every finished-work photo. A menu saved before that page existed has
  // no link to it, so one is added in front of the Shop item (... > Portfolio > Shop). This happens only until the
  // admin saves the menu in Admin > Site Layout (that sets nav_portfolio_decided): from then on the saved menu is
  // used exactly as it is, so the link can be renamed, moved or deleted there.
  if (!(settings && String(settings.nav_portfolio_decided || '') === '1') && !hasPortfolioLink(nav)) {
    const shopIdx = nav.findIndex(i => i.type === 'shop');
    const at = shopIdx !== -1 ? shopIdx : nav.findIndex(i => i.type === 'dropdown');
    const portfolioItem = { type: 'link', label: 'Portfolio', url: PORTFOLIO_PAGE, children: [] };
    if (at !== -1) nav.splice(at, 0, portfolioItem);
    else nav.push(portfolioItem);
  }
  // The How It Works page (/how-it-works) opens from the "More" menu. A menu saved before that page existed has no link to it, so one is
  // added at the top of the "More" dropdown. As with Portfolio, this lasts only until the admin saves the menu in Admin > Site Layout
  // (nav_how_decided): from then on the saved menu is used exactly as it is, so the link can be renamed, moved or deleted there.
  // A menu without a "More" dropdown is left alone (the page is still linked from the home page and the footer).
  if (!(settings && String(settings.nav_how_decided || '') === '1') && !hasHowLink(nav)) {
    const more = nav.find(i => i.type === 'dropdown' && /^more$/i.test(i.label));      // (the saved menu was cleaned on the way in: labels and addresses are trimmed, a dropdown always has its list)
    if (more) more.children = [{ label: 'How It Works', url: HOW_PAGE }].concat(more.children);
  }
  // The Prices page (/prices) is added the same way: right after How It Works in the "More" dropdown (or at the top when there is no such link),
  // until the admin saves the menu in Admin > Site Layout (nav_prices_decided). Then the saved menu is used exactly as it is.
  if (!(settings && String(settings.nav_prices_decided || '') === '1') && !hasPricesLink(nav)) {
    const more = nav.find(i => i.type === 'dropdown' && /^more$/i.test(i.label));
    if (more) {
      const afterHow = more.children.findIndex(c => HOW_URL_RE.test(String(c.url || ''))) + 1;      // 0 when there is no How It Works link: the top
      more.children.splice(afterHow, 0, { label: 'Prices', url: PRICES_PAGE });
    }
  }
  return nav;
}
const HOW_URL_RE = /^(?:https?:\/\/[^/]+)?\/how-it-works\/?(?:[?#].*)?$/i;
function hasHowLink(nav) {
  const hit = u => HOW_URL_RE.test(String(u || ''));
  return nav.some(i => hit(i.url) || (Array.isArray(i.children) && i.children.some(c => hit(c && c.url))));
}
const PRICES_URL_RE = /^(?:https?:\/\/[^/]+)?\/prices\/?(?:[?#].*)?$/i;
function hasPricesLink(nav) {
  const hit = u => PRICES_URL_RE.test(String(u || ''));
  return nav.some(i => hit(i.url) || (Array.isArray(i.children) && i.children.some(c => hit(c && c.url))));
}
const PORTFOLIO_PAGE = '/our-portfolio';
const PORTFOLIO_URL_RE = /^(?:https?:\/\/[^/]+)?\/our-portfolio\/?(?:[?#].*)?$/i;
function hasPortfolioLink(nav) {
  const hit = u => PORTFOLIO_URL_RE.test(String(u || '').trim());
  return nav.some(i => hit(i.url) || (Array.isArray(i.children) && i.children.some(c => hit(c && c.url))));
}
// A numbers bar saved before the "Orders Received" box existed gets that box in front (the owner's notes: "Display 10,000+ Orders Received and
// Worldwide Shipping"), but only until she saves the bar in Admin > Site Layout (stats_orders_decided): from then on the saved bar is used exactly as it is,
// so the box can be moved, renamed or deleted. A bar emptied on purpose stays empty, and a bar that already shows orders by hand is left alone.
const ORDERS_BOX = Object.freeze({ icon: 'package', auto: 'orders', value: '', label: 'Orders Received' });
const mentionsOrders = (st) => !!st && (st.auto === 'orders' || /\borders?\b/i.test(String(st.label || '')));
function getStats(settings) {
  const list = readList(settings, 'trust_stats_json', sanitizeStats, () => defaultStats(settings));
  const decided = !!settings && String(settings.stats_orders_decided || '') === '1';
  if (!decided && list.length && !list.some(mentionsOrders)) return [Object.assign({}, ORDERS_BOX)].concat(list);
  return list;
}
// The boxes as a visitor sees them: each counted box gets its real number, and is left out while there is none to show.
// `real` is what services/real-numbers.js counted (res.locals.realNumbers); without it only typed numbers can show.
function getStatsView(settings, real) {
  const shown = proofNumbers.resolve(settings, real);
  const out = [];
  getStats(settings).forEach(st => {
    if (!st.auto) { out.push(st); return; }
    const n = shown[st.auto];
    if (n) out.push({ icon: st.icon, value: n.text, label: st.label });
  });
  return out;
}
function getPromises(settings) { return readList(settings, 'promise_items_json', sanitizePromises, defaultPromises); }

// "500+" -> {to:500, decimals:0, suffix:'+'}; "4.9" -> {to:4.9, decimals:1, suffix:''}; text -> null
function parseCountable(value) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([^\d\s]{0,3})\s*$/.exec(String(value == null ? '' : value));
  if (!m) return null;
  const dec = (m[1].split('.')[1] || '').length;
  return { to: parseFloat(m[1]), decimals: dec, suffix: m[2] || '' };
}

module.exports = {
  ICONS, iconSvg, DISPLAY_FONTS, BODY_FONTS, FONT_SCALES, getFonts,
  THEME_DEFAULTS, THEME_OLD_DEFAULTS, applyTheme, defaultNav, recommendedNav, defaultStats, defaultPromises,
  cleanText, cleanUrl, cleanIcon,
  sanitizeNav, sanitizeStats, sanitizePromises,
  getNav, withoutAcademy, isAcademyUrl, getStats, getStatsView, getPromises, parseCountable
};
