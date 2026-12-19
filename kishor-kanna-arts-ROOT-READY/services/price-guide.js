// The Prices page (/prices): every art style and size in one table, and what a frame, more people, express priority and delivery add.
//
// Nothing here is typed in, and nothing is worked out a second way. The art prices are read with the same functions the order form and the
// server use (services/pricing.js -> public/js/pricing-core.js), from the same price list (Admin > Shop Categories & Sizes). The add-ons and
// delivery come from the same settings (Admin > Delivery & Extra Charges) through the same calculator. So when a price changes in the admin,
// this page, the art style pages and the order form change together, and this page can never show a number the order form does not.
const pricing = require('./pricing');
const core = pricing.core;
const { noteLines } = require('./price-list');

// The same words as the order form's "Number of people in the portrait" list (a test keeps the two together).
// One person is the price in the table itself, so only 2 and 3+ are listed.
const PEOPLE = [['2', '2 people / couple'], ['3', '3+ people / family']];

// A list of names with each one once (capital letters and stray spaces ignored, the first spelling kept), in the order given.
// A list that is not a list gives nothing. An empty or odd entry can never show: only a style or size that has a price reaches the page.
function unique(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(String).filter((name) => {
    const k = name.trim().toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// The art price shown for this style and size: the price in the price list, for 1 person. With the owner's own price list that is the price WITH the
// frame (the numbers in their WhatsApp list); with the older kind of list it is the price without a frame. It is the same for any country (delivery is
// added on top). 0 = no price set yet. The order form shows the same number next to each size.
const artPrice = (services, artType, size) => Math.round(core.servicePrice(core.findService(services, artType), size));

// "From": the cheapest price of ONE art style, worked out one way for every page that says "from" (the home cards, the phone bottom bar, the style
// page, the gift pages, the chat assistant). It is the cheapest size that has a price in the price list; a style that is quoted instead of priced
// (Acrylic, Canvas) has no size price, so its own "from" price is used. { from: 0 } = nothing to show. Nothing typed by hand is ever used.
function styleFrom(service, sizes) {
  const priced = unique(sizes).map((size) => Math.round(core.servicePrice(service, size))).filter((p) => p > 0);
  if (priced.length) return { from: Math.min.apply(null, priced), quote: false };
  const quote = core.fromPrice(service);
  return quote > 0 ? { from: quote, quote: true } : { from: 0, quote: false };
}

// styleFrom for every art style: { byStyle: { 'blood art': { from, quote } }, overall: the cheapest of all (0 = none) }.
// A style is found by its name with capital letters and stray spaces ignored, the same way the order form finds it.
function fromPrices({ artTypes, services, sizes }) {
  const byStyle = {};
  let overall = 0;
  unique(artTypes).forEach((name) => {
    const f = styleFrom(core.findService(services, name), sizes);
    byStyle[name.trim().toLowerCase()] = f;
    if (f.from > 0 && (!overall || f.from < overall)) overall = f.from;
  });
  return { byStyle, overall };
}

// A delivery group's time in words, added to its row only when the owner has set one (a group without one looks exactly as before).
const withDays = (row, group) => { const days = pricing.daysText(group.minDays, group.maxDays); return days ? Object.assign(row, { days }) : row; };

// artTypes, sizes: the lists from Admin > Shop Categories & Sizes. services: the price list (getAllServices). cfg: the normalized delivery and
// extra-charges settings (pricing.getConfig). slugify: turns a style name into its page address, the same function the style pages use.
//
// Returns the table (only sizes and styles that have a price: an empty row or column would only be noise), the cheapest price, and the add-ons and
// delivery exactly as the calculator applies them.
function build({ artTypes, services, sizes, cfg }, slugify) {
  const allSizes = unique(sizes);
  const pub = pricing.publicConfig(cfg);
  const included = !!(cfg.frame && cfg.frame.included);
  const quoted = unique(artTypes).map((name) => ({ name, service: core.findService(services, name) }))
    .filter((q) => core.quoteOnly(q.service, allSizes))
    .map((q) => ({ name: q.name, slug: slugify(q.name), from: core.fromPrice(q.service) }));
  const rows = unique(artTypes)
    .map((name) => ({ name, prices: allSizes.map((size) => artPrice(services, name, size)) }))
    .filter((r) => r.prices.some((p) => p > 0));
  const used = allSizes.map((size, i) => rows.some((r) => r.prices[i] > 0));
  const prices = [].concat(...rows.map((r) => r.prices)).filter((p) => p > 0);
  const shownSizes = allSizes.filter((size, i) => used[i]);

  // Add-ons, asked of the real calculator with a price of 100 (so an extra of "35" is 35%, and a fee is the fee).
  const probe = (o) => core.calculate(Object.assign({ basePrice: 100, subjects: '1', frame: core.FRAME_NONE, country: '' }, o), pub);

  // Styles with an exact price for 2, 3 and 4 people (only with the owner's own price list): one line for each size that takes more than 1 person.
  const people = [];
  if (included) {
    rows.forEach((r) => {
      const service = core.findService(services, r.name);
      if (!core.tableMode(service, pub)) return;
      const lines = [];
      allSizes.forEach((size) => {
        const offered = core.peopleOffered(service, size, pub);
        if (offered.length < 2) return;
        lines.push({ size, prices: offered.map((n) => ({ people: n, price: n === '1' ? artPrice(services, r.name, size) : core.peoplePrice(service, size, n) })) });
      });
      if (lines.length) people.push({ name: r.name, slug: slugify(r.name), lines });
    });
  }
  // The simple "more people costs this much more" lines are only needed for a style that has no exact prices.
  const needsMultiplier = !included || rows.some((r) => !core.tableMode(core.findService(services, r.name), pub));
  // What a style says about itself (what is included, delivery time, clinic timings).
  const notes = unique(artTypes).map((name) => ({ name, slug: slugify(name), lines: noteLines((core.findService(services, name) || {}).style_note) })).filter((n) => n.lines.length);

  return {
    included,
    sizes: shownSizes,
    styles: rows.map((r) => ({ name: r.name, slug: slugify(r.name), prices: r.prices.filter((p, i) => used[i]) })),
    fromPrice: prices.length ? Math.min.apply(null, prices) : 0,
    frame: cfg.frame.enabled
      ? Object.assign({ price: probe({ frame: core.FRAME_YES }).framePrice }, included ? { bySize: shownSizes.map((size) => ({ size, price: core.frameFor(pub, size) })) } : {})
      : null,
    people: needsMultiplier ? PEOPLE.map(([k, label]) => ({ label, more: probe({ subjects: k }).subjectsExtra })) : [],
    peopleTables: people,
    quoted,
    notes,
    customFee: probe({ customRequirements: true }).customFee,
    expressFee: probe({ express: true }).expressFee,
    delivery: cfg.zones.filter((z) => z.countries.length).map((z) => withDays({ name: z.name, charge: z.charge, countries: z.countries.slice() }, z)),
    rest: withDays({ name: cfg.rest.name, charge: cfg.rest.charge }, cfg.rest)
  };
}

module.exports = { PEOPLE, build, styleFrom, fromPrices };
