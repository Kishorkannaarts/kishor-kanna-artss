// Addresses open Google Maps when tapped:
//   * the shop's address (footer, Contact page) opens DIRECTIONS to the shop
//   * a customer's delivery address (Orders cards, order workflow page) opens a Maps search for that address
// Each piece of page is drawn with a tiny stand-in for EJS, so the real link that a visitor would tap is checked, not just the source text.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function ejsProblems(src) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => src.slice(0, i).split('\n').length;
  while ((m = re.exec(src))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}
function renderEjs(src, locals) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let code = 'let __o="";'; let last = 0; let m;
  const re = /<%([-=_#]?)([\s\S]*?)([-_]?)%>/g;
  while ((m = re.exec(src))) {
    code += '__o+=' + JSON.stringify(src.slice(last, m.index)) + ';';
    if (m[1] === '=') code += '__o+=__esc(' + m[2] + ');'; else if (m[1] === '-') code += '__o+=(' + m[2] + ');'; else if (m[1] !== '#') code += m[2] + '\n';
    last = re.lastIndex;
  }
  code += '__o+=' + JSON.stringify(src.slice(last)) + ';return __o;';
  return new Function('__esc', 'with(this){' + code + '}').call(locals, esc);
}
// the one line (or lines) of a template that holds the address
const lineWith = (file, needle) => { const l = read(file).split('\n').filter((x) => x.includes(needle)); assert.equal(l.length, 1, file + ' has one line with ' + needle); return l[0]; };
// the real link in some drawn HTML: { href (as a browser reads it), text, attrs }
function linkIn(html) {
  const m = /<a ([^>]*)>([\s\S]*?)<\/a>/.exec(html);
  if (!m) return null;
  // read the address the way a browser does: HTML character references are turned back into the characters
  const unHtml = (t) => t.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const href = unHtml(/href="([^"]*)"/.exec(m[1])[1]);
  return { href, text: m[2], attrs: m[1] };
}
const decodedParam = (href, name) => decodeURIComponent(new URL(href).searchParams.get(name).replace(/\+/g, '%20'));

const SHOP = '12 MG Road, Anna Nagar, Chennai, Tamil Nadu 600040';
const TRICKY = 'Flat #4 & 5, "Rose" <b>Villa</b>, O\'Brien St, Chennai 600001';

// ---------------------------------------------------------------- the shop's address
test('the footer address opens Google Maps directions to the shop', () => {
  const html = renderEjs(lineWith('views/partials/footer.ejs', 'settings.contact_address'), { settings: { contact_address: SHOP } });
  const a = linkIn(html);
  assert.ok(a, 'the address is a link');
  const u = new URL(a.href);
  assert.equal(u.origin + u.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(u.searchParams.get('api'), '1');
  assert.equal(decodedParam(a.href, 'destination'), SHOP, 'the address is the destination, exactly as typed');
  assert.equal(a.text, SHOP, 'the words shown are still the address');
  assert.match(a.attrs, /target="_blank"/); assert.match(a.attrs, /rel="noopener"/);
});

test('the footer link keeps a tricky address safe, and shows nothing when there is no address', () => {
  const html = renderEjs(lineWith('views/partials/footer.ejs', 'settings.contact_address'), { settings: { contact_address: TRICKY } });
  const a = linkIn(html);
  assert.equal(decodedParam(a.href, 'destination'), TRICKY, '& # quotes and tags all arrive intact in the destination');
  assert.equal(new URL(a.href).searchParams.getAll('destination').length, 1, 'nothing can break out of the destination value');
  assert.equal(/<b>|<\/b>/.test(html), false, 'markup in an address is shown as text, never run');
  assert.equal(/href="[^"]*"[^>]*"[^>]*>/.test(html.replace(/href="[^"]*"/, '')) && /href="[^"]*[<>"][^"]*"/.test(html), false);
  for (const none of ['', undefined, null]) assert.equal(renderEjs(lineWith('views/partials/footer.ejs', 'settings.contact_address'), { settings: { contact_address: none } }).trim(), '', 'no address, no line, no link');
});

test('the Contact page link is unchanged and still opens directions', () => {
  const src = read('views/contact.ejs');
  const block = /<% if \(settings\.contact_address\) \{ %>([\s\S]*?)<% \} %>/.exec(src)[1];
  const a = linkIn(renderEjs(block, { settings: { contact_address: SHOP } }));
  assert.equal(new URL(a.href).pathname, '/maps/dir/');
  assert.equal(decodedParam(a.href, 'destination'), SHOP);
  assert.match(a.attrs, /target="_blank"/);
});

// ---------------------------------------------------------------- a customer's delivery address (admin)
const CUSTOMER = { address_line: 'Flat 4B, Lotus Apartments', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India' };
const FULL = 'Flat 4B, Lotus Apartments, Chennai, Tamil Nadu, 600001, India';

test('the Orders card address opens a Google Maps search for that address', () => {
  const html = renderEjs(lineWith('views/admin/orders.ejs', 'o.address_line || o.city'), { o: CUSTOMER });
  const a = linkIn(html);
  assert.ok(a, 'the address is a link');
  const u = new URL(a.href);
  assert.equal(u.origin + u.pathname, 'https://www.google.com/maps/search/');
  assert.equal(u.searchParams.get('api'), '1');
  assert.equal(decodedParam(a.href, 'query'), FULL, 'the whole address, joined the way it is shown');
  assert.equal(a.text, FULL);
  assert.match(a.attrs, /target="_blank"/); assert.match(a.attrs, /rel="noopener"/);
  assert.match(html, /📍/, 'the pin is still there');
});

test('the Orders card handles partial, tricky and missing addresses', () => {
  const line = lineWith('views/admin/orders.ejs', 'o.address_line || o.city');
  assert.equal(decodedParam(linkIn(renderEjs(line, { o: { city: 'Madurai' } })).href, 'query'), 'Madurai', 'city only still works');
  const t = linkIn(renderEjs(line, { o: { address_line: TRICKY, city: 'Chennai' } }));
  assert.equal(decodedParam(t.href, 'query'), TRICKY + ', Chennai');
  assert.equal(/<b>/.test(renderEjs(line, { o: { address_line: TRICKY, city: 'Chennai' } })), false, 'shown as text');
  for (const o of [{}, { state: 'Kerala' }, { pincode: '600001' }]) assert.equal(renderEjs(line, { o }).trim(), '', 'no street or city: nothing is shown, as before');
});

test('the order workflow page "Deliver to" opens Maps, and keeps its message when there is no address', () => {
  const src = read('views/admin/order-flow.ejs').split('\n');
  const i = src.findIndex((l) => l.includes('var deliverTo'));
  const piece = src[i] + '\n' + src[i + 1];
  const withAddr = renderEjs(piece, { order: CUSTOMER });
  const a = linkIn(withAddr);
  assert.equal(new URL(a.href).pathname, '/maps/search/');
  assert.equal(decodedParam(a.href, 'query'), FULL);
  assert.match(withAddr, /<b>📍 Deliver to:<\/b> <a /);
  assert.match(a.attrs, /target="_blank"/); assert.match(a.attrs, /rel="noopener"/);
  const none = renderEjs(piece, { order: {} });
  assert.equal(linkIn(none), null, 'no address, no link');
  assert.match(none, /No address on this order\. Ask the customer before you pack it\./);
  assert.equal(linkIn(renderEjs(piece, { order: { address_line: TRICKY } })).href.includes('<'), false);
  assert.equal(decodedParam(linkIn(renderEjs(piece, { order: { address_line: TRICKY } })).href, 'query'), TRICKY);
});

// ---------------------------------------------------------------- the pages themselves
test('the changed templates are well formed and use no colours of their own in the admin', () => {
  for (const f of ['views/partials/footer.ejs', 'views/admin/orders.ejs', 'views/admin/order-flow.ejs', 'views/contact.ejs']) assert.deepEqual(ejsProblems(read(f)), [], f);
  const adminLinks = [lineWith('views/admin/orders.ejs', 'o.address_line || o.city'), lineWith('views/admin/order-flow.ejs', 'var deliverTo').length ? read('views/admin/order-flow.ejs').split('\n').find((l) => l.includes('id="deliver-to"')) : ''];
  for (const l of adminLinks) { assert.equal(/#[0-9a-fA-F]{3,8}\b|rgb\(/.test(l), false, 'the admin look (and its dark mode) decides the colours'); assert.match(l, /color:inherit/); }
  assert.equal(/<%-\s*(deliverTo|_addr|settings\.contact_address)/.test(read('views/partials/footer.ejs') + read('views/admin/orders.ejs') + read('views/admin/order-flow.ejs')), false, 'an address is always written as text');
});
