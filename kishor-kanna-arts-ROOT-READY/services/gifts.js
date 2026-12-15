// Gifting: the occasion pages (/gifts/<occasion>), the optional gift message on an order, and the "gift orders by occasion" chart.
//
// The list of occasions is Admin > Homepage Content > "Find the Perfect Gift for Every Occasion" Cards (services: db.getOccasions()), so a renamed or
// new occasion gets its own page by itself. Nothing here invents prices or promises: prices come from the price list and the page only says what
// the shop already does (a message card with the gift, delivery to any address, a date you ask for and we confirm before you pay).

// One short gifting line per occasion. An occasion with another name (the owner renamed it) gets the general line.
const LINES = {
  'birthday': 'Turn a favourite photo into a hand-made birthday gift made just for them.',
  'anniversary': 'Turn your favourite moments together into timeless handmade artwork.',
  'wedding': 'A hand-made portrait of the couple is a wedding gift no shop can match.',
  'family': 'Bring the whole family together in one hand-made portrait.',
  'baby': 'Keep the first days forever in a hand-made portrait of your little one.',
  'memorial': 'A hand-made portrait to remember someone dear, made with care.',
  'graduation': 'Mark the big day with a hand-made portrait of the graduate.',
  'corporate gifts': 'Thoughtful hand-made art for your team, clients and partners.'
};
const FALLBACK_LINE = 'A hand-made portrait from your photo, made just for them.';

const MESSAGE_MAX = 300;

const lineFor = (name) => LINES[String(name || '').trim().toLowerCase()] || FALLBACK_LINE;

// "Anniversary" -> "Anniversary Gift"; a name that already ends in gift or gifts ("Corporate Gifts") is left as it is.
function labelFor(name) {
  const n = String(name || '').trim();
  return /\bgifts?$/i.test(n) ? n : n + ' Gift';
}

// Only an occasion that is on the homepage list is saved with an order (so nobody can put their own words into the owner's notes through the address bar).
function cleanOccasion(raw, known) {
  const want = String(raw || '').trim().toLowerCase();
  if (!want) return '';
  const hit = (Array.isArray(known) ? known : []).find((o) => o && String(o.name || '').trim().toLowerCase() === want);
  return hit ? String(hit.name).trim() : '';
}

// The owner's own short text for an occasion page (Admin > Homepage Content). One plain line, at most 160 characters; empty = use our line.
const LINE_MAX = 160;
const cleanLine = (raw) => String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LINE_MAX);
const pickLine = (name, custom) => cleanLine(custom) || lineFor(name);

// Tick boxes on a Portfolio photo: keep only occasions that are on the homepage list, once each, in the homepage order.
// (The form sends one name as text and several as a list.)
function cleanTags(raw, known) {
  const want = new Set((Array.isArray(raw) ? raw : [raw]).map((x) => String(x == null ? '' : x).trim().toLowerCase()).filter(Boolean));
  const out = [];
  (Array.isArray(known) ? known : []).forEach((o) => {
    const n = o && String(o.name || '').trim();
    if (n && want.has(n.toLowerCase()) && !out.includes(n)) out.push(n);
  });
  return out;
}

// Is this photo ticked for this occasion? (Names are compared without caring about capitals.)
function hasTag(item, name) {
  const want = String(name || '').trim().toLowerCase();
  return !!want && !!item && Array.isArray(item.occasion_tags) && item.occasion_tags.some((t) => String(t || '').trim().toLowerCase() === want);
}

// The first ticked photo of each occasion becomes the picture on its home card. Newest first, so pass the photos newest first.
function coversFor(occasions, photos) {
  const out = {};
  (occasions || []).forEach((o) => {
    const hit = (photos || []).find((p) => p && p.image_url && hasTag(p, o.name));
    if (hit) out[o.name] = hit.image_url;
  });
  return out;
}

// The message for the card: one line of plain text, at most 300 characters.
function cleanMessage(raw) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MESSAGE_MAX);
}

// Orders that came through an occasion, counted by occasion. Cancelled orders are left out.
function summarize(orders, limit) {
  const counts = new Map();
  let giftOrders = 0;
  let messages = 0;
  (orders || []).forEach((o) => {
    if (!o || o.status === 'Cancelled') return;
    if (o.gift_message) messages++;
    if (!o.occasion) return;
    giftOrders++;
    counts.set(o.occasion, (counts.get(o.occasion) || 0) + 1);
  });
  const rows = Array.from(counts.entries()).map(([label, count]) => ({ label, count, percent: giftOrders ? Math.round((count / giftOrders) * 100) : 0 }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, limit || 8);
  return { rows, giftOrders, messages, max: Math.max(1, ...rows.map((r) => r.count)) };
}

// The order must never fail because of this: no occasion sent = no lookup; a lookup that fails = no occasion saved, the order still goes through.
async function pickOccasion(raw, db) {
  if (!String(raw == null ? '' : raw).trim()) return '';
  let list = [];
  try { list = await db.getOccasions(); } catch (e) { list = []; }
  return cleanOccasion(raw, list);
}

module.exports = { MESSAGE_MAX, LINE_MAX, lineFor, pickLine, cleanLine, labelFor, cleanOccasion, cleanMessage, cleanTags, hasTag, coversFor, summarize, pickOccasion };
