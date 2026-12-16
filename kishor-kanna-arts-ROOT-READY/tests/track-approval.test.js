// Track Order: a finished artwork that is waiting for the customer's approval comes FIRST on the page, with a friendly hello.
// Once approved (or if there is nothing to approve) the same box stays where it always was, inside "Order Details".
// views/track-order.ejs includes views/partials/artwork-review.ejs exactly once per page: at the top, or in place, never both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const page = read('views/track-order.ejs');
const box = read('views/partials/artwork-review.ejs');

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

// ---- the page's own rule, taken from the page itself and run on sample orders
const ruleCode = (() => {
  const m = /<%\s*\/\/[^\n]*\n\s*(var _cancelled[\s\S]*?var _awaiting[^\n]*)\n\s*%>/.exec(page);
  assert.ok(m, 'the approval rule is on the page');
  return m[1];
})();
const awaiting = (order, journey) => {
  const hasJourney = !!(journey && journey.mode);
  return new Function('order', 'hasJourney', 'journey', ruleCode + '; return _awaiting;')(order, hasJourney, journey);
};
const topCondition = /<% if \((_awaiting)\) \{ %><%- include\('partials\/artwork-review', \{ top: true \}\) %><% \} %>/.exec(page);
const placeCondition = /<% if \(([^)]*?)\) \{ %><%- include\('partials\/artwork-review', \{ top: false \}\) %><% \} %>/.exec(page);
const placeShows = (order, journey) => {
  const hasJourney = !!(journey && journey.mode);
  return new Function('order', 'hasJourney', 'journey', ruleCode + '; return !!(' + placeCondition[1] + ');')(order, hasJourney, journey);
};

const FINAL = 'https://res.cloudinary.com/x/image/upload/v1/final.jpg';
const FLOW = { mode: 'flow' };

test('the page is well formed and includes the box once at the top and once in place', () => {
  assert.deepEqual(ejsProblems(page), []);
  assert.deepEqual(ejsProblems(box), []);
  assert.ok(topCondition, 'top include');
  assert.ok(placeCondition, 'in-place include');
  assert.equal((page.match(/include\('partials\/artwork-review'/g) || []).length, 2);
  assert.equal((box.match(/id="artwork-review"/g) || []).length, 1, 'one anchor in the box, so one per page');
});

test('a finished artwork that is not yet approved goes first; nothing else does', () => {
  assert.equal(awaiting({ final_artwork_image: FINAL }, FLOW), true);
  assert.equal(awaiting({ final_artwork_image: FINAL, status: 'Artwork Sent - Awaiting Confirmation' }, FLOW), true);
  assert.equal(awaiting({ final_artwork_image: FINAL }, null), true, 'an older order with no journey still gets it first');
  assert.equal(awaiting({}, FLOW), false, 'no finished photo yet');
  assert.equal(awaiting({ final_artwork_image: '' }, FLOW), false);
  assert.equal(awaiting({ final_artwork_image: FINAL, customer_confirmed: true }, FLOW), false, 'approved: back in its old place');
  assert.equal(awaiting({ final_artwork_image: FINAL, status: 'Cancelled' }, FLOW), false);
  assert.equal(awaiting({ final_artwork_image: FINAL }, { mode: 'cancelled' }), false);
  assert.equal(awaiting({ final_artwork_image: FINAL }, { mode: 'refund' }), false);
});

test('the box is on the page exactly once whenever there is a finished photo, and never when there is none', () => {
  const orders = [{}, { final_artwork_image: FINAL }, { final_artwork_image: FINAL, customer_confirmed: true }, { final_artwork_image: FINAL, status: 'Cancelled' },
    { final_artwork_image: FINAL, status: 'Delivered' }, { final_artwork_image: '' }, { final_artwork_image: null, customer_confirmed: true }];
  for (const o of orders) for (const j of [FLOW, null, { mode: 'cancelled' }, { mode: 'refund' }]) {
    const top = awaiting(o, j), place = placeShows(o, j);
    assert.equal(top && place, false, 'never twice: ' + JSON.stringify(o) + ' ' + JSON.stringify(j));
    assert.equal(top || place, !!o.final_artwork_image, 'once if there is a photo, never if not: ' + JSON.stringify(o) + ' ' + JSON.stringify(j));
  }
});

test('at the top it comes before the progress journey; in place it is inside Order Details', () => {
  const topAt = page.indexOf("{ top: true }");
  const journeyAt = page.indexOf("include('partials/track-journey'");
  const detailsAt = page.indexOf('id="order-details"');
  const placeAt = page.indexOf("{ top: false }");
  assert.ok(topAt !== -1 && topAt < journeyAt, 'top box before the journey');
  assert.ok(detailsAt !== -1 && placeAt > detailsAt, 'in-place box after the Order Details card opens');
  assert.ok(page.indexOf('var _awaiting') < topAt, 'the rule is worked out before it is used');
});

// ---- the box
test('the hello uses the first name only, safely, and falls back politely', () => {
  const first = (name) => new Function('order', "var _first = String(order && order.name || '').trim().split(/\\s+/)[0] || ''; return _first || 'there';")({ name });
  assert.match(box, /var _first = String\(order && order\.name \|\| ''\)\.trim\(\)\.split\(\/\\s\+\/\)\[0\] \|\| '';/);
  assert.equal(first('Meera Rao'), 'Meera');
  assert.equal(first('  Ravi   Kumar '), 'Ravi');
  assert.equal(first(''), 'there');
  assert.equal(first(null), 'there');
  assert.equal(first(undefined), 'there');
  assert.match(box, /Hi <%= _first \|\| 'there' %>,/, 'written with <%= so the name is escaped');
  assert.equal(/<%-\s*_first/.test(box), false);
});

test('the top version has its own heading and styles; the in-place version keeps "Your Finished Artwork"', () => {
  assert.match(box, /var _top = \(typeof top !== 'undefined' && top === true\);/);
  assert.match(box, /class="track-artwork-box<%= _top \? ' aw-top' : '' %>"/);
  assert.match(box, /<% if \(_top\) \{ %>[\s\S]*?<h2 class="aw-title">Your artwork is ready!<\/h2>[\s\S]*?<% \} else \{ %>\s*<h3 style="margin-top:0;">Your Finished Artwork<\/h3>\s*<% \} %>/);
  assert.match(box, /#artwork-review\.aw-top \{/);
  assert.match(box, /\.aw-title \{[^}]*text-align: left/, 'the site\'s heading rules do not centre it');
});

test('nothing the customer could do before is lost: confirm, adjustment request and the emailed-code check are all still in the box', () => {
  for (const action of ['/track-order/confirm', '/track-order/revision', '/track-order/otp/send', '/track-order/otp/verify']) {
    assert.ok(box.includes('action="' + action + '" method="POST"'), 'the form that posts to exactly ' + action);
  }
  for (const needle of ['Confirm Artwork', 'Request a minor adjustment', 'name="revision_message"', 'otpNeeded', 'order.customer_confirmed']) {
    assert.ok(box.includes(needle), needle);
  }
  assert.equal(page.includes('/track-order/confirm'), false, 'the forms live only in the box (one copy)');
  assert.equal(/Please review the photo above/.test(box), false, 'it no longer says "above" (the photo is beside the words on a laptop)');
});

test('colours in the new styles are the site\'s own variables', () => {
  const css = box.slice(box.indexOf('/* Waiting for approval'), box.indexOf('</style>'));
  assert.ok(css.length > 400);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/var\(--[a-z-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '')), false);
  assert.match(css, /var\(--gold,/);
});
