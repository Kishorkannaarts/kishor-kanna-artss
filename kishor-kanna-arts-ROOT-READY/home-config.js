// home-config.js
// Everything the admin "Homepage Builder" and the footer editor can change:
//   - which homepage sections show, and in what order
//   - each section's heading / sub-heading (and button, for the last section)
//   - the hero (eyebrow, title, buttons, and the strip of short points at the bottom of the banner)
//   - the "Why Choose Us" cards
//   - extra custom sections the admin adds
//   - the footer columns and links
// Each piece is stored as JSON in a normal setting (home_sections_json,
// home_hero_v2_json, why_items_json, footer_json), so no new database tables are
// needed. If a setting is empty, the defaults below (which match the original
// design) are used.

const L = require('./layout-config');
const proofNumbers = require('./services/proof-numbers');   // the real customer count and star rating (see getProofNumbers)
const refer = require('./services/refer');   // the Refer & Earn banner's heading is the same line the Refer & Earn page uses

// ---------- Built-in homepage sections (default order) ----------
// info   = where the content inside that section is managed
// hasSub = whether the section has a sub-heading line
// hasBtn = whether the section has an editable button (text + link)
const SECTION_DEFS = [
  { key: 'hero',        label: 'Hero (top banner)',            info: 'Edit the hero text, buttons and tick-list below. The hero photo is in Site Settings.', hasHead: false },
  { key: 'trust',       label: 'Numbers bar',                  info: 'Edit the numbers in Admin > Site Layout.', hasHead: false },
  { key: 'portfolio',   label: 'Portfolio strip (auto-scrolling artworks)', info: 'Shows your Portfolio photos (add them in Admin > Portfolio Photos). Until you add some, it shows your latest Shop artworks. Tapping a photo opens the artwork page with the Order button; prices come from the Pricing grid. "See all" opens the Portfolio page with every photo.', hasHead: true, hasSub: true },
  { key: 'promise',     label: 'Promise strip',                info: 'Edit the promises in Admin > Site Layout.', hasHead: false },
  { key: 'offers',      label: 'Offer banners',                info: 'Shown only while you have an active offer (Admin > Offers / Updates).', hasHead: false },
  { key: 'styles',      label: 'Art styles',                   info: 'The style cards come from Admin > Shop Categories & Sizes.', hasHead: true, hasSub: true },
  { key: 'featured',    label: 'Most loved portraits',         info: 'Shows artworks you mark as Featured in Admin > Shop.', hasHead: true, hasSub: true },
  { key: 'occasions',   label: 'Gift occasions',               info: 'The occasions come from Admin > Shop Categories & Sizes.', hasHead: true, hasSub: true },
  { key: 'beforeafter', label: 'Before & After',               info: 'Shows artworks that have a "before" photo.', hasHead: true, hasSub: true },
  { key: 'why',         label: 'Why choose us (cards)',        info: 'Edit, add and remove the cards below.', hasHead: true, hasSub: true },
  { key: 'academy',     label: 'Art Courses & Academy',        info: 'One card per art style that has a published course (Admin > Courses). It stays hidden until Courses are turned on and a course is published.', hasHead: true, hasSub: true },
  { key: 'workshops',   label: 'Upcoming workshops',           info: 'The next live or in-person batches from Admin > Courses. It stays hidden when there are none.', hasHead: true, hasSub: true },
  { key: 'artist',      label: 'Meet the artist',              info: 'Photo and bio come from Admin > Meet the Artist.', hasHead: true },
  { key: 'how',         label: 'How it works (steps)',         info: 'The steps come from Admin > Homepage Content.', hasHead: true, hasSub: true },
  { key: 'blocks',      label: 'More from us (content blocks)', info: 'The cards come from Admin > Custom Content Blocks.', hasHead: true, hasSub: true },
  { key: 'videos',      label: 'Videos',                       info: 'Videos come from Admin > Videos.', hasHead: true, hasSub: true },
  { key: 'reviews',     label: 'Customer reviews',             info: 'Reviews come from Admin > Reviews / Comments.', hasHead: true, hasSub: true },
  { key: 'refer',       label: 'Refer & Earn banner',          info: 'A slim banner that invites customers to share their code and opens the Refer & Earn page. The friend discount and the reward come from Admin > Referrals & Wallet, and the banner hides itself while both are 0.', hasHead: true },
  { key: 'gallery',    label: 'Customer gallery',             info: 'Photos come from Admin > Customer Gallery.', hasHead: true, hasSub: true },
  { key: 'students',    label: 'Student artwork',              info: 'Work by your students, shown only with each student\'s permission and after you approve it (Admin > Student Artwork). It stays hidden until there is some.', hasHead: true, hasSub: true },
  { key: 'blog',        label: 'Blog posts',                   info: 'Posts come from Admin > Blog.', hasHead: true, hasSub: true },
  { key: 'faq',         label: 'FAQ',                          info: 'Questions come from Admin > FAQs.', hasHead: true },
  { key: 'instagram',   label: 'Instagram gallery',            info: 'Photos come from Admin > Instagram Gallery.', hasHead: true, hasSub: true },
  { key: 'newsletter',  label: 'Newsletter signup',            info: 'Subscribers appear in Admin > Newsletter.', hasHead: true, hasSub: true },
  { key: 'cta',         label: 'Bottom "Ready to order" banner', info: 'Edit the heading, text and button.', hasHead: true, hasSub: true, hasBtn: true }
];
const DEF_BY_KEY = {};
SECTION_DEFS.forEach(d => { DEF_BY_KEY[d.key] = d; });

// Default heading / sub-heading for each section. Older settings (the ones the
// old "Homepage Content" page saved) still win over these, so nothing the site
// owner already typed is lost.
function defaultText(key, s) {
  const pick = (k, d) => (s[k] && String(s[k]).trim()) || d;
  switch (key) {
    case 'portfolio':  return { heading: 'Our Portfolio', sub: 'Every piece is hand-drawn, never printed. Tap any photo to see the artwork and order.' };
    case 'styles':     return { heading: 'Choose Your Perfect Art Style', sub: 'Graphite Portraits, Charcoal Portraits, Watercolour Portraits, Canvas Paintings & Blood Art' };
    case 'featured':   return { heading: pick('featured_heading', 'Our Most Loved Portraits'), sub: pick('featured_sub', 'A glimpse of recent handcrafted pieces') };
    case 'occasions':  return { heading: 'Find the Perfect Gift for Every Occasion', sub: 'A handcrafted portrait makes every moment unforgettable' };
    case 'beforeafter':return { heading: 'Before & After', sub: 'Drag the slider to see the photo become the artwork' };
    case 'why':        return { heading: pick('why_heading', 'Why Thousands Trust ' + (s.site_name || 'Us')), sub: '' };
    case 'academy':    return { heading: 'Learn Art. Create Beautiful Things.', sub: 'Structured lessons, practical exercises and guidance from the artist.' };
    case 'workshops':  return { heading: 'Upcoming Workshops', sub: 'Join the artist for a live class, online or in person.' };
    case 'artist':     return { heading: pick('artist_heading', 'Meet the Artist'), sub: '' };
    case 'how':        return { heading: 'From Your Photo to a Masterpiece', sub: 'Simple 5-step order process' };
    case 'blocks':     return { heading: 'More From Us', sub: '' };
    case 'videos':     return { heading: pick('videos_heading', 'Watch the Art Come Alive'), sub: pick('videos_sub', 'Experience the passion, precision, and creativity behind every handcrafted portrait.') };
    case 'reviews':    return { heading: pick('reviews_heading', 'Loved by Our Customers'), sub: pick('reviews_sub', 'What our customers say') };
    case 'students':   return { heading: 'Student Artwork', sub: 'Work by our students, shared with their permission.' };
    case 'refer':      return { heading: refer.buildReferCopy({}).tagline, sub: '' };
    case 'gallery':    return { heading: 'Customer Gallery', sub: 'Real portraits, in real homes — shared by the people who ordered them.' };
    case 'blog':       return { heading: 'From the Blog', sub: 'Tips, stories, and behind-the-scenes' };
    case 'faq':        return { heading: 'Frequently Asked Questions', sub: '' };
    case 'instagram':  return { heading: 'Instagram Gallery', sub: 'A peek at our latest work — follow along for more.' };
    case 'newsletter': return { heading: 'Stay Inspired', sub: 'Subscribe for exclusive offers, new artwork releases, and creative inspiration.' };
    case 'cta':        return { heading: pick('cta_title', 'Ready to Turn Your Memories into Art?'), sub: pick('cta_subtitle', "Tell us your idea — we'll bring it to life."), btn: pick('cta_button_text', 'Order Now'), btnUrl: '/order' };
    default:           return { heading: '', sub: '' };
  }
}

const cleanText = L.cleanText;
const cleanUrl = L.cleanUrl;
const cleanIcon = L.cleanIcon;

function longText(v, max) {
  return String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// Only allow images from our own site or https (blocks "javascript:" and data: tricks).
function cleanImageUrl(v) {
  const u = cleanText(v, 500);
  if (!u) return '';
  return /^(\/(?!\/)|https:\/\/)/i.test(u) ? u : '';
}

function parseSettingJson(settings, key) {
  const raw = settings && settings[key];
  if (raw == null || String(raw).trim() === '') return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

// ---------- Sections ----------
function defaultSections(settings) {
  const s = settings || {};
  return SECTION_DEFS.map(d => Object.assign({ key: d.key, type: 'builtin', visible: true }, defaultText(d.key, s)));
}

function newCustomSection() {
  return {
    key: 'custom-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    type: 'custom', visible: true,
    heading: 'New Section', sub: '', text: '', image: '',
    btn: '', btnUrl: '', layout: 'text', bg: 'plain'
  };
}

// Takes whatever the admin saved and makes it safe + complete:
//  - unknown built-in keys are dropped, duplicates are dropped
//  - any built-in section the list doesn't mention is added back (so a new
//    feature never silently disappears), hidden sections stay hidden
function sanitizeSections(list, settings) {
  const defaults = defaultSections(settings);
  const defByKey = {};
  defaults.forEach(d => { defByKey[d.key] = d; });
  const seen = {};
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, 60).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const key = cleanText(it.key, 40).replace(/[^a-z0-9_-]/gi, '');
    if (!key || seen[key]) return;
    if (key.indexOf('custom-') === 0) {
      seen[key] = true;
      out.push({
        key, type: 'custom', visible: it.visible !== false,
        heading: cleanText(it.heading, 100), sub: cleanText(it.sub, 200),
        text: longText(it.text, 2000), image: cleanImageUrl(it.image),
        btn: cleanText(it.btn, 40), btnUrl: cleanUrl(it.btnUrl),
        layout: ['text', 'image-left', 'image-right'].includes(it.layout) ? it.layout : 'text',
        bg: ['plain', 'tint'].includes(it.bg) ? it.bg : 'plain'
      });
      return;
    }
    const base = defByKey[key];
    if (!base) return;
    seen[key] = true;
    const def = DEF_BY_KEY[key];
    const sec = { key, type: 'builtin', visible: it.visible !== false, heading: base.heading, sub: base.sub };
    if (def.hasHead) sec.heading = cleanText(it.heading, 100);
    if (def.hasSub) sec.sub = cleanText(it.sub, 200);
    if (def.hasBtn) { sec.btn = cleanText(it.btn, 40); sec.btnUrl = cleanUrl(it.btnUrl) || '/order'; }
    out.push(sec);
  });
  // Add back any built-in section that was never mentioned (for example one added in a newer version of the site).
  // It goes right after the section that comes before it in the default order, so a new section appears where it
  // was designed to be instead of at the very bottom of an older saved layout.
  defaults.forEach((d, i) => {
    if (seen[d.key]) return;
    let at = out.length;
    for (let j = i - 1; j >= 0; j--) {
      const idx = out.findIndex(o => o.key === defaults[j].key);
      if (idx !== -1) { at = idx + 1; break; }
    }
    out.splice(at, 0, d);
    seen[d.key] = true;
  });
  return out;
}

// For the public site: saved list if present, otherwise defaults. A blank
// heading falls back to the default wording so a section never has an empty title.
function getSections(settings) {
  const s = settings || {};
  const saved = parseSettingJson(s, 'home_sections_json');
  const defaults = defaultSections(s);
  if (!Array.isArray(saved)) return defaults;
  const defByKey = {};
  defaults.forEach(d => { defByKey[d.key] = d; });
  return sanitizeSections(saved, s).map(sec => {
    if (sec.type === 'custom') return sec;
    const d = defByKey[sec.key];
    const def = DEF_BY_KEY[sec.key];
    const out = Object.assign({}, sec);
    if (def.hasHead && !out.heading) out.heading = d.heading;
    // sub-heading: a blank one means "no sub-heading" only if the admin saved it that way,
    // so keep what was saved. (The builder pre-fills the default text.)
    if (def.hasBtn) { if (!out.btn) out.btn = d.btn; if (!out.btnUrl) out.btnUrl = d.btnUrl; }
    return out;
  });
}

// ---------- Hero ----------
// The banner words that are on the website right now. The Homepage Builder shows these until you change them, so opening the
// Builder and saving it without any edit leaves the homepage exactly as it is.
// In the title, put * on both sides of one word to show that word in the handwriting style: Drawn by *Hand*.
function defaultHero() {
  return {
    eyebrow: 'Custom Handmade Portraits',
    title: 'Your Favourite Memories, Drawn by *Hand* and Made to Last.',
    subtitle: 'Your photographs, turned into handcrafted portraits made to be treasured.',
    btn1Label: 'Create Your Portrait', btn1Url: '/order',
    btn2Label: 'Explore Our Artwork', btn2Url: '/our-portfolio',
    checks: ['Premium Handmade Art', 'Preview & Approval Before Payment', 'Perfect for Gifting & Keepsakes', 'Worldwide Delivery'],
    showProof: true
  };
}

// The hero used to be saved under 'home_hero_json', but the homepage never read it, so whatever sat there (usually just the
// words the Builder pre-filled) never reached the website. A new setting name starts clean: nothing saved before this change
// can suddenly appear on the homepage; the first save from the Builder after the update is the first thing that counts.
const HERO_KEY = 'home_hero_v2_json';
const HERO_MAX_CHECKS = 6;

function sanitizeHero(h) {
  const d = defaultHero();
  if (!h || typeof h !== 'object' || Array.isArray(h)) return d;
  const checks = [];
  (Array.isArray(h.checks) ? h.checks : []).forEach(c => {
    const t = cleanText(c, 100);
    if (t && checks.length < HERO_MAX_CHECKS) checks.push(t);   // empty rows do not use up the allowance
  });
  return {
    eyebrow: cleanText(h.eyebrow, 40),
    title: cleanText(h.title, 160) || d.title,
    subtitle: cleanText(h.subtitle, 320),
    btn1Label: cleanText(h.btn1Label, 30), btn1Url: cleanUrl(h.btn1Url) || d.btn1Url,
    btn2Label: cleanText(h.btn2Label, 30), btn2Url: cleanUrl(h.btn2Url) || d.btn2Url,
    checks,
    showProof: h.showProof !== false
  };
}

function getHero(settings) {
  const saved = parseSettingJson(settings, HERO_KEY);
  return saved ? sanitizeHero(saved) : defaultHero();
}

// Which little picture goes in front of a line in the strip at the bottom of the banner, chosen from the words used.
const HERO_ICON_RULES = [
  ['truck', /deliver|\bship|worldwide|courier|dispatch/i],
  ['gift', /gift|keepsake|present|occasion|birthday|anniversar/i],
  ['shield', /approv|preview|proof|secure|safe|guarantee|refund|payment|track/i],
  ['gem', /hand|premium|quality|original|\bart|portrait|draw|paint|sketch|craft/i]
];
function heroIconFor(text) {
  const hit = HERO_ICON_RULES.find(r => r[1].test(text));
  return hit ? hit[0] : 'check';
}

// "Preview & Approval Before Payment" -> ["Preview & Approval", "Before Payment"]: two lines of about the same length (the
// longer one first when it is a tie), the way the strip has always been laid out. One-word lines stay on one line.
function heroTwoLines(text) {
  const w = String(text).trim().split(/\s+/);
  if (w.length < 2) return [w.join(' ')];
  let best = 1, bestGap = Infinity;
  for (let i = 1; i < w.length; i++) {
    const gap = Math.abs(w.slice(0, i).join(' ').length - w.slice(i).join(' ').length);
    if (gap <= bestGap) { bestGap = gap; best = i; }
  }
  return [w.slice(0, best).join(' '), w.slice(best).join(' ')];
}

// Everything the banner template needs, already cleaned and split up, so the template only has to print it.
function getHeroView(settings) {
  const h = getHero(settings);
  const d = defaultHero();
  // Title: the first *word* is shown in the handwriting style; any other stars are dropped. A title with no words left
  // (only stars) falls back to the standard one, so the banner never has an empty heading.
  const titleParts = (t) => {
    const m = /^([^*]*)\*([^*]+)\*(.*)$/.exec(t);
    return m
      ? [{ text: m[1], script: false }, { text: m[2], script: true }, { text: m[3].replace(/\*/g, ''), script: false }].filter(p => p.text)
      : [{ text: t.replace(/\*/g, ''), script: false }].filter(p => p.text);
  };
  let title = titleParts(h.title);
  if (!title.some(p => p.text.trim())) title = titleParts(d.title);
  return {
    eyebrow: h.eyebrow,
    title,
    subtitle: h.subtitle,
    btn1: { label: h.btn1Label || d.btn1Label, url: h.btn1Url || d.btn1Url },
    btn2: h.btn2Label ? { label: h.btn2Label, url: h.btn2Url || d.btn2Url } : null,
    feats: h.checks.map(t => ({ icon: heroIconFor(t), lines: heroTwoLines(t) }))
  };
}

// ---------- Why choose us ----------
function defaultWhy(settings) {
  const s = settings || {};
  const pick = (k, d) => (s[k] && String(s[k]).trim()) || d;
  return [
    { icon: 'palette', title: pick('why1_title', '100% Handcrafted Artwork'), text: pick('why1_text', 'Every artwork is drawn or painted by hand, never printed.') },
    { icon: 'camera',  title: pick('why2_title', 'Made From Your Photos'),    text: pick('why2_text', 'Send a photo and we turn it into a keepsake artwork.') },
    { icon: 'package', title: pick('why3_title', 'Tracked Orders'),           text: pick('why3_text', 'Follow your order status from start to delivery.') },
    { icon: 'truck',   title: pick('why4_title', 'Worldwide Delivery'),      text: pick('why4_text', 'Carefully packed and shipped to any country, with tracking.') },
    { icon: 'message', title: 'Dedicated Customer Support',                   text: 'Real people, ready to help — from your first message to final delivery.' },
    { icon: 'brush',   title: 'Personalized for Every Customer',              text: 'Every portrait is created to match your style, size and story.' }
  ];
}

function sanitizeWhy(list) {
  const out = [];
  (Array.isArray(list) ? list : []).slice(0, 12).forEach(it => {
    if (!it || typeof it !== 'object') return;
    const title = cleanText(it.title, 60);
    const text = cleanText(it.text, 160);
    if (!title && !text) return;
    out.push({ icon: cleanIcon(it.icon), title, text });
  });
  return out;
}

// A stored value (even "[]" = "I removed all cards") wins; only missing/corrupt falls back.
function getWhy(settings) {
  const saved = parseSettingJson(settings, 'why_items_json');
  return Array.isArray(saved) ? sanitizeWhy(saved) : defaultWhy(settings);
}

// ---------- Footer ----------
function defaultFooter() {
  return {
    tagline: 'Custom hand-made art, crafted with love and shipped anywhere.',
    columns: [
      { title: 'Company', type: 'links', links: [
        { label: 'About Us', url: '/about' }, { label: 'Portfolio', url: '/portfolio' },
        { label: 'Blog', url: '/blog' }, { label: 'Contact', url: '/contact' } ] },
      { title: 'Shop', type: 'shop', links: [] },
      { title: 'Customer Support', type: 'links', links: [
        { label: 'Track Order', url: '/track-order' }, { label: 'FAQ', url: '/about#faq' },
        { label: 'Reviews', url: '/#reviewsTrack' } ] },
      { title: 'Legal', type: 'links', links: [
        { label: 'Privacy Policy', url: '/privacy-policy' }, { label: 'Shipping Policy', url: '/shipping-policy' },
        { label: 'Refund Policy', url: '/refund-policy' }, { label: 'Cancellation Policy', url: '/cancellation-policy' },
        { label: 'Terms & Conditions', url: '/terms' } ] }
    ]
  };
}

function sanitizeFooter(f) {
  const d = defaultFooter();
  if (!f || typeof f !== 'object') return d;
  const columns = [];
  (Array.isArray(f.columns) ? f.columns : []).slice(0, 5).forEach(c => {
    if (!c || typeof c !== 'object') return;
    const title = cleanText(c.title, 40);
    if (!title) return;
    const type = c.type === 'shop' ? 'shop' : 'links';
    const links = [];
    if (type === 'links') {
      (Array.isArray(c.links) ? c.links : []).slice(0, 12).forEach(l => {
        const label = cleanText(l && l.label, 50);
        if (label) links.push({ label, url: cleanUrl(l.url) || '/' });
      });
    }
    columns.push({ title, type, links });
  });
  return { tagline: cleanText(f.tagline, 200), columns };
}

function getFooter(settings) {
  const saved = parseSettingJson(settings, 'footer_json');
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? sanitizeFooter(saved) : defaultFooter();
}

// ---------- Social-proof numbers (reviews line, About page, artwork page) ----------
// Reads the SAME numbers the visitor sees in the numbers bar, so a page never says "500+ customers" while the bar says "30000+".
// `real` is what the website counted (res.locals.realNumbers, services/real-numbers.js). A number nobody typed and the website cannot
// back up yet is '' - the page leaves that sentence out instead of showing a sample.
const PORTRAITS_LABEL = /^portraits?$|portraits?\s+(?:created|completed|made|drawn|delivered|done|finished|sold)/;
function getProofNumbers(settings, real) {
  const s = settings || {};
  const stats = L.getStatsView(s, real);
  let rating = '', customers = '', portraits = '', orders = '';
  stats.forEach(st => {
    const label = String(st.label || '').toLowerCase();
    // "Orders Received" (or "10,000+ Orders") is the orders box; "Customer Orders" is read as customers below, as before
    if (!orders && /\borders?\b/.test(label) && !/customer|rating|review|star/.test(label)) orders = String(st.value || '').trim();
    if (!rating && /rating/.test(label)) {
      const m = /(\d+(?:\.\d+)?)/.exec(st.value || ''); if (m) rating = m[1];
    }
    // "Customer Rating" is the rating box, not the customers box
    if (!customers && /customer/.test(label) && !/rating|review|star/.test(label)) customers = String(st.value || '').trim();
    // "Portraits Created / Completed / Delivered ..." is the portraits box; "Portrait Styles" or "Portrait Sizes" are not a count of anything done
    if (!portraits && PORTRAITS_LABEL.test(label)) portraits = String(st.value || '').trim();
  });
  const shown = proofNumbers.resolve(s, real);
  return {
    orders: orders || (shown.orders ? shown.orders.text : ''),
    rating: rating || (shown.rating ? shown.rating.text : ''),
    customers: customers || (shown.customers ? shown.customers.text : ''),
    portraits: portraits || (shown.portraits ? shown.portraits.text : '')
  };
}

module.exports = {
  SECTION_DEFS, defaultSections, newCustomSection, sanitizeSections, getSections,
  HERO_KEY, HERO_MAX_CHECKS, defaultHero, sanitizeHero, getHero, getHeroView,
  defaultWhy, sanitizeWhy, getWhy,
  defaultFooter, sanitizeFooter, getFooter,
  getProofNumbers, cleanImageUrl
};
