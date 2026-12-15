// The Portfolio page's filter chips (art style, occasion) and the "similar work" on a photo's own page.
// Plain functions only: the routes give them the photos (Admin > Portfolio Photos) and the lists they need.
//
//  - Only a style that really appears in the photos, and an occasion that is on the homepage list AND ticked on a photo, is accepted from the
//    address bar; anything else is ignored (so a made-up link just shows the whole portfolio).
//  - "Similar" = the photos that share the most ticked occasions, then the same art style, then the newest. Never the photo itself.
const gifts = require('./gifts');

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

// The art styles that appear in the photos: the shop's own order first, then any other name found on a photo.
function styleChips(items, artTypes) {
  const have = new Set((items || []).map((i) => norm(i && i.category)).filter(Boolean));
  const out = [];
  (artTypes || []).forEach((t) => { if (have.has(norm(t)) && !out.some((o) => norm(o) === norm(t))) out.push(String(t).trim()); });
  (items || []).forEach((i) => {
    const c = String((i && i.category) || '').trim();
    if (c && !out.some((o) => norm(o) === norm(c))) out.push(c);
  });
  return out;
}

// The occasions (homepage list) that have at least one photo ticked.
function occasionChips(items, occasions) {
  return (occasions || []).filter((o) => o && (items || []).some((i) => gifts.hasTag(i, o.name))).map((o) => ({ name: String(o.name).trim(), emoji: o.emoji }));
}

// A choice from the address bar: it must be plain text and be one of the allowed names (capitals do not matter). Anything else = no filter.
function cleanChoice(raw, allowed) {
  if (typeof raw !== 'string') return '';
  const want = norm(raw);
  if (!want) return '';
  const hit = (allowed || []).map((a) => (a && typeof a === 'object' ? a.name : a)).find((a) => norm(a) === want);
  return hit ? String(hit).trim() : '';
}

function filterItems(items, pick) {
  const style = pick && pick.style;
  const occasion = pick && pick.occasion;
  return (items || []).filter((i) => i && (!style || norm(i.category) === norm(style)) && (!occasion || gifts.hasTag(i, occasion)));
}

// The address of the Portfolio page with the chosen filters.
function hrefFor(style, occasion) {
  const q = [];
  if (style) q.push('style=' + encodeURIComponent(style));
  if (occasion) q.push('occasion=' + encodeURIComponent(occasion));
  return '/our-portfolio' + (q.length ? '?' + q.join('&') : '');
}

// Photos like this one. `pool` is newest first. related = true when at least the first one really shares an occasion or the art style.
function similar(item, pool, limit) {
  const tags = (item && Array.isArray(item.occasion_tags) ? item.occasion_tags : []).map(norm).filter(Boolean);
  const scored = (pool || []).filter((p) => p && p.id !== (item && item.id)).map((p, idx) => {
    const shared = (Array.isArray(p.occasion_tags) ? p.occasion_tags : []).filter((t) => tags.includes(norm(t))).length;
    const sameStyle = norm(p.category) && norm(p.category) === norm(item && item.category) ? 1 : 0;
    return { p, idx, score: shared * 2 + sameStyle };
  });
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const top = scored.slice(0, limit || 4);
  return { items: top.map((s) => s.p), related: !!(top[0] && top[0].score > 0) };
}

module.exports = { styleChips, occasionChips, cleanChoice, filterItems, hrefFor, similar };
