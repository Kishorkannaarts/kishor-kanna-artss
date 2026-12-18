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

  /*
   * input: {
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
    var base = Math.round(num(input.basePrice));
    var isOriginal = !!input.isOriginal;
    var mult = 1;
    if (!isOriginal) {
      var m = cfg.subjects && cfg.subjects[String(input.subjects || '1')];
      mult = m ? Number(m) : 1;
    }
    var withSubjects = base ? Math.round(base * mult) : 0;
    var subjectsExtra = withSubjects - base;

    var frameOn = !!(cfg.frame && cfg.frame.enabled) && normalizeFrame(input.frame) === FRAME_YES;
    var framePrice = frameOn ? Math.round(num(cfg.frame.price)) : 0;
    var customFee = (!isOriginal && input.customRequirements) ? Math.round(num(cfg.customFee)) : 0;
    var expressFee = (!isOriginal && input.express) ? Math.round(num(cfg.expressFee)) : 0;

    var itemsSubtotal = withSubjects + framePrice + customFee + expressFee;
    var pctRaw = parseFloat(input.discountPercent); // not num(): it strips the minus sign, turning -50 into 50
    var pct = isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : 0;
    var discountAmount = Math.round(itemsSubtotal * pct / 100);
    var itemsAfterDiscount = itemsSubtotal - discountAmount;

    var shipping = shippingFor(cfg, input.country);
    var priceKnown = base > 0; // a "Custom" size has no fixed price -> confirmed manually
    var total = priceKnown ? itemsAfterDiscount + (shipping.known ? shipping.charge : 0) : null;

    return {
      priceKnown: priceKnown,
      basePrice: base,
      subjectsMultiplier: mult,
      subjectsExtra: subjectsExtra,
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
    servicePrice: servicePrice, shippingFor: shippingFor, deliveryDays: deliveryDays, calculate: calculate
  };
});
