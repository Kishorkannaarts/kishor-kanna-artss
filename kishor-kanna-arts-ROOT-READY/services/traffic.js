// Where did a visitor come from? (Instagram, Google, a friend's link, an ad ...)
//
// The first time a visitor arrives from somewhere we can name, the answer is kept in their session (the same 8-hour
// cookie the site already uses; nothing new is stored on their device). When they place an order, ask for a custom
// quote or enrol in a course, that answer is copied onto the record as `traffic_source`, so the admin can see which
// marketing really brings orders (Admin > Analytics, and a small "via Instagram" tag on each order).
//
// Only a short label is kept: no IP address, no browser details, no page history. A visitor with no clear origin
// (typed the address, or an app that hides where the link was opened) is saved as "Direct or unknown".

const DIRECT = 'Direct or unknown';

// Known websites -> the name the owner would use. The first match wins, so the AI assistants come before "Google".
const KNOWN = [
  [/(^|\.)(chatgpt\.com|openai\.com|perplexity\.ai|gemini\.google\.com|copilot\.microsoft\.com|claude\.ai)$/, 'AI assistant'],
  [/(^|\.)google\.[a-z.]+$/, 'Google search'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'Yahoo'],
  [/(^|\.)(instagram\.com)$/, 'Instagram'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, 'Facebook'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'],
  [/(^|\.)(wa\.me|whatsapp\.com)$/, 'WhatsApp'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'Pinterest'],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'X (Twitter)'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'LinkedIn'],
  [/(^|\.)(reddit\.com)$/, 'Reddit'],
  [/(^|\.)(quora\.com)$/, 'Quora']
];

// ?utm_source=instagram -> "Instagram". Names the owner is likely to type in a link.
const UTM_NAMES = { instagram: 'Instagram', ig: 'Instagram', facebook: 'Facebook', fb: 'Facebook', google: 'Google search', youtube: 'YouTube',
  whatsapp: 'WhatsApp', wa: 'WhatsApp', pinterest: 'Pinterest', twitter: 'X (Twitter)', x: 'X (Twitter)', linkedin: 'LinkedIn', email: 'Email',
  newsletter: 'Email', sms: 'SMS', bing: 'Bing', reddit: 'Reddit', quora: 'Quora', qr: 'QR code', poster: 'QR code' };

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|preview|lighthouse|pingdom|uptime|monitor|headless/i;

// A short, harmless label: letters, digits, space and a few marks. Never HTML, never a long string.
function clean(v, max) {
  if (Array.isArray(v)) v = v[0];
  if (v === undefined || v === null || typeof v === 'object') return '';
  return String(v).replace(/[^\p{L}\p{N} ._\-+/@]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max || 40);
}
const titleCase = (s) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
const bareHost = (h) => String(h || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');

function ownHosts(req) {
  const out = new Set();
  try { out.add(bareHost(req.get && req.get('host'))); } catch (e) { /* no host header */ }
  try { if (process.env.SITE_URL) out.add(bareHost(new URL(process.env.SITE_URL).host)); } catch (e) { /* bad SITE_URL */ }
  out.delete('');
  return out;
}

function labelForHost(host) {
  const h = bareHost(host);
  for (const [re, label] of KNOWN) if (re.test(h)) return label;
  return h ? h.slice(0, 60) : '';
}

// What does THIS request say about where the visitor came from?
//   explicit: a link the owner (or a friend, or an ad) made on purpose - it replaces an earlier, weaker answer;
//   otherwise a plain referring website, which only fills an empty answer.
// Returns null for a visit that tells us nothing (typed address, a click inside our own site).
function detect(req) {
  const q = (req && req.query) || {};
  const utm = clean(q.utm_source, 40);
  const medium = clean(q.utm_medium, 30).toLowerCase();
  const campaign = clean(q.utm_campaign, 60);
  const friend = clean(q.ref, 40);
  if (utm) {
    const key = utm.toLowerCase();
    return { source: UTM_NAMES[key] || titleCase(utm), medium: medium || 'link', campaign, explicit: true };
  }
  if (q.gclid) return { source: 'Google Ads', medium: 'paid', campaign: '', explicit: true };
  if (q.fbclid) return { source: 'Facebook / Instagram', medium: 'social', campaign: '', explicit: true };
  if (friend) return { source: 'Friend link', medium: 'referral', campaign: friend.toUpperCase(), explicit: true };
  let ref = '';
  try { ref = req.get && req.get('referer'); } catch (e) { ref = ''; }
  if (ref) {
    let host = '';
    try { host = new URL(ref).host; } catch (e) { host = ''; }
    if (host && !ownHosts(req).has(bareHost(host))) {
      const label = labelForHost(host);
      if (label) return { source: label, medium: 'referral', campaign: '', explicit: false };
    }
  }
  return null;
}

// Express middleware: remember the visitor's origin in their session. Never blocks, never throws.
function middleware(req, res, next) {
  try {
    if (req.method !== 'GET' || !req.session) return next();
    const p = req.path || '';
    if (p.startsWith('/admin') || p === '/robots.txt' || p === '/sitemap.xml' || p === '/healthz' || p === '/readyz') return next();
    if (BOT.test(String(req.get('user-agent') || ''))) return next();
    const found = detect(req);
    if (!found) return next();
    const have = req.session.traffic;
    if (!have || found.explicit) {
      req.session.traffic = { source: found.source, medium: found.medium, campaign: found.campaign || '', landing: clean(p, 80) || '/', at: new Date().toISOString() };
    }
  } catch (e) { /* tracking must never break a page */ }
  next();
}

// The record saved on an order / quote request / enrolment.
function snapshot(req) {
  const t = req && req.session && req.session.traffic;
  if (!t || !t.source) return { source: DIRECT, medium: 'direct', campaign: '', landing: '' };
  return { source: clean(t.source, 60) || DIRECT, medium: clean(t.medium, 30) || 'link', campaign: clean(t.campaign, 60), landing: clean(t.landing, 80) };
}

// Admin: how many orders came from each place. Orders saved before this tracking existed are counted apart.
function summarize(orders, limit) {
  const counts = new Map();
  let recorded = 0;
  let before = 0;
  (orders || []).forEach((o) => {
    if (!o || o.status === 'Cancelled') return;
    const t = o.traffic_source;
    if (!t || !t.source) { before++; return; }
    recorded++;
    counts.set(t.source, (counts.get(t.source) || 0) + 1);
  });
  const rows = Array.from(counts.entries()).map(([source, count]) => ({ source, count, percent: recorded ? Math.round((count / recorded) * 100) : 0 }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)).slice(0, limit || 8);
  return { rows, recorded, before, max: Math.max(1, ...rows.map((r) => r.count)) };
}

module.exports = { DIRECT, detect, middleware, snapshot, summarize, clean, labelForHost };
