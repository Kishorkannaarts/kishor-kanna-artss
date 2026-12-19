// Tracking link for a parcel when the shop owner typed only the courier name and the tracking number (no link).
//
// Pure (no database, no network). A link typed by the owner always wins; this is only the fallback, so a customer still gets a
// "Track on <courier>" button for the common couriers. Only couriers whose own official tracking page is known are listed:
//   * some accept the number inside the link (the customer lands on the answer): FedEx, UPS, DHL
//   * the others open the courier's own tracking page, and the customer pastes the number (it is shown right beside the button)
// A courier that is not listed gets nothing, exactly as before. Where the customer sees it: the Track Order page (services/journey.js),
// the shipped email (services/messages.js) and the {{tracking_url}} word in the owner's own tracking email (routes/admin/orders.js).
'use strict';

// Tracking numbers are letters, digits and dashes. Spaces typed inside are dropped; anything else means "not a usable number".
function cleanNumber(v) {
  if (v === null || v === undefined || typeof v === 'object') return '';
  const t = String(v).replace(/\s+/g, '');
  return /^[A-Za-z0-9-]{4,40}$/.test(t) ? t : '';
}

// The name as typed ("Blue Dart Express", "dtdc", "India Post (Speed Post)") reduced to lower-case letters and digits.
const compact = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v)).toLowerCase().replace(/[^a-z0-9]/g, '');

// The distinctive names are found anywhere in what was typed ("Via DTDC", "Courier - Delhivery"); the two short ones (UPS, DHL) must start the
// name, so words such as "pickups" or "groups" are never mistaken for a courier.
const RULES = [
  { id: 'delhivery', name: 'Delhivery', test: /delhivery/, page: 'https://www.delhivery.com/tracking' },
  { id: 'bluedart', name: 'Blue Dart', test: /bluedart/, page: 'https://www.bluedart.com/tracking' },
  { id: 'dtdc', name: 'DTDC', test: /dtdc/, page: 'https://www.dtdc.com/track-your-shipment/' },
  { id: 'indiapost', name: 'India Post', test: /(indiapost|speedpost)/, page: 'https://www.indiapost.gov.in/' },
  { id: 'shiprocket', name: 'Shiprocket', test: /shiprocket/, page: 'https://www.shiprocket.in/shipment-tracking/' },
  { id: 'fedex', name: 'FedEx', test: /fedex/, link: (n) => 'https://www.fedex.com/apps/fedextrack/?action=track&tracknumbers=' + encodeURIComponent(n) },
  { id: 'ups', name: 'UPS', test: /^ups($|express|ground|worldwide|saver|standard|expedited)/, link: (n) => 'https://www.ups.com/track?tracknum=' + encodeURIComponent(n) },
  { id: 'dhl', name: 'DHL', test: /^dhl($|express|ecommerce|ecom|parcel|global|paket|india|worldwide)/, link: (n) => 'https://www.dhl.com/global-en/home/tracking.html?tracking-id=' + encodeURIComponent(n) }
];

// { url, name, direct } or null. direct is true when the number is inside the link.
function trackingLink(courierName, trackingNumber) {
  const number = cleanNumber(trackingNumber);
  if (!number) return null;
  const key = compact(courierName);
  const rule = RULES.find((r) => r.test.test(key));
  if (!rule) return null;
  return rule.link ? { url: rule.link(number), name: rule.name, direct: true } : { url: rule.page, name: rule.name, direct: false };
}

// The link to show for an order: the one the owner typed (when it is a web address), else the courier's own page.
// Returns { url, name } where name is '' for a link the owner typed, or null when there is nothing to link to.
function linkFor(typedUrl, courierName, trackingNumber) {
  const typed = typeof typedUrl === 'string' ? typedUrl.trim() : '';
  if (/^https?:\/\/\S+$/i.test(typed)) return { url: typed, name: '' };
  const auto = trackingLink(courierName, trackingNumber);
  return auto ? { url: auto.url, name: auto.name } : null;
}

module.exports = { trackingLink, linkFor, cleanNumber, RULES };
