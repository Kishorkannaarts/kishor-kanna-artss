// "Print / Save as PDF" on the customer invoice and on the course certificate.
// The live site's security settings block event handlers written inside a tag (onclick="..."), so a button written that way
// shows but does nothing. These two buttons are wired by a small script instead. Checked without a browser; the real click was
// tried in a browser with the site's real security header when this was fixed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const PAGES = { 'views/account/invoice.ejs': read('views/account/invoice.ejs'), 'views/certificate.ejs': read('views/certificate.ejs') };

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

// A tiny stand-in for EJS: <% code %>, <%= escaped %>, <%- raw %> and include().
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
const include = (locals) => (file, data) => renderEjs(read('views/partials/' + path.basename(file) + '.ejs'), Object.assign({}, locals, data, { include: include(locals) }));

const settings = { site_name: 'Test Arts', contact_address: 'Chennai', contact_email: 'a@b.c', contact_phone: '98' };
const order = { id: 'o1', order_code: 'KKA-840217-ZH91E', created_at: '2026-12-01T10:00:00Z', name: 'Asha Rao', address_line: '12 MG Road', city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', country: 'India', phone: '9876543210', status: 'Customer Confirmed', art_type: 'Graphite Pencil Art', size: 'A3', estimated_price: 2500, advance_amount: 1250, advance_paid: true, balance_amount: 1250, balance_paid: false, order_type: 'commission' };

for (const [file, src] of Object.entries(PAGES)) {
  test(file + ': balanced EJS tags', () => { assert.deepEqual(ejsProblems(src), []); });

  test(file + ': the Print button works under the site security settings (no inline handler; wired by a script after it)', () => {
    const markup = src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<%[\s\S]*?%>/g, '');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(markup), 'inline onclick / onsubmit ... is blocked on the live site');
    assert.equal(src.split('id="printBtn"').length - 1, 1, 'exactly one Print button');
    assert.match(src, /<button[^>]*type="button"[^>]*id="printBtn"|<button[^>]*id="printBtn"[^>]*type="button"/);
    const script = /<script>([\s\S]*?)<\/script>/.exec(src);
    assert.ok(script, 'a small script wires the button');
    assert.match(script[1], /getElementById\('printBtn'\)/);
    assert.match(script[1], /addEventListener\('click', function \(\) \{ window\.print\(\); \}\)/);
    assert.ok(src.indexOf('<script>') > src.indexOf('id="printBtn"'), 'the script comes after the button it wires');
    assert.equal(src.split('<script>').length - 1, 1);
  });
}

test('the invoice page still shows the customer, the order and the totals (with and without a price breakdown)', () => {
  const base = { settings, order, artwork: null };
  const plain = renderEjs(PAGES['views/account/invoice.ejs'], Object.assign({ include: include(base) }, base));
  for (const text of ['Test Arts', 'KKA-840217-ZH91E', 'Asha Rao', 'Graphite Pencil Art', 'Print / Save as PDF', 'Back to Orders', 'Certificate of Authenticity']) assert.ok(plain.includes(text), text);
  assert.ok(plain.includes('₹2,500') && plain.includes('₹1,250'));
  assert.ok(!plain.includes('₹2500') && !plain.includes('₹1250'), 'every amount uses one style (₹2,500), not a mix of ₹2500 and ₹1,250');
  const withBreakdown = Object.assign({}, order, { price_breakdown: { art_base: 2500, shipping: 0, total: 2500 } });
  const ctx = { settings, order: withBreakdown, artwork: null };
  const html = renderEjs(PAGES['views/account/invoice.ejs'], Object.assign({ include: include(ctx) }, ctx));
  assert.ok(html.includes('class="price-breakdown"') && html.includes('id="printBtn"'));
});

test('invoice amounts: Indian grouping for big numbers, and a plain dash (not "₹0" or "₹—") when no price is set', () => {
  const show = (o) => { const ctx = { settings, order: o, artwork: null }; return renderEjs(PAGES['views/account/invoice.ejs'], Object.assign({ include: include(ctx) }, ctx)); };
  const big = show(Object.assign({}, order, { estimated_price: 125000, advance_amount: 62500, balance_amount: 62500 }));
  assert.ok(big.includes('₹62,500'));
  if ((125000).toLocaleString('en-IN') === '1,25,000') assert.ok(big.includes('₹1,25,000'), 'lakhs are grouped the Indian way');
  const none = show(Object.assign({}, order, { estimated_price: 0, advance_amount: 0, balance_amount: 0 }));
  assert.ok(!none.includes('₹—') && !none.includes('₹0') && none.includes('>—<'));
});

test('the certificate page still shows the student and the course', () => {
  const ctx = { settings, course: { slug: 'pencil-basics', title: 'Pencil basics' }, student: 'Asha Rao', date: '1 December 2026', certId: 'KKA-CERT-1' };
  const html = renderEjs(PAGES['views/certificate.ejs'], ctx);
  for (const text of ['Certificate of Completion', 'Asha Rao', 'Pencil basics', 'KKA-CERT-1', 'Print / Save as PDF', '/learn/pencil-basics']) assert.ok(html.includes(text), text);
});
