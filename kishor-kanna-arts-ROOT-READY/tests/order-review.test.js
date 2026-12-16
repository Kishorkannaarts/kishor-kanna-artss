// The Review step of the order form: five cards (artwork, photo and notes, details, delivery, price), each with an Edit button that
// leads to the step holding those fields, a "Back to review" shortcut, and every filled-in value (gift message, ready-by date, photo).
// The page script runs in the browser, so these checks read views/order.ejs: the markup, the script, and that the two agree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'views', 'order.ejs'), 'utf8');

function ejsProblems(text) {
  const re = /(<%%|%%>|<%=|<%-|<%_|<%#|<%|%>|-%>|_%>)/g;
  const out = []; let m, open = null;
  const line = (i) => text.slice(0, i).split('\n').length;
  while ((m = re.exec(text))) {
    const t = m[0];
    if (t === '<%%' || t === '%%>') continue;
    if (/^<%[=\-_#]?$/.test(t)) { if (open) out.push('line ' + line(m.index) + ': "' + t + '" opens inside the tag from line ' + open); open = line(m.index); }
    else { if (!open) out.push('line ' + line(m.index) + ': stray "' + t + '" in plain text'); open = null; }
  }
  if (open) out.push('tag from line ' + open + ' never closed');
  return out;
}

// ---- cut the page into its pieces
const at = (needle) => { const i = src.indexOf(needle); assert.ok(i !== -1, 'found: ' + needle); return i; };
const p1 = at('<div class="wizard-panel active" data-panel="1">');
const p2 = at('<div class="wizard-panel" data-panel="2">');
const p3 = at('<div class="wizard-panel" data-panel="3">');
const p4 = at('id="orderPreview"');
const panelOf = (i) => (i < p2 ? 1 : i < p3 ? 2 : i < p4 ? 3 : 4);
const markupEnd = at('<p class="sub" id="paymentNote"');
const review = src.slice(p4, markupEnd);
const hAt = src.indexOf("reviewOrderBtn.addEventListener('click'");
const scriptStart = src.lastIndexOf('<script>', hAt);
const script = src.slice(scriptStart, src.indexOf('</script>', hAt));
const handler = script.slice(script.indexOf("reviewOrderBtn.addEventListener('click'"), script.indexOf("// ---- Submit"));

// the first place a form field of this name is written in the three form steps
const fieldPanel = (name) => {
  const re = new RegExp('<(?:input|select|textarea)[^>]*name="' + name + '"');
  const m = re.exec(src.slice(p1, p4));
  assert.ok(m, 'field in the form: ' + name);
  return panelOf(p1 + m.index);
};

test('the page is well formed', () => {
  assert.deepEqual(ejsProblems(src), []);
});

// ---------------------------------------------------------------- the cards
const CARDS = [
  { id: 'rvArtH', title: 'Your artwork', step: 1, fields: ['art_type', 'size', 'faces_count', 'frame', 'custom_requirements'] },
  { id: 'rvPhotoH', title: 'Photo & notes', step: 2, fields: ['reference_image', 'notes', 'gift_message'] },
  { id: 'rvYouH', title: 'Your details', step: 1, fields: ['name', 'phone', 'email'] },
  { id: 'rvDelH', title: 'Delivery', step: 3, fields: ['address_line', 'city', 'state', 'pincode', 'delivery_date', 'express'] },
  { id: 'rvPriceH', title: 'Price', step: 1, fields: ['coupon_code', 'country'] }
];

test('the review has the five cards, in the order of the steps, each with one Edit button', () => {
  const cards = review.match(/<section class="rv-card"[\s\S]*?<\/section>/g) || [];
  assert.equal(cards.length, 5);
  CARDS.forEach((c, i) => {
    assert.match(cards[i], new RegExp('<h4 id="' + c.id + '">' + c.title.replace('&', '&amp;') + '</h4>'), c.title);
    assert.match(cards[i], new RegExp('aria-labelledby="' + c.id + '"'));
    const edits = cards[i].match(/<button type="button" class="rv-edit" data-edit="(\d)" aria-label="[^"]+">Edit<\/button>/g) || [];
    assert.equal(edits.length, 1, c.title + ' has one Edit button with a spoken label');
    assert.match(edits[0], new RegExp('data-edit="' + c.step + '"'), c.title + ' edits step ' + c.step);
  });
});

test('every Edit button leads to the step that really holds the fields shown in that card', () => {
  for (const c of CARDS) for (const f of c.fields) assert.equal(fieldPanel(f), c.step, c.title + ': "' + f + '" is on step ' + fieldPanel(f) + ', not ' + c.step);
});

test('the review shows every thing the customer typed: gift message and occasion included', () => {
  for (const id of ['pv_art', 'pv_frame', 'pv_faces', 'pv_occasion', 'pv_photo', 'pv_notes', 'pv_gift', 'pv_name', 'pv_phone', 'pv_email', 'pv_address', 'pv_date', 'pv_ready', 'pv_breakdown', 'pv_price', 'pv_coupon']) {
    assert.match(review, new RegExp('id="' + id + '"'), id + ' is on the page');
  }
  for (const id of ['pv_express_row', 'pv_custom_row', 'pv_faces_row', 'pv_occasion_row', 'pv_photo_row', 'pv_notes_row', 'pv_gift_row', 'pv_ready_row', 'pv_coupon_row', 'pv_photo_card']) {
    assert.match(review, new RegExp('id="' + id + '"'), id + ' (a row that can hide) is on the page');
  }
});

test('every review value the script fills in has a place on the page, and no place is left empty', () => {
  const written = new Set();
  handler.replace(/\b(?:set|show)\('(pv_[a-z_]+)'/g, (_, id) => { written.add(id); return ''; });
  handler.replace(/getElementById\('(pv_[a-z_]+)'\)/g, (_, id) => { written.add(id); return ''; });
  assert.ok(written.size >= 20, 'the script fills many values: ' + written.size);
  for (const id of written) assert.match(review, new RegExp('id="' + id + '"'), 'the script writes ' + id + ' but the page has no such id');
  const valueIds = (review.match(/<(?:dd|strong|img|span)[^>]*id="(pv_[a-z_]+)"/g) || []).map((x) => /id="([^"]+)"/.exec(x)[1]);
  for (const id of valueIds) assert.ok(written.has(id), id + ' is on the page but the script never fills it');
});

// ---------------------------------------------------------------- the script
test('the date lines: the preferred date as words, and the ready-by date from the same rule as the Delivery step', () => {
  assert.match(handler, /set\('pv_date', dateInput && dateInput\.value \? dayText\(dateInput\.value\) : 'No preference'\)/);
  assert.match(script, /timeZone: 'UTC'/, 'a date is shown as the day chosen, with no time zone shift');
  assert.match(handler, /const rule = dateRule\(\);/);
  assert.match(handler, /rule\.custom \? 'We confirm the date together with your price\.'/);
  assert.match(handler, /'About ' \+ rule\.label/);
  assert.match(handler, /show\('pv_ready_row', !!rule\)/, 'no rule (switched off, or a ready-made original): no line');
});

test('the photo: the compressed copy first, the chosen file next, an honest note when there is none, nothing for a ready-made original', () => {
  const i1 = handler.indexOf('compressedImageDataInput.value) { pvPhoto.src');
  const i2 = handler.indexOf('else if (chosenFile)');
  const i3 = handler.indexOf("getElementById('pv_nophoto').style.display = 'inline'");
  assert.ok(i1 !== -1 && i2 > i1 && i3 > i2, 'compressed copy, then file, then the "no photo" note');
  assert.match(handler, /show\('pv_photo_row', !IS_ORIGINAL\)/);
  assert.match(handler, /if \(!IS_ORIGINAL\) \{/);
  assert.match(handler, /show\('pv_photo_card', !IS_ORIGINAL \|\| !!notes \|\| !!gift\)/);
  assert.match(review, /No photo added yet\. You can send it on WhatsApp after ordering\./);
});

test('text from the customer is written as plain text, never as page code', () => {
  assert.equal(/innerHTML/.test(handler), false, 'no innerHTML in the review code');
  assert.match(handler, /const set = function \(id, text\) \{ document\.getElementById\(id\)\.textContent = text; \};/);
});

test('Edit goes back to the right step and shows the "Back to review" shortcut; any other way into review hides it', () => {
  assert.match(script, /function editFromReview\(n\) \{[\s\S]*?orderPreview\.style\.display = 'none';[\s\S]*?orderFields\.style\.display = 'block';[\s\S]*?backBar\.hidden = false;[\s\S]*?goToStep\(n\);/);
  assert.match(script, /document\.querySelectorAll\('\.rv-edit'\)\.forEach\(function \(b\) \{ b\.addEventListener\('click', function \(\) \{ editFromReview\(parseInt\(b\.dataset\.edit, 10\)\); \}\); \}\);/);
  assert.match(script, /if \(editOrderBtn\) editOrderBtn\.addEventListener\('click', function \(\) \{ editFromReview\(3\); \}\);/, 'the old "Edit Details" button keeps working');
  assert.match(handler, /backBar\.hidden = true;/, 'the shortcut disappears once the review is shown again');
  assert.match(src, /<div class="rv-back" id="backToReview" hidden>/);
  assert.match(src, /\.rv-back\[hidden\] \{ display: none; \}/, 'the CSS does not override the hidden attribute');
});

test('"Back to review" checks all three steps in order, stops on the first missing field, and never does nothing silently', () => {
  const fn = script.slice(script.indexOf('function backToReview()'), script.indexOf("document.getElementById('backToReviewBtn')"));
  assert.match(fn, /for \(const n of \['1', '2', '3'\]\)/);
  assert.match(fn, /!f\.disabled && f\.willValidate && !f\.checkValidity\(\)/);
  assert.match(fn, /goToStep\(parseInt\(n, 10\)\); bad\.reportValidity\(\); return;/);
  assert.match(fn, /if \(reviewOrderBtn\.disabled\) \{ goToStep\(3\); return; \}/, 'a date that is not possible sends them to the Delivery step, where the warning is');
  assert.match(fn, /reviewOrderBtn\.click\(\);/);
  assert.match(script, /getElementById\('backToReviewBtn'\)\.addEventListener\('click', backToReview\)/);
});

test('the review is still built from the same price rule as the order, and the confirm button and payment note are unchanged', () => {
  assert.match(handler, /const pvR = calcNow\(\);/);
  assert.match(handler, /renderBreakdown\(pvTable, pvR\)/);
  assert.match(handler, /'To be confirmed — we will quote you before work starts'/);
  assert.match(handler, /getElementById\('confirmOrderBtn'\)\.textContent = 'Confirm & Place Order'/);
  assert.match(src, /Nothing is charged now\. After we confirm your order you will get the UPI payment details by email and WhatsApp\./);
  assert.match(src, /id="confirmOrderBtn">Confirm &amp; Place Order<\/button>/);
});

test('review colours come from the site\'s variables, and the styles are small-screen safe', () => {
  const css = review.slice(review.indexOf('<style>'), review.indexOf('</style>'));
  assert.ok(css.length > 500);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/var\(--[a-z-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '')), false, 'every colour is a site variable (the fallback inside var() is allowed)');
  assert.match(css, /@media \(max-width: 420px\) \{ \.rv-row \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(css, /overflow-wrap: anywhere/, 'a long address or email wraps instead of pushing the page sideways');
  assert.match(css, /\.rv-photo \{[^}]*max-width: 140px/);
});
