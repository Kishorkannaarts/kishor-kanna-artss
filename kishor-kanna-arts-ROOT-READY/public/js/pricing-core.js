/*
 * pricing-core.js — the ONE pricing calculator for the whole site.
 *
 * This exact file is loaded by the Node server (require) AND by the browser
 * (<script src>), so the live price a customer sees on the order form and the
 * price the server charges can never disagree.
 *
 * Price = (Art type + Size price) x Number-of-people multiplier
 *         + Frame (only if "With Frame" is chosen)
 *         + Custom requirements fee (only if ticked)
 *         + Express fee (only if ticked)
 *         - Discount (coupon / offer / referral, applied to the lines above)
 *         + Delivery charge (decided by the delivery country — never discounted)
 *
 * Two ways the art prices can be kept (cfg.frame.included tells which):
 *   - Legacy: the price list holds the price WITHOUT a frame; "With Frame" adds the frame on top, and 2 / 3 people multiply the price.
 *   - Price list with frame (the owner's own list): every price in the list already INCLUDES the frame, and each art style can have an exact
 *     price for 2, 3 and 4 people in each size. "Without frame" takes the frame's price (by size) off. Either way the numbers that come out
 *     of calculate() have the same shape: basePrice (the portrait without frame) + framePrice + the other lines, so orders, emails and invoices
 *     read exactly as before.
 *
 * Every rupee amount except the art price itself comes from the admin panel
 * (Admin > Delivery & Extra Charges). Nothing is hard-coded here.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KKAPricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var FRAME_NONE = 'No Frame';
  var FRAME_YES = 'With Frame';

  function num(v) {
    var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function key(s) { return String(s == null ? '' : s).trim().toLowerCase(); }

  // "Wooden Frame" / "Premium Frame" were the old options; both now mean "With Frame".
  function normalizeFrame(f) {
    var k = key(f);
    return (k === 'with frame' || k === 'wooden frame' || k === 'premium frame' || k === 'frame') ? FRAME_YES : FRAME_NONE;
  }

  // The same art-type -> service match is used by the artwork page, the order
  // form and the order route, so a category name means the same thing everywhere
  // (case and stray spaces are ignored).
  function findService(services, artType) {
    var k = key(artType);
    if (!k) return null;
    for (var i = 0; i < (services || []).length; i++) {
      if (key(services[i].title) === k) return services[i];
    }
    return null;
  }

  function legacyPriceKey(size) {
    var s = key(size);
    return { a5: 'price_a5', a4: 'price_a4', a3: 'price_a3', a2: 'price_a2', custom: 'price_custom' }[s] || null;
  }
  // Price of one art type in one size (blank = not priced yet).
  function servicePrice(service, size) {
    if (!service) return 0;
    if (service.prices) {
      if (service.prices[size]) return num(service.prices[size]);
      for (var sz in service.prices) { if (key(sz) === key(size) && service.prices[sz]) return num(service.prices[sz]); }
    }
    var lk = legacyPriceKey(size);
    if (lk && service[lk]) return num(service[lk]);
    return 0;
  }

  // Which delivery zone does this country fall into, and what does it cost?
  // cfg.countryMap = { "india": { zone: "India", charge: 150 }, ... }
  function shippingFor(cfg, country) {
    var c = key(country);
    if (!c) return { known: false, zone: '', charge: 0 };
    var hit = cfg.countryMap && cfg.countryMap[c];
    if (hit) return { known: true, zone: hit.zone, charge: num(hit.charge) };
    var rest = cfg.rest || { zone: 'Rest of the world', charge: 0 };
    return { known: true, zone: rest.zone, charge: num(rest.charge) };
  }

  // How long delivery takes to this country, in words ("2\u20134 days"), as the owner set it for the country's group; '' when none is set or no
  // country is chosen. The group is found the way shippingFor finds it: the country's zone, else "rest of the world".
  function deliveryDays(cfg, country) {
    var c = key(country);
    if (!c) return '';
    var group = (cfg.countryMap && cfg.countryMap[c]) || cfg.rest;
    return (group && group.days) || '';
  }


  // ---- Frame price by size ----
  // The frame costs what the owner set for that size (cfg.frame.prices = { A4: 250, A3: 350, A2: 700 }); a size without its own price uses the one
  // price for every size (cfg.frame.price). Capital letters and stray spaces in the size are ignored.
  function frameFor(cfg, size) {
    var f = (cfg && cfg.frame) || {};
    var table = f.prices;
    if (table && size != null && key(size)) {
      for (var s in table) {
        if (key(s) === key(size) && table[s] !== '' && table[s] != null && isFinite(parseFloat(table[s]))) return Math.round(num(table[s]));
      }
    }
    return Math.round(num(f.price));
  }

  // ---- Price by number of people (an exact price for each size) ----
  // service.people_prices = { A3: { "2": 4200 }, A2: { "2": 6000, "3": 6700, "4": 7500 } }: what the price list shows for that many people (the same
  // kind of price as the 1-person price in service.prices). Only used when the price list includes the frame (cfg.frame.included).
  function peopleRow(service, size) {
    var t = service && service.people_prices;
    if (!t || typeof t !== 'object') return null;
    if (t[size] && typeof t[size] === 'object') return t[size];
    for (var s in t) { if (key(s) === key(size) && t[s] && typeof t[s] === 'object') return t[s]; }
    return null;
  }
  function hasPeopleTable(service) {
    var t = service && service.people_prices;
    if (!t || typeof t !== 'object') return false;
    for (var s in t) {
      var row = t[s];
      if (row && typeof row === 'object') { for (var n in row) { if (num(row[n]) > 0) return true; } }
    }
    return false;
  }
  function tableMode(service, cfg) { return !!(cfg && cfg.frame && cfg.frame.included) && hasPeopleTable(service); }
  // The exact price for this many people in this size, or 0 when the list has none.
  function peoplePrice(service, size, n) {
    var row = peopleRow(service, size);
    return row ? Math.round(num(row[String(n)])) : 0;
  }
  function byNumber(a, b) { return parseInt(a, 10) - parseInt(b, 10); }
  // Which numbers of people can be ordered in this size: ["1", "2", ...]. A style with an exact price list offers only the numbers that have a
  // price in that size (and only when the size has a 1-person price); a style without one offers 1, 2, 3 as the multipliers allow.
  function peopleOffered(service, size, cfg) {
    var out = [];
    if (tableMode(service, cfg)) {
      if (servicePrice(service, size) <= 0) return out;
      out.push('1');
      var row = peopleRow(service, size) || {};
      Object.keys(row).sort(byNumber).forEach(function (n) { if (n !== '1' && /^\d+$/.test(n) && num(row[n]) > 0) out.push(n); });
      return out;
    }
    Object.keys((cfg && cfg.subjects) || {}).sort(byNumber).forEach(function (k) { out.push(k); });
    return out;
  }

  // ---- A style that is quoted, not priced (Acrylic, Canvas) ----
  // No size has a price, and the owner gave a "from" price to show: the customer places the order with their requirements and gets a quotation.
  function fromPrice(service) { return service ? Math.round(num(service.from_price)) : 0; }
  function quoteOnly(service, sizes) {
    if (!service || fromPrice(service) <= 0) return false;
    var list = sizes || [];
    for (var i = 0; i < list.length; i++) { if (key(list[i]) !== 'custom' && servicePrice(service, list[i]) > 0) return false; }
    return true;
  }

  /*
   * input: {
   *   service, size,    // optional: the art type's service and the size. With them the exact price for 2, 3 or 4 people and the frame's price by size are used.
   *   basePrice,        // number: art type + size price (or the fixed price of a ready-made original)
   *   isOriginal,       // bool: ready-made original (no people multiplier, no express)
   *   subjects,         // "1" | "2" | "3"
   *   frame,            // "No Frame" | "With Frame"
   *   customRequirements, express,  // bool
   *   country,          // delivery country name
   *   discountPercent   // number
   * }
   */
  function calculate(input, cfg) {
    var f = (cfg && cfg.frame) || {};
    var service = input.service || null;
    var size = input.size;
    var listed = (input.basePrice !== undefined && input.basePrice !== null) ? Math.round(num(input.basePrice)) : Math.round(servicePrice(service, size));
    var isOriginal = !!input.isOriginal;
    var frameEnabled = !!f.enabled;
    var wantsFrame = frameEnabled && normalizeFrame(input.frame) === FRAME_YES;
    var frameAmount = frameEnabled ? frameFor(cfg, size) : 0;
    var included = !!f.included && !isOriginal;   // the listed price already contains the frame (and a style may have exact prices by number of people)
    var peopleKey = String(input.subjects || '1');
    var peopleOk = true;
    var base, withSubjects, mult = 1, framePrice;

    if (included) {
      // The portrait itself is the listed price less the frame (never below nothing); the frame is its own line again when it is chosen.
      var cut = Math.min(frameAmount, listed);
      base = listed > 0 ? listed - cut : 0;
      if (peopleKey !== '1' && tableMode(service, cfg)) {
        var exact = peoplePrice(service, size, peopleKey);
        if (exact > 0) withSubjects = Math.max(0, exact - cut);
        else { peopleOk = false; withSubjects = base; }
        mult = base ? withSubjects / base : 1;
      } else {
        var mi = cfg.subjects && cfg.subjects[peopleKey];
        mult = mi ? Number(mi) : 1;
        withSubjects = base ? Math.round(base * mult) : 0;
      }
      framePrice = wantsFrame ? cut : 0;
    } else {
      base = listed;
      if (!isOriginal) {
        var m = cfg.subjects && cfg.subjects[peopleKey];
        mult = m ? Number(m) : 1;
      }
      withSubjects = base ? Math.round(base * mult) : 0;
      framePrice = wantsFrame ? frameAmount : 0;
    }
    var subjectsExtra = withSubjects - base;
    var frameOn = wantsFrame;
    var customFee = (!isOriginal && input.customRequirements) ? Math.round(num(cfg.customFee)) : 0;
    var expressFee = (!isOriginal && input.express) ? Math.round(num(cfg.expressFee)) : 0;

    var itemsSubtotal = withSubjects + framePrice + customFee + expressFee;
    var pctRaw = parseFloat(input.discountPercent); // not num(): it strips the minus sign, turning -50 into 50
    var pct = isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : 0;
    var discountAmount = Math.round(itemsSubtotal * pct / 100);
    var itemsAfterDiscount = itemsSubtotal - discountAmount;

    var shipping = shippingFor(cfg, input.country);
    var priceKnown = base > 0 && peopleOk; // a "Custom" size has no fixed price -> confirmed manually
    var total = priceKnown ? itemsAfterDiscount + (shipping.known ? shipping.charge : 0) : null;

    return {
      priceKnown: priceKnown,
      basePrice: base,
      subjectsMultiplier: mult,
      subjectsExtra: subjectsExtra,
      peopleOk: peopleOk,
      listIncludesFrame: included,   // the price list holds prices that include the frame: the portrait line is shown with the frame in it
      frame: frameOn ? FRAME_YES : FRAME_NONE,
      framePrice: framePrice,
      customFee: customFee,
      expressFee: expressFee,
      itemsSubtotal: itemsSubtotal,
      discountPercent: pct,
      discountAmount: discountAmount,
      itemsAfterDiscount: itemsAfterDiscount,
      shippingKnown: shipping.known,
      shippingZone: shipping.zone,
      shippingCharge: shipping.known ? shipping.charge : 0,
      total: total
    };
  }

  return {
    FRAME_NONE: FRAME_NONE, FRAME_YES: FRAME_YES,
    num: num, normalizeFrame: normalizeFrame, findService: findService,
    servicePrice: servicePrice, shippingFor: shippingFor, deliveryDays: deliveryDays, calculate: calculate,
    frameFor: frameFor, hasPeopleTable: hasPeopleTable, tableMode: tableMode, peoplePrice: peoplePrice, peopleOffered: peopleOffered,
    fromPrice: fromPrice, quoteOnly: quoteOnly
  };
});
