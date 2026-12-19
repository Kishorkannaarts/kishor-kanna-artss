// The owner's own price list (the WhatsApp price list of 17 December): frame price by size, and the price of each art style by size and by the number
// of people. It is kept here as plain numbers, shown on one Admin page (Admin > Services > "Your new price list") and switched on with ONE button, so
// nothing about the live prices changes by surprise when the new site files are uploaded.
//
// Every price in the list INCLUDES the frame ("A4 size with frame single person 1500"). The site works out "Without frame" by taking that size's frame
// price off (A4 250, A3 350, A2 700). The price list on the site then holds exactly the numbers in the owner's list, so every page that shows a price
// (shop cards, art style pages, the Prices page, the order form) shows the owner's numbers.
//
// What the button does (apply):
//   1. keeps a copy of everything it is about to change (so "Go back to my old prices" puts it all back),
//   2. saves the frame price by size and tells the calculator that the list prices include the frame,
//   3. writes the listed prices and the prices for 2, 3 and 4 people, and the notes (Blood Art),
//   4. turns Acrylic and Canvas into "from 3000, we send a quotation within 24 hours",
//   5. turns any OTHER price already in the list into its "with frame" price (old price + the frame), so a customer who ordered with a frame pays
//      what they would have paid before.
//
// plan() only reads and works out; apply() and undo() are the only ones that write.
const core = require('../public/js/pricing-core');

const FRAME = { A4: 250, A3: 350, A2: 700 };

// What every price in "Graphite and charcoal" is, by size and number of people (the owner: "Graphite and charcoal same prices").
const GRAPHITE_CHARCOAL = {
  A4: { 1: 1500 },
  A3: { 1: 2500, 2: 3200 },
  A2: { 1: 4600, 2: 5400, 3: 6200, 4: 6800 }
};

const BLOOD_NOTE = [
  'Prices include: blood sample collection at the clinic, a 30-second making video, a frame and gift wrapping.',
  'Delivery time: 4 to 5 days.',
  'Clinic timings: Morning 9:00 AM \u2013 1:00 PM, Evening 6:00 PM \u2013 8:00 PM.',
  'We use only real blood \u2013 no artificial colours.'
].join('\n');

// The first style whose test matches an art type's name wins, so "Graphite Pencil Art" and "Graphite and Charcoal" both find the right prices.
const STYLES = [
  { id: 'blood', label: 'Blood Art', test: /blood/i, prices: { A4: { 1: 2500 }, A3: { 1: 3500, 2: 4200 }, A2: { 1: 4500, 2: 6000, 3: 6700, 4: 7500 } }, note: BLOOD_NOTE },
  { id: 'watercolour', label: 'Watercolour', test: /water\s*-?\s*colou?r/i, prices: { A4: { 1: 2200 }, A3: { 1: 4000, 2: 5200 }, A2: { 1: 5200, 2: 6200, 3: 7200, 4: 8000 } } },
  { id: 'graphite', label: 'Graphite', test: /graphite|pencil/i, prices: GRAPHITE_CHARCOAL },
  { id: 'charcoal', label: 'Charcoal', test: /charcoal/i, prices: GRAPHITE_CHARCOAL },
  { id: 'quote', label: 'Acrylic and Canvas', test: /acrylic|canvas/i, from: 3000 }
];

const SETTING_BACKUP = 'price_list_backup';
const SETTING_APPLIED = 'price_list_applied_at';
const LEGACY = ['price_a5', 'price_a4', 'price_a3', 'price_a2', 'price_custom'];

const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
const byLow = (obj, size) => {
  if (!obj) return undefined;
  const k = Object.keys(obj).find((x) => low(x) === low(size));
  return k === undefined ? undefined : obj[k];
};

function styleFor(artType) {
  return STYLES.find((s) => s.test.test(String(artType || ''))) || null;
}

// What would change. services: the price list as the shop reads it (getAllServices). cfg: the current settings (pricing.getConfig).
function plan({ artTypes, sizes, services, cfg }) {
  const included = !!(cfg && cfg.frame && cfg.frame.included);
  const flat = cfg && cfg.frame ? cfg.frame.price : 0;
  const future = { frame: { enabled: true, price: flat, prices: Object.assign({}, cfg && cfg.frame && cfg.frame.prices, FRAME), included: true } };
  const list = (Array.isArray(artTypes) ? artTypes : []).map((artType) => {
    const style = styleFor(artType);
    const service = core.findService(services, artType);
    const rows = (Array.isArray(sizes) ? sizes : []).map((size) => {
      const before = core.servicePrice(service, size);
      const people = {};
      let after = 0, listed = false;
      if (style && style.prices) {
        const row = byLow(style.prices, size);
        if (row) {
          listed = true;
          after = row[1];
          Object.keys(row).forEach((n) => { if (n !== '1') people[n] = row[n]; });
        }
      }
      if (!listed && !(style && style.from)) after = before > 0 ? (included ? before : before + core.frameFor(future, size)) : 0;
      return { size, before, after, people, listed };
    });
    const anything = rows.some((r) => r.before > 0 || r.after > 0);
    const kind = style && style.from ? 'quote' : (style && style.prices ? 'list' : (anything ? 'convert' : 'skip'));
    return {
      artType, kind, style: style ? style.id : null, label: style ? style.label : '',
      rows, from: style && style.from ? style.from : 0, note: style && style.note ? style.note : '',
      hasService: !!service
    };
  });
  return { included, frame: FRAME, frameFlat: flat, styles: list };
}

// The fields saved on a price-list entry for this plan row.
function fieldsFor(p) {
  const prices = {}, people = {};
  if (p.kind !== 'quote') {
    p.rows.forEach((r) => {
      if (r.after > 0) prices[r.size] = String(r.after);
      if (r.listed && Object.keys(r.people).length) people[r.size] = Object.assign({}, r.people);
    });
  }
  const f = { prices, people_prices: p.kind === 'list' ? people : {}, from_price: p.kind === 'quote' ? p.from : '' };
  LEGACY.forEach((k) => { f[k] = ''; }); // the price list is read from "prices"; an old per-size field must not bring a price back
  if (p.note) f.style_note = p.note;
  return f;
}

// What an entry holds now, in the same fields, so it can be put back.
function currentFields(service) {
  const f = { prices: Object.assign({}, service.prices || {}), people_prices: service.people_prices || {}, from_price: service.from_price == null ? '' : service.from_price };
  LEGACY.forEach((k) => { f[k] = service[k] == null ? '' : service[k]; });
  f.style_note = service.style_note == null ? '' : service.style_note;
  return f;
}

// Switch to the owner's price list. Returns { styles: n changed, inserted: n added }.
async function apply({ db, pricing, getServices, artTypes, sizes }) {
  const [services, cfg, settings] = await Promise.all([getServices(), pricing.getConfig(), db.getAllSettings()]);
  const p = plan({ artTypes, sizes, services, cfg });
  // The first time only: keep the old prices. Pressing the button again must not replace that copy with the new prices.
  const keep = !(cfg.frame.included && settings[SETTING_BACKUP]);
  const backup = { at: new Date().toISOString(), config: settings.pricing_config || null, services: [], inserted: [] };
  let changed = 0;
  for (const row of p.styles) {
    if (row.kind === 'skip') continue;
    const fields = fieldsFor(row);
    const service = core.findService(services, row.artType);
    if (service) {
      for (const id of (service.duplicate_ids || [service.id])) {
        // The copy is each entry as it is saved (not the merged one the shop reads), so going back restores every entry exactly.
        if (keep) backup.services.push({ id, fields: currentFields((await db.findById('services', id)) || service) });
        await db.updateById('services', id, fields);
      }
    } else if (row.kind === 'list' || row.kind === 'quote') {
      const made = await db.insertOne('services', Object.assign({ title: row.artType, description: '', image: null }, fields));
      if (keep && made && made.id) backup.inserted.push(String(made.id));
    }
    changed += 1;
  }
  await pricing.saveConfig(Object.assign({}, cfg, { frame: Object.assign({}, cfg.frame, { prices: Object.assign({}, cfg.frame.prices, FRAME), included: true }) }));
  if (keep) await db.setSetting(SETTING_BACKUP, JSON.stringify(backup));
  await db.setSetting(SETTING_APPLIED, new Date().toISOString());
  return { styles: changed, inserted: backup.inserted.length };
}

// Go back to the prices as they were before the button was pressed. Returns false when there is nothing to go back to.
async function undo({ db }) {
  const settings = await db.getAllSettings();
  let backup = null;
  try { backup = settings[SETTING_BACKUP] ? JSON.parse(settings[SETTING_BACKUP]) : null; } catch (e) { backup = null; }
  if (!backup || !Array.isArray(backup.services)) return false;
  for (const s of backup.services) await db.updateById('services', s.id, s.fields);
  for (const id of (backup.inserted || [])) await db.deleteById('services', id);
  await db.setSetting('pricing_config', backup.config || '');
  await db.setSetting(SETTING_BACKUP, '');
  await db.setSetting(SETTING_APPLIED, '');
  return true;
}

// A note shown to customers about one art style (what the price includes, delivery, clinic timings): plain lines of text.
// At most 8 lines of 240 characters. Empty lines and control characters are dropped, so a note can never carry markup that is run.
function cleanNote(v) {
  if (typeof v !== 'string') return '';
  return noteLines(v).join('\n');
}
function noteLines(v) {
  if (typeof v !== 'string') return [];
  return v.replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240))
    .filter(Boolean).slice(0, 8);
}

function status(settings) {
  const s = settings || {};
  return { appliedAt: s[SETTING_APPLIED] || '', canUndo: !!s[SETTING_BACKUP] };
}

module.exports = { FRAME, STYLES, BLOOD_NOTE, SETTING_BACKUP, SETTING_APPLIED, styleFor, plan, fieldsFor, apply, undo, status, cleanNote, noteLines };
