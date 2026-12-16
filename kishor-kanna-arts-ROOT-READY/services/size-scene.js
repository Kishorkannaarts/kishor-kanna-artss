// "How big is it?": real sizes drawn to scale on a wall above a sofa.
// Pure helpers (no database, no network). A size is drawn only when its real measurements are known:
//   - the paper sizes A0 to A6 (the international standard, e.g. A4 = 21 x 29.7 cm), or
//   - a size the owner wrote WITH a unit, like "12 x 16 in", "30 x 40 cm" or "300 x 400 mm".
// Anything else ("Custom", "Large", "12x16" with no unit) is simply not drawn, so the picture never shows a guess.

const ISO_MM = { A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148] };
const UNIT_CM = { cm: 1, mm: 0.1, in: 2.54, inch: 2.54, inches: 2.54, '"': 2.54 };
const MIN_SIDE_CM = 8;
const MAX_SIDE_CM = 250;

// The room: a wall 2.6 m wide, a sofa 1.9 m wide and 85 cm tall, and the artwork hung with its centre 145 cm from the floor
// (the height galleries use). These are typical, and the page says so.
const WALL_W = 260;
const SOFA_W = 190;
const SOFA_H = 85;
const CENTRE = 145;
const MIN_WALL_H = 200;

const num = (s) => parseFloat(String(s).replace(',', '.'));
const unitKey = (u) => String(u || '').toLowerCase();
const round1 = (n) => Math.round(n * 10) / 10;
const trim = (n) => { const r = round1(n); return Number.isInteger(r) ? String(r) : r.toFixed(1); };

// "A4" -> { w: 21, h: 29.7 } (cm, always upright: width is the shorter side). Unknown -> null.
function parseSize(label) {
  const text = String(label == null ? '' : label).trim();
  if (!text || text.length > 60) return null;
  const a = /(?:^|[^A-Za-z0-9])A([0-6])(?![A-Za-z0-9])/i.exec(text);
  if (a) { const mm = ISO_MM['A' + a[1]]; return { w: mm[0] / 10, h: mm[1] / 10 }; }
  // Two numbers with a unit: "12 x 16 in", "30x40cm", "12in x 16in", 12" x 16".
  const m = /(\d+(?:[.,]\d+)?)\s*(cm|mm|inches|inch|in|")?\s*(?:x|×|by|\*)\s*(\d+(?:[.,]\d+)?)\s*(cm|mm|inches|inch|in|")(?![A-Za-z])/i.exec(text);
  if (!m) return null;
  const u2 = unitKey(m[4]);
  if (m[2] && UNIT_CM[unitKey(m[2])] !== UNIT_CM[u2]) return null;
  const k = UNIT_CM[u2];
  if (!k) return null;
  const x = num(m[1]) * k;
  const y = num(m[3]) * k;
  if (![x, y].every(v => isFinite(v) && v >= MIN_SIDE_CM && v <= MAX_SIDE_CM)) return null;
  return { w: Math.min(x, y), h: Math.max(x, y) };
}

const cmText = (d) => trim(d.w) + ' × ' + trim(d.h) + ' cm';
const inText = (d) => trim(d.w / 2.54) + ' × ' + trim(d.h / 2.54) + ' in';

// The picture for a list of size labels. Sizes that cannot be drawn are left out (and named in `skipped`).
// Returns null when nothing can be drawn. Every position is a percentage of the wall, so it scales to any screen.
function scene(labels) {
  const seen = new Set();
  const drawn = [];
  const skipped = [];
  (Array.isArray(labels) ? labels : []).forEach((raw) => {
    const label = String(raw == null ? '' : raw).trim();
    if (!label || seen.has(label.toLowerCase())) return;
    seen.add(label.toLowerCase());
    const d = parseSize(label);
    if (d) drawn.push({ label, w: d.w, h: d.h }); else skipped.push(label);
  });
  if (!drawn.length) return null;
  drawn.sort((p, q) => (p.w * p.h) - (q.w * q.h));
  const tallest = drawn.reduce((m, d) => Math.max(m, d.h), 0);
  const wallH = Math.max(MIN_WALL_H, Math.ceil((CENTRE + tallest / 2 + 10) / 10) * 10);
  const pct = (v, of) => Math.round((v / of) * 10000) / 100;
  return {
    wall: { w: WALL_W, h: wallH, ratio: WALL_W + ' / ' + wallH },
    sofa: { w: SOFA_W, h: SOFA_H, widthPct: pct(SOFA_W, WALL_W), leftPct: pct((WALL_W - SOFA_W) / 2, WALL_W), heightPct: pct(SOFA_H, wallH) },
    items: drawn.map(d => ({
      label: d.label, w: round1(d.w), h: round1(d.h), cm: cmText(d), inch: inText(d),
      widthPct: pct(d.w, WALL_W), heightPct: pct(d.h, wallH), leftPct: pct((WALL_W - d.w) / 2, WALL_W), bottomPct: pct(CENTRE - d.h / 2, wallH)
    })),
    skipped
  };
}

module.exports = { parseSize, scene, cmText, inText, ISO_MM, WALL_W, SOFA_W, SOFA_H, CENTRE };
