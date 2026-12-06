// Buttons on the public pages: READ MORE on reviews, the two "Remove?" questions in My Account, the offer pop-up's ×.
// The website's security header blocks event handlers written inside a tag (onclick="...", onsubmit="..."), so a button written
// that way shows up but does nothing (and a "Remove" that was meant to ask first just deletes). Here those behaviours live in one
// small script in the footer / the pop-up's own script, and these tests make sure no page goes back to the blocked way.
// Checked without a browser; the real taps were tried in a browser with the site's real security header when this was fixed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
function walk(dir, ext, out = []) {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) walk(rel, ext, out); else if (e.name.endsWith(ext)) out.push(rel);
  }
  return out;
}
const footer = read('views/partials/footer.ejs');
const header = read('views/partials/header.ejs');
const card = read('views/partials/testimonial-card.ejs');

// ---------------------------------------------------------------- the whole site
// A handler written inside a tag: <button onclick="..."> (also inside a JS string that builds HTML, or set with setAttribute('onclick', ...)).
const EVENTS = 'click|dblclick|contextmenu|auxclick|submit|reset|change|input|invalid|select|key[a-z]+|mouse[a-z]+|wheel|focus[a-z]*|blur|load|error|abort|toggle|scroll|resize|touch[a-z]+|pointer[a-z]+|drag[a-z]*|drop|copy|cut|paste|play|pause|ended|animation[a-z]+|transition[a-z]+|beforeunload|unload|hashchange|popstate|pageshow|pagehide|message|storage|search|cancel|close';
const INLINE = new RegExp('(\\son(' + EVENTS + ')\\s*=\\s*["\'\\\\])|(setAttribute\\(\\s*["\']on(' + EVENTS + ')["\'])', 'i');
// Notes that only talk about the old way (comments) are not code. Only comments that clearly are comments are removed, so nothing real is hidden.
const withoutComments = (src) => src
  .replace(/<!--[\s\S]*?-->/g, '').replace(/<%#[\s\S]*?%>/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^[ \t]*|[;{}][ \t]*)\/\/[^\n]*/gm, '$1');

test('no page and no browser script anywhere on the site uses onclick="..." / onsubmit="..." style attributes', () => {
  const files = [...walk('views', '.ejs'), ...walk('public/js', '.js')];
  assert.ok(files.length > 100, 'scanned ' + files.length + ' files');
  const offenders = files.filter((f) => INLINE.test(withoutComments(read(f))));
  assert.deepEqual(offenders, [], 'these still rely on a handler written inside a tag (blocked by the security header)');
});

test('the check above catches what it should, and leaves ordinary code and notes alone', () => {
  const bad = ['<button onclick="go()">', '<form onsubmit="return confirm(\'x\')">', '<a href="#" onClick=\'x()\'>', '<input oninput="f()">', '<div\n  onmouseover="x()">',
    "el.innerHTML = '<a onclick=\\'x()\\'>'", "b.setAttribute('onclick', 'x()')", '<img src="a.png" onerror="this.remove()">', '<details ontoggle="x()">'];
  for (const s of bad) assert.ok(INLINE.test(withoutComments(s)), 'should be caught: ' + s);
  const fine = ['<button id="go" data-confirm="x">', 'el.onclick = function () {};', "el.addEventListener('click', go);", 'var only = "x";', 'var once = \'y\';',
    '<!-- <button onclick="go()"> -->', '// was onclick="go()" before', '  x = 1; // was onclick="go()" before', '/* onsubmit="x()" */', '<%# onclick="x()" %>',
    '<a href="https://example.com/a?b=1" class="x">'];
  for (const s of fine) assert.ok(!INLINE.test(withoutComments(s)), 'should be left alone: ' + s);
  // text after a comment-looking "//" on the same line as real markup is NOT hidden
  assert.ok(INLINE.test(withoutComments('<p>a // b</p> <button onclick="go()">')));
});

test('every public page that uses data-confirm also has the footer that handles it', () => {
  const users = walk('views', '.ejs').filter((f) => !f.startsWith('views/admin/') && !f.startsWith('views/partials/') && /data-confirm/.test(read(f)));
  assert.ok(users.includes('views/account/addresses.ejs') && users.includes('views/account/gift-reminders-account.ejs'));
  for (const f of users) assert.match(read(f), /include\('(\.\.\/)?partials\/footer'\)/, f + ' has no footer, so its "Are you sure?" would never be asked');
  // admin pages have their own script for it
  assert.match(read('public/js/admin-actions.js'), /data-confirm/);
});

// ---------------------------------------------------------------- the pages
test('review card: READ MORE is a plain button (no inline code), shown only for long reviews', () => {
  assert.match(card, /<button type="button" class="read-more" aria-expanded="false">READ MORE<\/button>/);
  assert.ok(!INLINE.test(card));
  assert.match(card, /const needsReadMore = t\.message\.length > 140;/);
});

test('My Account: the two "Remove" buttons ask first, through data-confirm', () => {
  const addresses = read('views/account/addresses.ejs'), reminders = read('views/account/gift-reminders-account.ejs');
  assert.match(addresses, /action="\/account\/addresses\/<%= a\.id %>\/delete" method="POST" style="display:inline;" data-confirm="Remove this address\?">/);
  assert.match(reminders, /action="\/account\/gift-reminders\/<%= r\.id %>\/delete" method="POST" style="display:inline;" data-confirm="Remove this reminder\?">/);
  for (const src of [addresses, reminders]) assert.match(src, /<%- include\('\.\.\/partials\/footer'\) %>/);
});

test('offer pop-up: × has an id and its own handler; tapping the dark background and Escape still close it', () => {
  assert.match(header, /<button type="button" id="offerPopupClose" aria-label="Close"/);
  assert.match(header, /document\.getElementById\('offerPopupClose'\)/);
  assert.match(header, /closeBtn\.addEventListener\('click', closeOfferPopup\)/);
  assert.match(header, /overlay\.addEventListener\('click'/);
  assert.match(header, /e\.key === 'Escape'\) closeOfferPopup\(\)/);
  assert.ok(!/onclick="closeOfferPopup/.test(header));
});

// ---------------------------------------------------------------- the footer script, run against a tiny stand-in for the page
function runFooter() {
  const src = [...footer.matchAll(/<script>([\s\S]*?)<\/script>/g)].find((m) => m[1].includes('READ LESS'));
  assert.ok(src, 'the footer has the script');
  const listeners = {}; const asked = []; let answer = true;
  const document = { addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); } };
  const window = { confirm: (q) => { asked.push(q); return answer; } };
  new Function('document', 'window', src[1])(document, window);
  return { asked, answer: (a) => { answer = a; }, fire: (type, e) => (listeners[type] || []).forEach((fn) => fn(e)), types: Object.keys(listeners) };
}
function reviewCard() {
  const classes = new Set(['testimonial']); const attrs = { 'aria-expanded': 'false' };
  const cardEl = { classList: { toggle: (c) => { if (classes.has(c)) { classes.delete(c); return false; } classes.add(c); return true; }, contains: (c) => classes.has(c) } };
  const btn = { textContent: 'READ MORE', closest: (sel) => (sel === '.read-more' ? btn : sel === '.testimonial' ? cardEl : null), setAttribute: (k, v) => { attrs[k] = v; } };
  return { btn, classes, attrs };
}

test('footer script: READ MORE opens the review and says READ LESS; tapping again closes it', () => {
  const f = runFooter(); const c = reviewCard();
  assert.deepEqual(f.types.sort(), ['click', 'submit']);
  f.fire('click', { target: c.btn });
  assert.ok(c.classes.has('expanded')); assert.equal(c.btn.textContent, 'READ LESS'); assert.equal(c.attrs['aria-expanded'], 'true');
  f.fire('click', { target: c.btn });
  assert.ok(!c.classes.has('expanded')); assert.equal(c.btn.textContent, 'READ MORE'); assert.equal(c.attrs['aria-expanded'], 'false');
});

test('footer script: taps on anything else do nothing', () => {
  const f = runFooter(); const c = reviewCard();
  f.fire('click', { target: { closest: () => null } });
  f.fire('click', { target: {} });
  f.fire('click', { target: null });
  assert.ok(!c.classes.has('expanded'));
  // a READ MORE button that is not inside a review card is ignored too
  const lonely = { textContent: 'READ MORE', closest: () => null, setAttribute() { throw new Error('should not be touched'); } };
  f.fire('click', { target: lonely });
  assert.equal(lonely.textContent, 'READ MORE');
});

test('footer script: a form marked data-confirm asks first; No stops it, Yes lets it go', () => {
  const f = runFooter();
  const form = { getAttribute: (k) => (k === 'data-confirm' ? 'Remove this address?' : null) };
  let stopped = 0; const ev = { target: form, preventDefault() { stopped++; } };
  f.answer(false); f.fire('submit', ev);
  assert.deepEqual(f.asked, ['Remove this address?']); assert.equal(stopped, 1, 'answering No stops the form');
  f.answer(true); f.fire('submit', ev);
  assert.equal(f.asked.length, 2); assert.equal(stopped, 1, 'answering Yes lets it go');
});

test('footer script: a form without data-confirm is never questioned', () => {
  const f = runFooter(); let stopped = 0;
  f.fire('submit', { target: { getAttribute: () => null }, preventDefault() { stopped++; } });
  f.fire('submit', { target: {}, preventDefault() { stopped++; } });
  assert.deepEqual(f.asked, []); assert.equal(stopped, 0);
});

test('footer: the script is plain (no globals) and comes before main.js; the CSRF script is still there', () => {
  assert.match(footer, /\(function \(\) \{\n    \/\/ "READ MORE" \/ "READ LESS" on a review card/);
  assert.ok(footer.indexOf('READ LESS') < footer.indexOf('/public/js/main.js'));
  assert.match(footer, /i\.name = '_csrf';/);
  assert.equal([...footer.matchAll(/<script>/g)].length, 2, 'the CSRF script plus this one');
});
