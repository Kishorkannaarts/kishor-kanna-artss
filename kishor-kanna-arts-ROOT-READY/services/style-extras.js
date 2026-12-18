// Extras for the art style pages (/art/<style>): questions that belong to one style, and gift-occasion links.
// Pure helpers with no database calls, so they are easy to test and a bad record can never stop a page.
const gifts = require('./gifts');

const STYLE_MAX = 80;
const FAQ_MAX = 6;
const low = (v) => String(v == null ? '' : v).trim().toLowerCase();

// The art style an FAQ is limited to. Empty = "Everywhere" (Home, About and every style page).
// Only a style that is on the shop list is accepted, and it is saved exactly as the list spells it.
function cleanFaqStyle(raw, artTypes) {
  if (typeof raw !== 'string') return '';
  const want = low(raw).slice(0, STYLE_MAX);
  if (!want) return '';
  const hit = (Array.isArray(artTypes) ? artTypes : []).find(t => low(t) === want);
  return hit ? String(hit).trim() : '';
}

// An FAQ with no style (or a blank one) is for everywhere.
const isGeneral = (f) => !!f && !String(f.art_type == null ? '' : f.art_type).trim();

// Home and About show only the "Everywhere" questions, so a question written for one style never appears out of place.
function generalFaqs(list, max) {
  const out = (Array.isArray(list) ? list : []).filter(f => f && String(f.question || '').trim() && String(f.answer || '').trim() && isGeneral(f));     // a question or answer of only spaces is left out, as on the style pages
  return max > 0 ? out.slice(0, max) : out;
}

// For one style page: that style's own questions first, then the everywhere ones, at most FAQ_MAX in all.
// The style page itself says which style it is, so a question for another style is never shown.
function faqsForStyle(list, styleName, max) {
  const cap = max > 0 ? max : FAQ_MAX;
  const key = low(styleName);
  const ok = (Array.isArray(list) ? list : []).filter(f => f && String(f.question || '').trim() && String(f.answer || '').trim());
  const own = ok.filter(f => key && low(f.art_type) === key);
  const general = ok.filter(isGeneral);
  return own.concat(general).slice(0, cap);
}

// "Make it a gift": every occasion on the home page links to its page. Occasions that already have photos of this style
// ticked for them come first (most photos first), then the rest in their usual order. `has` says whether that style has such a photo.
// `slugify` is the shop's own address maker (services/helpers), passed in so the link is always the same as the occasion page's address.
function occasionLinks(occasions, photos, styleName, slugify, max) {
  const key = low(styleName);
  const mine = (Array.isArray(photos) ? photos : []).filter(p => p && low(p.category) === key);
  const rows = (Array.isArray(occasions) ? occasions : [])
    .filter(o => o && String(o.name || '').trim())
    .map((o, i) => ({ name: String(o.name).trim(), emoji: String(o.emoji || '').trim(), slug: slugify(o.name), n: mine.filter(p => gifts.hasTag(p, o.name)).length, i }))
    .filter(o => o.slug);
  rows.sort((a, b) => (b.n - a.n) || (a.i - b.i));
  return rows.slice(0, max > 0 ? max : 8).map(o => ({ name: o.name, emoji: o.emoji, slug: o.slug, has: o.n > 0 }));
}

module.exports = { cleanFaqStyle, isGeneral, generalFaqs, faqsForStyle, occasionLinks, FAQ_MAX };
