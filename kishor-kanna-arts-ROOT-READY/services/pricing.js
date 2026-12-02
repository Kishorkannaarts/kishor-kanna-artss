// Pricing configuration (frame, people multipliers, custom/express fees, worldwide
// delivery zones). Stored as one JSON setting so the admin can edit everything from
// Admin > Delivery & Extra Charges. The calculator itself is public/js/pricing-core.js.
const db = require('../db');
const core = require('../public/js/pricing-core');
const { COUNTRIES, canonicalCountry } = require('./countries');

// STARTING VALUES ONLY — the admin should review these on first login.
// (The old hard-coded Wooden/Premium frame prices and flat delivery charge are gone.)
const DEFAULT_CONFIG = {
  frame: { enabled: true, price: 499 },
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

function money(v, fallback) {
  const n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
  return isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

// Turns whatever is stored (or submitted) into a clean, complete config.
function normalizeConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_CONFIG;
  const cfg = {
    frame: { enabled: r.frame && r.frame.enabled !== undefined ? !!r.frame.enabled : d.frame.enabled, price: money(r.frame && r.frame.price, d.frame.price) },
    subjects: {},
    customFee: money(r.customFee, d.customFee),
    expressFee: money(r.expressFee, d.expressFee),
    zones: [],
    rest: { name: String((r.rest && r.rest.name) || d.rest.name).trim().slice(0, 80) || d.rest.name, charge: money(r.rest && r.rest.charge, d.rest.charge) }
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
    cfg.zones.push({ name, charge: money(z.charge, 0), countries });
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
  cfg.zones.forEach(z => z.countries.forEach(c => { countryMap[c.toLowerCase()] = { zone: z.name, charge: z.charge }; }));
  return {
    frame: cfg.frame, subjects: cfg.subjects, customFee: cfg.customFee, expressFee: cfg.expressFee,
    countryMap, rest: { zone: cfg.rest.name, charge: cfg.rest.charge }
  };
}

// Server-side price for an order: looks up the art-type service itself, so
// nothing the browser sends (price, frame cost, shipping) is ever trusted.
function quote({ services, artType, size, originalPrice, basePriceOverride, subjects, frame, customRequirements, express, country, discountPercent }, cfg) {
  const isOriginal = originalPrice !== undefined && originalPrice !== null;
  // basePriceOverride: a commission artwork's own price for its own size (people/frame/etc. still apply).
  const hasOverride = !isOriginal && basePriceOverride !== undefined && basePriceOverride !== null && core.num(basePriceOverride) > 0;
  const basePrice = isOriginal ? core.num(originalPrice) : hasOverride ? core.num(basePriceOverride) : core.servicePrice(core.findService(services, artType), size);
  return core.calculate({ basePrice, isOriginal, subjects, frame, customRequirements, express, country, discountPercent }, publicConfig(cfg));
}

// Art types that have no price set yet (shown as a warning in admin).
function unpricedArtTypes(artTypes, sizes, services) {
  return artTypes.filter(t => {
    const s = core.findService(services, t);
    if (!s) return true;
    return !sizes.some(sz => String(sz).toLowerCase() !== 'custom' && core.servicePrice(s, sz) > 0);
  });
}

module.exports = { DEFAULT_CONFIG, normalizeConfig, getConfig, saveConfig, publicConfig, quote, unpricedArtTypes, COUNTRIES, core };
