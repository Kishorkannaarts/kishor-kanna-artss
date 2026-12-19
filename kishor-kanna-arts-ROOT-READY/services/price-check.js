// Admin > Price check: looks at the live price list and says, in plain words, whether every page can show the same price.
//
// Every page of the website reads ONE price list (services/helpers.js getAllServices -> public/js/pricing-core.js), so two pages can never
// disagree about the price of Blood Art A4. What can still go wrong is the DATA in that list, and a price typed where no list can change it:
//   - a style saved twice with two different prices (A4 = 20 in one copy and 3000 in the other)
//   - a price that looks like a typing mistake (A4 = 20), a bigger size cheaper than a smaller one, more people cheaper than fewer
//   - a style or a size nobody can order (no price, or a price for a size that is not in the list of sizes)
//   - a price typed inside a text (an FAQ, a blog post, an offer): no list can change that one, so it can go out of date
// This module only READS. It never changes anything. Pass it what the admin pages already load:
//   raw       the saved price list rows exactly as stored, newest first (db.find('services')): shows a style saved twice
//   services  the same list as the website reads it (getAllServices): one entry for each style
//   artTypes, sizes   the lists from Admin > Categories & Sizes     cfg   the settings (pricing.getConfig)
//   artworks, cards   the artworks and the home page style cards: only to say which old typed prices are no longer used
//   texts     [{ where, label, href, text }]: the texts to look in for a typed price
'use strict';

const pricing = require('./pricing');
const core = pricing.core;
const priceGuide = require('./price-guide');
const { inr } = require('./money');

// A price below this is almost always a typing mistake (a portrait costs more than a hundred rupees).
const TOO_LOW = 100;

const key = (s) => String(s == null ? '' : s).trim().toLowerCase();
const slug = (s) => key(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const whole = (v) => Math.round(core.num(v));
function uniq(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(String).filter((name) => {
    const k = key(name);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

// A0 is the biggest paper, A6 the smallest: a bigger number is a smaller size. A name that is not an A size ("Custom") has none to compare.
function area(size) {
  const m = /^a\s*([0-9])$/i.exec(String(size).trim());
  return m ? 10 - Number(m[1]) : null;
}

// The amounts written inside a text: "₹2,500", "Rs. 2500", "INR 2,500", "2500/-", "2,500 rupees". Letters in front of "Rs" (as in "hrs") do not count.
function amountsIn(text) {
  const out = [];
  const re = /(?:₹|\b(?:Rs|INR))\.?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:\/-|rupees\b)/gi;
  let m;
  while ((m = re.exec(String(text == null ? '' : text)))) {
    const value = Math.round(parseFloat((m[1] || m[2]).replace(/,/g, '')));
    if (isFinite(value) && value > 0) out.push({ raw: m[0].trim(), value });
  }
  return out;
}

// The prices of the people table in a canonical form, so two copies can be compared (only prices above 0 count, sizes in any case).
function peopleCanon(table) {
  if (!table || typeof table !== 'object') return '';
  const rows = Object.keys(table).map((size) => {
    const row = table[size] && typeof table[size] === 'object' ? table[size] : {};
    const cells = Object.keys(row).filter((n) => whole(row[n]) > 0).sort((a, b) => a - b).map((n) => n + '=' + whole(row[n]));
    return cells.length ? key(size) + ':' + cells.join(',') : '';
  }).filter(Boolean).sort();
  return rows.join('|');
}

// Every amount in the price list that a text may mention without being wrong: each price, each price with or without a frame, the prices for
// more people, the "from" prices, the frame, the extras and delivery.
function knownAmounts({ g, services, styleList, sizeList, pub }) {
  const known = new Set();
  const add = (n) => { const v = whole(n); if (v > 0) known.add(v); };
  g.styles.forEach((st) => st.prices.forEach(add));
  g.peopleTables.forEach((pt) => pt.lines.forEach((ln) => ln.prices.forEach((p) => add(p.price))));
  g.quoted.forEach((q) => add(q.from));
  g.delivery.forEach((z) => add(z.charge));
  add(g.rest && g.rest.charge); add(g.customFee); add(g.expressFee);
  if (g.frame) { add(g.frame.price); (g.frame.bySize || []).forEach((f) => add(f.price)); }
  styleList.forEach((name) => {
    const svc = core.findService(services, name);
    sizeList.forEach((size) => {
      const p = whole(core.servicePrice(svc, size));
      const fp = core.frameFor(pub, size);
      if (p > 0 && fp > 0) { add(p - fp); add(p + fp); }
    });
  });
  return known;
}

// The texts to look in for a typed price, from what the admin pages already load. Passwords, keys and tokens in the settings are never looked at.
const SECRET = /secret|token|password|passwd|pass$|api[_-]?key|smtp|webhook|salt|hash|credential|private|otp/i;
const nice = (k) => { const t = String(k).replace(/[_-]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
function collectTexts({ faqs, posts, offers, blocks, cards, services, settings } = {}) {
  const out = [];
  const list = (v) => (Array.isArray(v) ? v : []);
  const put = (where, label, href, parts) => { const text = parts.filter((x) => x != null && x !== '').map(String).join(' \n '); if (text) out.push({ where, label: String(label || ''), href, text }); };
  list(faqs).forEach((f) => put('FAQ', f.question, '/admin/faqs', [f.question, f.answer]));
  list(posts).forEach((p) => put('Blog post', p.title, '/admin/blog', [p.title, p.excerpt, p.content]));
  list(offers).forEach((o) => put('Offer', o.title, '/admin/offers', [o.title, o.message]));
  list(blocks).forEach((b) => put('Homepage block', b.title, '/admin/blocks', [b.title, b.text]));
  list(cards).forEach((c) => put('Home page style card', c.art_type, '/admin/taxonomy', [c.description]));
  list(services).forEach((s) => put('Note in Pricing', s.title, '/admin/services', [s.description, s.style_note]));
  const st = settings && typeof settings === 'object' ? settings : {};
  Object.keys(st).forEach((k) => {
    if (SECRET.test(k)) return;
    const v = st[k];
    const text = typeof v === 'string' ? v : (v && typeof v === 'object' ? JSON.stringify(v) : '');
    if (text && text.length <= 30000) put('Setting', nice(k), '', [text]);
  });
  return out;
}

function check(input) {
  const inp = input || {};
  const rows = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);   // an odd entry is skipped, never an error: this page must always open
  const raw = rows(inp.raw);
  const services = rows(inp.services);
  const styleList = uniq(inp.artTypes);
  const sizeList = uniq(inp.sizes);
  const cfg = inp.cfg || pricing.normalizeConfig({});
  const pub = pricing.publicConfig(cfg);
  const included = !!(cfg.frame && cfg.frame.included);
  const problems = [];
  const add = (level, code, title, lines, fix, href, go) => problems.push({ level, code, title, lines: lines || [], fix: fix || '', href: href || '', go: go || '' });
  const price = (svc, size) => whole(core.servicePrice(svc, size));

  // ---- 1. A style saved more than once ----
  const groups = new Map();
  raw.forEach((row) => {
    const k = key(row && row.title);
    if (!k) return;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  });
  groups.forEach((rows, k) => {
    if (rows.length < 2) return;
    const name = String(rows[0].title).trim();
    const merged = core.findService(services, name);
    const extraSizes = [];
    rows.forEach((r) => Object.keys(r.prices || {}).forEach((sz) => extraSizes.push(sz)));
    const lines = [];
    uniq(sizeList.concat(extraSizes, ['A5', 'A4', 'A3', 'A2', 'Custom'])).forEach((size) => {
      const seen = Array.from(new Set(rows.map((r) => price(r, size)).filter((v) => v > 0)));
      if (seen.length > 1) lines.push(`${size} is ${seen.length === 2 ? seen.map(inr).join(' in one copy and ') + ' in another' : seen.length + ' different prices (' + seen.map(inr).join(', ') + ')'}. The website uses ${inr(price(merged, size))}.`);
    });
    if (lines.length) add('fix', 'copies', `${name} is saved ${rows.length} times with different prices`, lines,
      'Open Pricing, check that each box shows the price you want, and press "Save all prices". That puts the same price in every copy.', '/admin/services', 'Open Pricing');
    const tables = Array.from(new Set(rows.map((r) => peopleCanon(r.people_prices)).filter(Boolean)));
    if (included && tables.length > 1) add('fix', 'copies-people', `${name} is saved ${rows.length} times with different prices for 2, 3 and 4 people`,
      ['The website uses the newest copy.'], 'Open Pricing, check the prices for more people and press "Save prices for more people".', '/admin/services#people-prices', 'Open Pricing');
    const froms = Array.from(new Set(rows.map((r) => whole(r.from_price)).filter((v) => v > 0)));
    if (froms.length > 1) add('fix', 'copies-from', `${name} is saved ${rows.length} times with different "from" prices`,
      [`${froms.map(inr).join(' and ')}. The website uses ${inr(core.fromPrice(merged))}.`], 'Open Pricing, check the "from" price and press "Save notes and from prices".', '/admin/services#style-details', 'Open Pricing');
    if (!lines.length && (!included || tables.length <= 1) && froms.length <= 1) add('note', 'copies-same', `${name} is saved ${rows.length} times`,
      ['The prices are the same, so nothing is wrong. Pressing "Save all prices" in Pricing tidies it up.'], '', '/admin/services', 'Open Pricing');
  });

  // ---- 2. Prices that look wrong, style by style ----
  styleList.forEach((name) => {
    const svc = core.findService(services, name);
    if (!svc) return;
    const priced = sizeList.map((size) => ({ size, price: price(svc, size) })).filter((x) => x.price > 0);
    priced.filter((x) => x.price < TOO_LOW).forEach((x) => add('fix', 'too-low', `${name} ${x.size} is only ${inr(x.price)}`,
      ['That looks like a typing mistake.'], 'Open Pricing and type the right price.', '/admin/services', 'Open Pricing'));
    // A bigger paper size should not cost less than the next smaller one.
    const ranked = priced.filter((x) => area(x.size) !== null).sort((a, b) => area(a.size) - area(b.size));
    for (let i = 1; i < ranked.length; i++) {
      if (ranked[i].price < ranked[i - 1].price) add('fix', 'size-order', `${name}: ${ranked[i].size} costs less than ${ranked[i - 1].size}`,
        [`${ranked[i].size} is ${inr(ranked[i].price)} but the smaller ${ranked[i - 1].size} is ${inr(ranked[i - 1].price)}.`],
        'Check both prices in Pricing. One of them may have a wrong number.', '/admin/services', 'Open Pricing');
    }
    // More people should not cost less than fewer (only for a style with an exact price for each number of people).
    if (core.tableMode(svc, pub)) {
      sizeList.forEach((size) => {
        const offered = core.peopleOffered(svc, size, pub);
        const costs = offered.map((n) => ({ n, price: n === '1' ? price(svc, size) : core.peoplePrice(svc, size, n) }));
        costs.filter((c) => c.n !== '1' && c.price > 0 && c.price < TOO_LOW).forEach((c) => add('fix', 'too-low', `${name} ${size} for ${c.n} people is only ${inr(c.price)}`,
          ['That looks like a typing mistake.'], 'Open Pricing and type the right price.', '/admin/services#people-prices', 'Open Pricing'));
        for (let i = 1; i < costs.length; i++) {
          if (costs[i].price < costs[i - 1].price) add('fix', 'people-order', `${name} ${size}: ${costs[i].n} people costs less than ${costs[i - 1].n}`,
            [`${costs[i].n} people is ${inr(costs[i].price)} but ${costs[i - 1].n} ${costs[i - 1].n === '1' ? 'person is' : 'people is'} ${inr(costs[i - 1].price)}.`],
            'Check the prices for more people in Pricing.', '/admin/services#people-prices', 'Open Pricing');
        }
      });
      // A price for more people in a size that has no 1-person price can never be ordered.
      const table = svc.people_prices || {};
      Object.keys(table).forEach((size) => {
        const row = table[size] && typeof table[size] === 'object' ? table[size] : {};
        if (!Object.keys(row).some((n) => whole(row[n]) > 0)) return;
        const inList = sizeList.some((s) => key(s) === key(size));
        if (!inList) add('check', 'unknown-size', `${name} has prices for more people in ${size}, but ${size} is not one of your sizes`,
          ['Customers never see it.'], 'Add the size in Categories & Sizes, or ignore this.', '/admin/taxonomy', 'Open Categories & Sizes');
        else if (price(svc, size) <= 0) add('check', 'people-no-base', `${name} ${size} has prices for more people but no price for 1 person`,
          ['So nobody can order it.'], 'Open Pricing and type the 1-person price.', '/admin/services', 'Open Pricing');
      });
    }
    // A price for a size that is not in the list of sizes is never shown.
    Object.keys(svc.prices || {}).forEach((size) => {
      if (price(svc, size) > 0 && !sizeList.some((s) => key(s) === key(size))) add('check', 'unknown-size', `${name} has a price for ${size}, but ${size} is not one of your sizes`,
        ['Customers never see it.'], 'Add the size in Categories & Sizes, or ignore this.', '/admin/taxonomy', 'Open Categories & Sizes');
    });
  });

  // ---- 3. A style nobody can order ----
  pricing.unpricedArtTypes(styleList, sizeList, services).forEach((name) => add('check', 'no-price', `${name} has no price yet`,
    ['Customers cannot order it until it has a price.'], 'Open Pricing and type a price (or a "from" price if you send a quotation).', '/admin/services', 'Open Pricing'));

  // ---- 4. A price saved for a name that is not one of the art styles ----
  groups.forEach((rows, k) => {
    if (styleList.some((s) => key(s) === k)) return;
    const hasPrice = rows.some((r) => sizeList.concat(Object.keys(r.prices || {}), ['A5', 'A4', 'A3', 'A2', 'Custom']).some((sz) => price(r, sz) > 0));
    if (hasPrice) add('note', 'unknown-style', `"${String(rows[0].title).trim()}" has a price, but it is not one of your art styles`,
      ['Customers never see it.'], 'Add it in Categories & Sizes if it should be sold, or ignore this.', '/admin/taxonomy', 'Open Categories & Sizes');
  });

  // ---- What customers see: the same table as the Prices page ----
  const g = priceGuide.build({ artTypes: styleList, sizes: sizeList, services, cfg }, slug);
  const from = priceGuide.fromPrices({ artTypes: styleList, services, sizes: sizeList });

  // ---- Old prices typed by hand, which no page uses any more ----
  const leftovers = { artworks: [], cards: [] };
  rows(inp.artworks).forEach((a) => {
    const typed = whole(a && a.price);
    if (typed <= 0) return;
    const shown = price(core.findService(services, a.category), a.size);
    if (typed !== shown) leftovers.artworks.push({ title: String(a.title || 'Untitled'), category: String(a.category || ''), size: String(a.size || ''), typed, shown });
  });
  rows(inp.cards).forEach((c) => {
    const typed = whole(c && c.starting_price);
    if (typed <= 0) return;
    const shown = (from.byStyle[key(c.art_type)] || { from: 0 }).from;
    if (typed !== shown) leftovers.cards.push({ style: String(c.art_type || ''), typed, shown });
  });
  if (leftovers.artworks.length) add('note', 'old-artwork-prices', plural(leftovers.artworks.length, 'artwork still has', 'artworks still have') + ' an old price typed on it',
    leftovers.artworks.slice(0, 6).map((a) => `"${a.title}" (${a.category} ${a.size}): typed ${inr(a.typed)}, customers see ${a.shown ? inr(a.shown) : 'no price'}.`)
      .concat(leftovers.artworks.length > 6 ? ['and ' + (leftovers.artworks.length - 6) + ' more.'] : []),
    'Nothing to do: customers see the price from your list. These old numbers are not used on any page.');
  if (leftovers.cards.length) add('note', 'old-card-prices', 'An old "starting price" is typed on ' + plural(leftovers.cards.length, 'home page style card', 'home page style cards'),
    leftovers.cards.map((c) => `${c.style}: typed ${inr(c.typed)}, the home page shows ${c.shown ? 'From ' + inr(c.shown) : 'no price'}.`),
    'Nothing to do: the home page shows "From" the cheapest price in your list. The typed number is not used any more.');

  // ---- Prices typed inside texts ----
  const known = knownAmounts({ g, services, styleList, sizeList, pub });
  const texts = [];
  rows(inp.texts).forEach((t) => {
    const amounts = amountsIn(t && t.text).map((a) => Object.assign(a, { match: known.has(a.value) }));
    if (amounts.length) texts.push({ where: String(t.where || ''), label: String(t.label || ''), href: String(t.href || ''), amounts });
  });
  const off = texts.filter((t) => t.amounts.some((a) => !a.match));
  if (off.length) add('check', 'typed-amount', plural(off.length, 'text has', 'texts have') + ' a price typed in it that is not in your price list',
    off.slice(0, 8).map((t) => `${t.where}${t.label ? ' "' + t.label + '"' : ''}: ${t.amounts.filter((a) => !a.match).map((a) => a.raw).join(', ')}`)
      .concat(off.length > 8 ? ['and ' + (off.length - 8) + ' more (see the list at the bottom).'] : []),
    'Open the text and change the price, or take the price out so it can never be out of date.');

  const count = (level) => problems.filter((p) => p.level === level).length;
  const order = { fix: 0, check: 1, note: 2 };
  problems.sort((a, b) => order[a.level] - order[b.level]);
  const fix = count('fix'), checkN = count('check');
  return {
    status: fix ? 'fix' : checkN ? 'check' : 'ok',
    counts: { fix, check: checkN, note: count('note') },
    problems,
    guide: g,
    from,
    leftovers,
    texts,
    checked: { styles: styleList.length, sizes: sizeList.length, prices: g.styles.reduce((n, st) => n + st.prices.filter((p) => p > 0).length, 0), copies: raw.length }
  };
}

module.exports = { check, collectTexts, amountsIn, area, TOO_LOW };
