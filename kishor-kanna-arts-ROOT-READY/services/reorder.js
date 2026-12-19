// "Order again" and "Gift this": two buttons shown once a parcel has been delivered (Track Order page and My Orders).
//
// They open the ordinary order form (/order) with the art type, size, frame and number of people already chosen, so the customer only picks a
// new photo. Nothing personal (name, phone, e-mail, address) is ever put in the link. "Gift this" adds gift=1, which opens the form with a short
// gift note on top. A cancelled or refunded order gets no buttons. A one-of-a-kind original cannot be bought twice, so it offers a portrait made
// from the customer's own photo instead and carries only the art type.
//
// Pure: no database, no clock.

const CLOSED_STATUS = ['Cancelled'];
const CLOSED_FLOW = ['Order Cancelled', 'Payment Rejected', 'Refund Initiated', 'Refund Completed'];

function isDelivered(order) {
  if (!order) return false;
  if (CLOSED_STATUS.indexOf(order.status) !== -1 || CLOSED_FLOW.indexOf(order.flow_status) !== -1) return false;
  return order.status === 'Delivered' || order.flow_status === 'Delivered';
}

// A short plain piece of text from the order: no control characters, one space between words, at most `max` letters. Anything else gives ''.
function text(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// The number-of-people key (for example "1", "2", "group"): letters, digits, dash and underscore only.
function facesKey(value) {
  const v = typeof value === 'number' && isFinite(value) ? String(value) : (typeof value === 'string' ? value.trim() : '');
  return /^[A-Za-z0-9_-]{1,30}$/.test(v) ? v : '';
}

// "With Frame" (and the two older names for it) -> "With Frame"; any other text -> "No Frame"; nothing saved -> '' (the form's own choice stays).
function frameKey(value) {
  const v = text(value, 40);
  if (!v) return '';
  return /^(with frame|wooden frame|premium frame|frame)$/i.test(v) ? 'With Frame' : 'No Frame';
}

function href(pairs) {
  const q = pairs.filter((p) => p[1]).map((p) => p[0] + '=' + encodeURIComponent(p[1])).join('&');
  return '/order' + (q ? '?' + q : '');
}

// null when no buttons should show; otherwise the headline and the two buttons (label, link and a short line under each).
function links(order) {
  if (!isDelivered(order)) return null;
  const original = order.order_type === 'original';
  const artType = text(order.art_type, 80);
  const same = original ? [['art_type', artType]] : [['art_type', artType], ['size', text(order.size, 40)], ['frame', frameKey(order.frame)], ['faces', facesKey(order.faces_count)]];
  if (original) {
    return {
      original: true,
      headline: 'Loved your original? Get a portrait made from your own photo.',
      again: { label: 'Order a portrait', href: href(same), hint: 'Hand-made from your photo, in the same art style.' },
      gift: { label: 'Gift a portrait', href: href(same.concat([['gift', '1']])), hint: 'A portrait of someone dear, with a message card.' }
    };
  }
  return {
    original: false,
    headline: 'Loved it? Get another one.',
    again: { label: 'Order again', href: href(same), hint: 'Same art, size and frame. You only choose a new photo.' },
    gift: { label: 'Gift this', href: href(same.concat([['gift', '1']])), hint: 'The same art for someone you love, with a message card.' }
  };
}

module.exports = { isDelivered, links, text, facesKey, frameKey, CLOSED_STATUS, CLOSED_FLOW };
