// The prices as plain sentences, for the chat assistant (chatbot.js).
//
// Nothing here is typed in and nothing is worked out a second way: the sentences are made from the very table the Prices page shows
// (services/price-guide.js), which reads the price list with the order form's own functions. So the assistant can only ever say a price the
// website shows - never one from an old copy of a style, a price typed on an artwork or a "starting price" typed by hand.
'use strict';

const guide = require('./price-guide');
const pricing = require('./pricing');
const { inr } = require('./money');

const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// input: { artTypes, sizes, services, cfg } - the same four things the Prices page is built from (services = getAllServices(), cfg = pricing.getConfig()).
// Returns an array of sentences (empty when there is no price at all).
function lines(input) {
  const inp = input || {};
  const g = guide.build({ artTypes: inp.artTypes, sizes: inp.sizes, services: Array.isArray(inp.services) ? inp.services : [], cfg: inp.cfg || pricing.normalizeConfig({}) }, slug);
  const out = [];
  if (!g.styles.length && !g.quoted.length) return out;
  const forWhat = g.included ? 'one person, with a frame, before delivery' : 'one person, without a frame, before delivery';

  g.styles.forEach((st) => {
    const bits = [];
    g.sizes.forEach((size, i) => { if (st.prices[i] > 0) bits.push(size + ' ' + inr(st.prices[i])); });
    if (bits.length) out.push(`${st.name} prices (${forWhat}): ${bits.join(', ')}.`);
  });

  // A style with an exact price for 2, 3 and 4 people in each size.
  g.peopleTables.forEach((pt) => {
    const bits = [];
    pt.lines.forEach((ln) => {
      const more = ln.prices.filter((p) => p.people !== '1' && p.price > 0).map((p) => `${p.people} people ${inr(p.price)}`);
      if (more.length) bits.push(`${ln.size}: ${more.join(', ')}`);
    });
    if (bits.length) out.push(`${pt.name} for more people (with a frame): ${bits.join('; ')}.`);
  });

  // A style that is quoted instead of priced (Acrylic, Canvas).
  g.quoted.forEach((q) => out.push(`${q.name}: from ${inr(q.from)}. We send a quotation within 24 hours, and the customer pays nothing until they accept it.`));

  // Frame.
  if (g.frame && g.included && g.frame.bySize) {
    const off = g.frame.bySize.filter((f) => f.price > 0).map((f) => `${f.size} ${inr(f.price)}`);
    out.push('The prices above already include the frame.' + (off.length ? ` Without a frame, take off: ${off.join(', ')}.` : ''));
  } else if (g.frame) {
    out.push('The prices above are without a frame. ' + (g.frame.price ? `A frame adds ${inr(g.frame.price)}.` : 'A frame has no extra charge.'));
  }
  // More people, for a style that has no exact prices.
  g.people.forEach((pp) => out.push(`${pp.label}: ${pp.more ? `adds ${pp.more}% to the price` : 'same price'}.`));
  if (g.customFee) out.push(`Custom requirements add ${inr(g.customFee)}.`);
  if (g.expressFee) out.push(`Express priority adds ${inr(g.expressFee)}.`);

  // Delivery.
  const groups = g.delivery.map((z) => `${z.name} ${z.charge ? inr(z.charge) : 'free'}`);
  groups.push(`${g.rest.name} ${g.rest.charge ? inr(g.rest.charge) : 'free'}`);
  out.push(`Delivery charge by country group: ${groups.join('; ')}. The exact charge for the customer's country is shown on the Order page.`);
  return out;
}

module.exports = { lines };
