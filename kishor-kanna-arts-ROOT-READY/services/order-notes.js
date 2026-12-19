// Private notes on orders: a few words that only the owner can see ("wants it before Diwali", "call after 6 pm", "fragile frame").
//
// A note is kept in its OWN collection (order_notes), never on the order record itself. The order record is what the Track Order page, the e-mails,
// the invoice, the parcel label and the WhatsApp messages are made from, so a note cannot reach any of them by accident: nothing but the admin Orders
// page ever asks for order_notes. (Tested in tests/order-notes.test.js, including that no customer page or print mentions it.)
const MAX_LENGTH = 1000;

// What was typed, made safe to keep: text only, line breaks kept, no hidden control characters, no blank lines piling up, no spaces at the ends.
function tidy(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\n{3,}/g, '\n\n').trim();
}
// The note as it will be kept: tidy, and at most MAX_LENGTH characters.
const clean = (v) => tidy(v).slice(0, MAX_LENGTH).trim();

const getMdb = async (mdb) => mdb || require('../db').getDB();
const idOf = (v) => (v == null ? '' : String(v));

// Saves the note for an order; an empty note removes it. Returns { ok, cleared, length, cut } (cut: the end was left off because it was too long).
// When no text was sent at all (not even an empty box) nothing is touched, so a broken request can never wipe a note.
async function save(orderId, text, opts) {
  const id = idOf(orderId);
  if (!id) return { ok: false, reason: 'NO_ORDER' };
  if (typeof text !== 'string') return { ok: false, reason: 'NO_TEXT' };
  const col = (await getMdb(opts && opts.mdb)).collection('order_notes');
  const full = tidy(text), note = clean(text);
  if (!note) { await col.deleteOne({ _id: id }); return { ok: true, cleared: true, length: 0, cut: false }; }
  const at = new Date(opts && Number.isFinite(opts.now) ? opts.now : Date.now()).toISOString();
  try {
    await col.insertOne({ _id: id, order_id: id, note, created_at: at, updated_at: at });
  } catch (e) {
    if (!(e && e.code === 11000)) throw e;                         // the order already had a note: replace it
    await col.updateOne({ _id: id }, { $set: { note, updated_at: at } });
  }
  return { ok: true, cleared: false, length: note.length, cut: full.length > MAX_LENGTH };
}

// The notes for a list of orders, in one question to the database: { orderId: { note, updated_at } } (orders without a note are left out).
async function forOrders(ids, opts) {
  const list = Array.from(new Set((Array.isArray(ids) ? ids : []).map(idOf).filter(Boolean)));
  if (!list.length) return {};
  const rows = await (await getMdb(opts && opts.mdb)).collection('order_notes').find({ _id: { $in: list } }).toArray();
  const out = {};
  (rows || []).forEach((r) => { if (r && typeof r.note === 'string' && r.note) out[idOf(r._id)] = { note: r.note, updated_at: r.updated_at || '' }; });
  return out;
}

// Where to go after saving: the Orders page exactly as it was (same search, status, month, Dashboard card, sort and page), at the order that was changed.
// Only known words are carried back, so nothing typed into the form can send the admin anywhere else.
// o: { statuses (the real status names), cards (the real Dashboard card names, as an object), code (the order number), notice, warn }
function listUrl(body, o) {
  const b = body && typeof body === 'object' ? body : {};
  const opt = o || {};
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const p = new URLSearchParams();
  const q = text(b.q, 100); if (q) p.set('q', q);
  const status = text(b.status, 60); if (status && Array.isArray(opt.statuses) && opt.statuses.indexOf(status) !== -1) p.set('status', status);
  const show = text(b.show, 40); if (show && opt.cards && Object.prototype.hasOwnProperty.call(opt.cards, show)) p.set('show', show);
  const month = text(b.month, 7); if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) p.set('month', month);
  if (b.sort === 'oldest') p.set('sort', 'oldest');
  const page = Number.parseInt(text(b.page, 6), 10); if (page > 1 && page <= 9999) p.set('page', String(page));
  if (opt.notice) p.set('notice', String(opt.notice).slice(0, 200));
  if (opt.warn) p.set('warn', '1');
  const qs = p.toString();
  return '/admin/orders' + (qs ? '?' + qs : '') + (/^[A-Za-z0-9-]{1,40}$/.test(String(opt.code || '')) ? '#o-' + opt.code : '');
}

module.exports = { MAX_LENGTH, tidy, clean, save, forOrders, listUrl };
