// The parcel label: everything that is printed on it, worked out from the order and the shop's Settings.
//
// Pure (no database, no Express), so the same words are easy to test. The page that prints it is views/print/parcel-label.ejs and the route is
// GET /admin/orders/:id/label (routes/admin/orders.js). The label is for the shop owner only: it holds the customer's address and phone number.
'use strict';

// Plain one-line text of at most `max` characters (the label is small, and an address typed with new lines must not break its layout).
const clean = (v, max) => String(v === null || v === undefined || typeof v === 'object' ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function build(order, settings) {
  const o = order && typeof order === 'object' ? order : {};
  const s = settings && typeof settings === 'object' ? settings : {};

  const street = clean(o.address_line, 200);
  const place = [clean(o.city, 80), clean(o.state, 80)].filter(Boolean).join(', ');
  const pin = clean(o.pincode, 20);
  const countryText = clean(o.country, 60);
  // Older orders have no country: they were all sent inside India.
  const international = countryText !== '' && countryText.toLowerCase() !== 'india';

  const original = o.order_type === 'original';
  const item = original ? clean(o.artwork_title, 80) || clean(o.art_type, 80) : clean(o.art_type, 80);
  const contents = [item, clean(o.size, 30), o.frame === 'With Frame' ? 'Framed' : ''].filter(Boolean).join(' \u00b7 ');

  const phone = clean(o.phone, 30);
  const fromName = clean(s.site_name, 80);
  const fromAddress = clean(s.contact_address, 200);
  const fromPhone = clean(s.contact_phone, 30) || clean(s.whatsapp_number, 30);

  const toLines = [street, place].filter(Boolean);
  const warnings = [];
  if (!toLines.length && !pin) warnings.push('This order has no delivery address saved.');
  if (!phone) warnings.push('This order has no phone number. Couriers usually need one on the parcel.');
  if (!fromAddress) warnings.push('Your shop address is empty, so the sender part has no address. Add it in Settings under Contact Address.');

  return {
    code: clean(o.order_code, 40),
    toName: clean(o.name, 80),
    toLines,
    pin,
    pinLabel: international ? 'Postal code' : 'PIN',
    country: countryText.toUpperCase(),
    international,
    phone,
    fromName,
    fromAddress,
    fromPhone,
    contents,
    fragile: 'FRAGILE \u00b7 ARTWORK INSIDE \u00b7 DO NOT BEND',
    warnings
  };
}

module.exports = { build, clean };
