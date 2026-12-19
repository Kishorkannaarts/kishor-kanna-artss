// Pricing configuration (frame, people multipliers, custom/express fees, worldwide
// delivery zones). Stored as one JSON setting so the admin can edit everything from
// Admin > Delivery & Extra Charges. The calculator itself is public/js/pricing-core.js.
const db = require('../db');
const core = require('../public/js/pricing-core');
const { COUNTRIES, canonicalCountry } = require('./countries');

// STARTING VALUES ONLY — the admin should review these on first login.
// (The old hard-coded Wooden/Premium frame prices and flat delivery charge are gone.)
const DEFAULT_CONFIG = {
  // price: one price for every size. prices: the frame's price for a size that has its own ({ A4: 250, A3: 350, A2: 700 }). included: the prices in the
  // price list already contain the frame (set when the owner switches to their own price list: services/price-list.js).
  frame: { enabled: true, price: 499, prices: {}, included: false },
  subjects: { '1': 1, '2': 1.35, '3': 1.65 },
  customFee: 0,
  expressFee: 499,
  zones: [
    { name: 'India', charge: 150, countries: ['India'] },
    { name: 'South Asia, Middle East & South-East Asia', charge: 900, countries: ['Bangladesh', 'Bhutan', 'Nepal', 'Sri Lanka', 'Pakistan', 'Maldives', 'Singapore', 'Malaysia', 'Thailand', 'Indonesia', 'Philippines', 'Vietnam', 'United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Oman', 'Bahrain'] },
    { name: 'Europe, North America & Oceania', charge: 1500, countries: ['United Kingdom', 'Ireland', 'Germany', 'France', 'Italy', 'Spain', 'Netherlands', 'Belgium', 'Switzerland', 'Austria', 'Sweden', 'Norway', 'Denmark', 'United States', 'Canada', 'Australia', 'New Zealand'] }
  ],
  rest: { name: 'Rest of the world', charge: 2000 }
};

const SETTING_KEY = 'pricing_config';

// How many days delivery takes in a zone is optional, so every page can leave it out when the owner has not set it.
const MAX_DELIVERY_DAYS = 90;

// A number of days as it was typed in Admin: a whole number from 1 to 90, or 0 when it is not one (empty, a word, a decimal, a list).
function dayCount(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? parseInt(v, 10) : NaN);
  return Number.isInteger(n) && n >= 1 && n <= MAX_DELIVERY_DAYS ? n : 0;
}

// The "from" and "to" days of a zone, cleaned: one number alone means the same for both, the smaller comes first, and nothing usable means
// the zone has no delivery time at all (the two keys are then simply absent, so a zone without one looks exactly as it always did).
function cleanDays(min, max) {
  let a = dayCount(min), b = dayCount(max);
  if (!a && !b) return {};
  if (!a) a = b;
  if (!b) b = a;
  return a <= b ? { minDays: a, maxDays: b } : { minDays: b, maxDays: a };
}

// "2\u20134 days", "3 days", "1 day": a zone's delivery time in words, or '' when it has none. Every page that shows delivery time uses this one.
function daysText(min, max) {
  if (!min || !max) return '';
  if (min === max) return min + (min === 1 ? ' day' : ' days');
  return min + '\u2013' + max + ' days';
}

function money(v, fallback) {
  const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
  return isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

// The frame's price for each size that has its own, cleaned: { A4: 250 }. A size with nothing typed, a word, or a negative number is left out.
// 0 is a real price (a free frame in that size). At most 30 sizes, each name at most 40 characters.
function cleanFramePrices(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).slice(0, 30).forEach((size) => {
    const name = String(size).trim().slice(0, 40);
    const v = raw[size];
    if (!name || v === '' || v === null || v === undefined) return;
    const n = parseFloat(String(v).replace(/[^0-9.]/g, ''));
    if (String(v).trim().startsWith('-') || !isFinite(n) || n < 0) return;
    out[name] = Math.round(n);
  });
  return out;
}

// Turns whatever is stored (or submitted) into a clean, complete config.
function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_CONFIG;
  const cfg = {
    frame: {
      enabled: r.frame && r.frame.enabled !== undefined ? !!r.frame.enabled : d.frame.enabled,
      price: money(r.frame && r.frame.price, d.frame.price),
      prices: cleanFramePrices(r.frame && r.frame.prices),
      included: !!(r.frame && r.frame.included)
    },
    subjects: {},
    customFee: money(r.customFee, d.customFee),
    expressFee: money(r.expressFee, d.expressFee),
    zones: [],
    rest: Object.assign({ name: String((r.rest && r.rest.name) || d.rest.name).trim().slice(0, 80) || d.rest.name, charge: money(r.rest && r.rest.charge, d.rest.charge) }, cleanDays(r.rest && r.rest.minDays, r.rest && r.rest.maxDays))
  };
  ['1', '2', '3'].forEach(k => {
    const m = parseFloat(r.subjects && r.subjects[k]);
    cfg.subjects[k] = k === '1' ? 1 : (isFinite(m) && m >= 1 && m <= 10 ? Math.round(m * 100) / 100 : d.subjects[k]);
  });
  const zones = Array.isArray(r.zones) ? r.zones : d.zones;
  const seen = new Set();
  zones.slice(0, 30).forEach(z => {
    if (!z) return;
    const name = String(z.name || '').trim().slice(0, 80);
    if (!name) return;
    const list = Array.isArray(z.countries) ? z.countries : String(z.countries || '').split(/[,\n]/);
    const countries = [];
    list.forEach(c => {
      const canon = canonicalCountry(c);
      // A country can live in only one zone — first zone wins.
      if (canon && !seen.has(canon)) { seen.add(canon); countries.push(canon); }
    });
    cfg.zones.push(Object.assign({ name, charge: money(z.charge, 0), countries }, cleanDays(z.minDays, z.maxDays)));
  });
  return cfg;
}

async function getConfig() {
  const settings = await db.getAllSettings();
  let raw = null;
  if (settings[SETTING_KEY]) { try { raw = JSON.parse(settings[SETTING_KEY]); } catch (e) { raw = null; } }
  return normalizeConfig(raw);
}

async function saveConfig(cfg) {
  const clean = normalizeConfig(cfg);
  await db.setSetting(SETTING_KEY, JSON.stringify(clean));
  return clean;
}

// The slim version sent to the browser: a lookup table instead of zone lists.
function publicConfig(cfg) {
  const countryMap = {};
  cfg.zones.forEach(z => {
    const days = daysText(z.minDays, z.maxDays);
    z.countries.forEach(c => { countryMap[c.toLowerCase()] = Object.assign({ zone: z.name, charge: z.charge }, days ? { days } : {}); });
  });
  const restDays = daysText(cfg.rest.minDays, cfg.rest.maxDays);
  return {
    frame: cfg.frame, subjects: cfg.subjects, customFee: cfg.customFee, expressFee: cfg.expressFee,
    countryMap, rest: Object.assign({ zone: cfg.rest.name, charge: cfg.rest.charge }, restDays ? { days: restDays } : {})
  };
}

// Every group that has a delivery time, for a page that lists them (the shipping policy): [{ name: 'India', days: '2\u20134 days' }, ...] in the order of
// Admin > Delivery & Extra Charges, "rest of the world" last. A group with no countries is left out (nobody is in it).
function deliveryTimes(cfg) {
  const out = [];
  cfg.zones.forEach(z => {
    const days = daysText(z.minDays, z.maxDays);
    if (z.countries.length && days) out.push({ name: z.name, days });
  });
  const restDays = daysText(cfg.rest.minDays, cfg.rest.maxDays);
  if (restDays) out.push({ name: cfg.rest.name, days: restDays });
  return out;
}

// The delivery days of the group a country is in, as numbers: { minDays, maxDays }, or null when that group has no delivery time (or no country was
// given). The group is found the way the order form finds it (a country listed in a zone, otherwise "rest of the world"; capitals and spaces do not
// matter), so the arrival date shown after a parcel ships always agrees with the delivery time the customer saw when ordering.
function deliveryRange(cfg, country) {
  const c = String(country == null ? '' : country).trim().toLowerCase();
  if (!c || !cfg || !Array.isArray(cfg.zones) || !cfg.rest) return null;
  const group = cfg.zones.find(z => z.countries.some(x => x.toLowerCase() === c)) || cfg.rest;
  return group.minDays ? { minDays: group.minDays, maxDays: group.maxDays } : null;
}

// Server-side price for an order: looks up the art-type service itself, so
// nothing the browser sends (price, frame cost, shipping) is ever trusted.
function quote({ services, artType, size, originalPrice, basePriceOverride, subjects, frame, customRequirements, express, country, discountPercent }, cfg) {
  const isOriginal = originalPrice !== undefined && originalPrice !== null;
  // basePriceOverride: a commission artwork's own price for its own size (people/frame/etc. still apply).
  const hasOverride = !isOriginal && basePriceOverride !== undefined && basePriceOverride !== null && core.num(basePriceOverride) > 0;
  const service = core.findService(services, artType);
  const basePrice = isOriginal ? core.num(originalPrice) : hasOverride ? core.num(basePriceOverride) : core.servicePrice(service, size);
  return core.calculate({ service, size, basePrice, isOriginal, subjects, frame, customRequirements, express, country, discountPercent }, publicConfig(cfg));
}

// Is this number of people one the customer can order for this art type and size? (For a style with an exact price list: only the numbers that
// have a price in that size. Otherwise: the numbers the multipliers in Admin > Delivery & Extra Charges allow.)
function peopleAllowed({ services, artType, size, people }, cfg) {
  return core.peopleOffered(core.findService(services, artType), size, publicConfig(cfg)).indexOf(String(people)) !== -1;
}

// Art types that have no price set yet (shown as a warning in admin).
function unpricedArtTypes(artTypes, sizes, services) {
  return artTypes.filter(t => {
    const s = core.findService(services, t);
    if (!s) return true;
    if (core.fromPrice(s) > 0) return false; // quoted, not priced (Acrylic, Canvas): a "from" price is shown and the customer is sent a quotation
    return !sizes.some(sz => String(sz).toLowerCase() !== 'custom' && core.servicePrice(s, sz) > 0);
  });
}

module.exports = { DEFAULT_CONFIG, normalizeConfig, cleanFramePrices, getConfig, saveConfig, publicConfig, daysText, deliveryTimes, deliveryRange, quote, peopleAllowed, unpricedArtTypes, COUNTRIES, core };
