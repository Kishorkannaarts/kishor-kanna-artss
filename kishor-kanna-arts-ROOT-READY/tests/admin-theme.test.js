// The admin panel's light / dark mode and its small button behaviours.
//  - every admin page loads the stylesheet and the theme script in its <head> (so the right colours are on before anything is drawn)
//  - dark and light define the same colour names, and every text colour is easy to read on its background in BOTH modes
//  - the switch remembers your choice, follows the phone/computer setting until you choose, and never crashes in a private window
//  - no admin page uses onclick="..." style attributes (the website's security header blocks them, so they did nothing)
//  - Delete buttons ask first, the order status drop-down asks first, Edit / Cancel show and hide rows (public/js/admin-actions.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const VIEWS = path.join(ROOT, 'views/admin');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const pages = fs.readdirSync(VIEWS).filter((f) => f.endsWith('.ejs')).map((f) => ({ name: f, src: read('views/admin/' + f) }));
const allAdminViews = walk(VIEWS).filter((f) => f.endsWith('.ejs')).map((f) => ({ name: path.relative(VIEWS, f), src: fs.readFileSync(f, 'utf8') }));

// ================================================================== every page has the stylesheet and the theme script
test('every admin page loads the stylesheet and the theme script in its <head>, with the same version number', () => {
  assert.ok(pages.length > 40, 'admin pages found: ' + pages.length);
  const versions = new Set();
  pages.forEach((p) => {
    const head = (/<head[\s\S]*?<\/head>/.exec(p.src) || [''])[0];
    assert.ok(head, p.name + ' has a <head>');
    const css = /\/public\/css\/admin\.css\?v=(\d+)/.exec(head);
    assert.ok(css, p.name + ' loads admin.css with a version number');
    versions.add(css[1]);
    const theme = /<script src="\/public\/js\/admin-theme\.js\?v=\d+"><\/script>/.exec(head);
    assert.ok(theme, p.name + ' loads admin-theme.js in the head, without async or defer (so there is no flash of the wrong colours)');
  });
  assert.equal(versions.size, 1, 'all pages use one stylesheet version: ' + Array.from(versions).join(', '));
});

test('the sidebar has the switch (laptop) and the corner button (phone) and loads the button script; the login page has the switch too', () => {
  const side = read('views/admin/partials/sidebar.ejs');
  assert.match(side, /include\('theme-toggle'/);
  assert.match(side, /theme-fab/, 'phone button');
  assert.match(side, /\/public\/js\/admin-actions\.js\?v=\d+/);
  const toggle = read('views/admin/partials/theme-toggle.ejs');
  assert.match(toggle, /data-theme-toggle/);
  assert.match(toggle, /tt-sun/);
  assert.match(toggle, /tt-moon/);
  assert.match(toggle, /tt-text/);
  assert.match(read('views/admin/login.ejs'), /include\('partials\/theme-toggle'/);
});

test('every page that uses the button behaviours has the script that does them', () => {
  const attr = /\bdata-(confirm|confirm-change|show|hide|remove)=/;
  const users = allAdminViews.filter((v) => attr.test(v.src));
  assert.ok(users.length >= 20, 'pages using them: ' + users.length);
  users.forEach((v) => {
    const loads = /partials\/sidebar/.test(v.src) || /admin-actions\.js/.test(v.src);
    assert.ok(loads, v.name + ' uses data-confirm / data-show but never loads admin-actions.js');
  });
});

test('no admin page uses onclick="..." or any other inline event attribute (the security header ignores them)', () => {
  const inline = /\son(click|submit|change|input|load|error|focus|blur|keyup|keydown|keypress|mouseover|mouseout|dblclick|toggle|reset|select)\s*=\s*["'\\]/i;
  const bad = allAdminViews.filter((v) => inline.test(v.src)).map((v) => v.name);
  assert.deepEqual(bad, []);
});

// ================================================================== colours: both modes define the same names, and text is readable
function tokens(block) {
  const out = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const css = read('public/css/admin.css');
const darkBlock = /(^|\n):root\s*\{([\s\S]*?)\n\}/.exec(css);
const lightBlock = /:root\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/.exec(css);
assert.ok(darkBlock && lightBlock, 'admin.css has a dark block and a light block');
const DARK = tokens(darkBlock[2]);
const LIGHT = tokens(lightBlock[1]);

test('light mode re-declares every colour that dark mode declares (no dark colour is left behind)', () => {
  const left = Object.keys(DARK).filter((k) => !(k in LIGHT) && k !== '--radius');
  assert.deepEqual(left, []);
  assert.equal(/color-scheme:\s*dark/.test(darkBlock[2]), true, 'dark tells the browser to draw its own boxes dark');
  assert.equal(/color-scheme:\s*light/.test(lightBlock[1]), true, 'light tells the browser to draw its own boxes light');
});

const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const rgb = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const lum = (h) => { const [r, g, b] = rgb(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const PAIRS = [
  // [text colour, on this background]
  ['--text', '--bg'], ['--text', '--panel'], ['--text', '--panel-2'], ['--text', '--panel-3'],
  ['--text-strong', '--bg'], ['--text-strong', '--panel'],
  ['--muted', '--bg'], ['--muted', '--panel'], ['--muted', '--panel-2'],
  ['--nav-text', '--panel'],
  ['--link', '--bg'], ['--link', '--panel'], ['--link', '--panel-2'],
  ['--danger', '--panel'], ['--danger', '--bg'],
  ['--success', '--panel'], ['--success', '--bg'],
  ['--warn', '--panel'], ['--info', '--panel'],
  ['--on-accent', '--accent'],
  ['--ok-ink', '--ok-bg'], ['--warn-ink', '--warn-bg'], ['--info-ink', '--info-bg'], ['--bad-ink', '--bad-bg'],
  ['#ffffff', '--danger-fill'], ['#ffffff', '--success-fill']
];

[['dark', DARK], ['light', LIGHT]].forEach(([name, set]) => {
  test(name + ' mode: all ' + PAIRS.length + ' text-on-background pairs are easy to read (contrast 4.5 or more)', () => {
    const pick = (k) => (k.startsWith('#') ? k : (set[k] || DARK[k]));
    const weak = [];
    PAIRS.forEach(([fg, bg]) => {
      const a = pick(fg), b = pick(bg);
      assert.match(a, /^#[0-9a-f]{3,6}$/i, fg + ' is a plain colour in ' + name);
      assert.match(b, /^#[0-9a-f]{3,6}$/i, bg + ' is a plain colour in ' + name);
      const r = ratio(a, b);
      if (r < 4.5) weak.push(fg + ' (' + a + ') on ' + bg + ' (' + b + ') = ' + r.toFixed(2));
    });
    assert.deepEqual(weak, []);
  });
});

test('the two modes really look different (the page background and the cards swap)', () => {
  assert.ok(lum(DARK['--bg']) < 0.05, 'dark background is dark');
  assert.ok(lum(LIGHT['--bg']) > 0.7, 'light background is light');
  assert.ok(lum(LIGHT['--panel']) > lum(DARK['--panel']));
  assert.ok(lum(LIGHT['--text']) < 0.1 && lum(DARK['--text']) > 0.7);
});

test('colours are not hard-coded in the admin pages or the stylesheet (so light mode cannot be left with dark patches)', () => {
  // allowed: white text on solid red/green buttons, the white switch knob, black see-through page overlays, and white QR-code paper
  const strip = (s) => s.replace(/var\(--[a-z0-9-]+\s*,\s*#[0-9a-f]{3,8}\)/gi, 'var(--x)').replace(/&#\d+;/g, '');
  const offenders = [];
  allAdminViews.forEach((v) => {
    strip(v.src).split('\n').forEach((line, i) => {
      if (!/style=|<style/.test(line) && !/^\s*[.#a-z][^{]*\{[^}]*(color|background|border)/.test(line)) return;
      const m = /(#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\))/.exec(line);
      if (m && !/background:\s*#fff\b/.test(line)) offenders.push(v.name + ':' + (i + 1) + ' ' + m[1]);
    });
  });
  assert.deepEqual(offenders, []);
  const body = css.replace(darkBlock[0], '').replace(lightBlock[0], '');
  const loose = body.split('\n').filter((l) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(l) && !/^\s*--/.test(l) && !/color:\s*#fff;|background:\s*#fff;|rgba\(0,\s*0,\s*0|@import/.test(l));
  assert.deepEqual(loose.map((l) => l.trim().slice(0, 100)), []);
});

// ================================================================== the switch (public/js/admin-theme.js), in a pretend browser
function pageEnv({ saved, deviceLight = false, storageBroken = false } = {}) {
  const store = {};
  if (saved) store['kka-admin-theme'] = saved;
  const attrs = {};
  const docListeners = {}, winListeners = {}, mqlListeners = [];
  const labels = { textContent: '' };
  const button = {
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelector(sel) { return sel === '.tt-text' ? labels : null; }
  };
  const mql = { matches: deviceLight, addEventListener(type, fn) { if (type === 'change') mqlListeners.push(fn); } };
  const document = {
    documentElement: { getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = v; } },
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
    querySelectorAll: (sel) => (sel === '[data-theme-toggle]' ? [button] : [])
  };
  const window = { matchMedia: () => mql, addEventListener: (t, fn) => { (winListeners[t] = winListeners[t] || []).push(fn); } };
  const localStorage = storageBroken
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  vm.runInNewContext(read('public/js/admin-theme.js'), { window, document, localStorage });
  const clickOnSwitch = () => docListeners.click.forEach((fn) => fn({ target: { closest: (sel) => (sel === '[data-theme-toggle]' ? button : null) } }));
  const clickElsewhere = () => docListeners.click.forEach((fn) => fn({ target: { closest: () => null } }));
  return {
    theme: () => attrs['data-theme'], stored: () => store['kka-admin-theme'], button, labels,
    clickOnSwitch, clickElsewhere,
    deviceChanges(nowLight) { mql.matches = nowLight; mqlListeners.forEach((fn) => fn()); },
    otherTab(key, value) { (winListeners.storage || []).forEach((fn) => fn({ key, newValue: value })); },
    finishLoading() { (docListeners.DOMContentLoaded || []).forEach((fn) => fn()); }
  };
}

test('switch: the first visit follows the device (nothing is saved yet)', () => {
  assert.equal(pageEnv({ deviceLight: false }).theme(), 'dark');
  const light = pageEnv({ deviceLight: true });
  assert.equal(light.theme(), 'light');
  assert.equal(light.stored(), undefined, 'the device setting is followed, not saved');
});

test('switch: a saved choice beats the device, and a garbled saved value is ignored', () => {
  assert.equal(pageEnv({ saved: 'dark', deviceLight: true }).theme(), 'dark');
  assert.equal(pageEnv({ saved: 'light', deviceLight: false }).theme(), 'light');
  assert.equal(pageEnv({ saved: 'purple', deviceLight: true }).theme(), 'light');
});

test('switch: tapping it flips the mode and remembers it; tapping anywhere else does nothing', () => {
  const p = pageEnv({ deviceLight: false });
  p.clickElsewhere();
  assert.equal(p.theme(), 'dark');
  p.clickOnSwitch();
  assert.equal(p.theme(), 'light');
  assert.equal(p.stored(), 'light');
  p.clickOnSwitch();
  assert.equal(p.theme(), 'dark');
  assert.equal(p.stored(), 'dark');
});

test('switch: its words always say what a tap will do', () => {
  const p = pageEnv({ deviceLight: false });
  p.finishLoading();
  assert.equal(p.button.attrs['aria-label'], 'Switch to light mode');
  assert.equal(p.button.attrs.title, 'Switch to light mode');
  assert.equal(p.labels.textContent, 'Light mode');
  p.clickOnSwitch();
  assert.equal(p.button.attrs['aria-label'], 'Switch to dark mode');
  assert.equal(p.labels.textContent, 'Dark mode');
});

test('switch: while nothing is chosen it follows the device when that changes; after a choice it does not', () => {
  const p = pageEnv({ deviceLight: false });
  p.deviceChanges(true);
  assert.equal(p.theme(), 'light');
  p.clickOnSwitch();                         // chosen by hand: dark
  assert.equal(p.theme(), 'dark');
  p.deviceChanges(true);
  assert.equal(p.theme(), 'dark', 'your choice stays');
});

test('switch: another open admin tab changing it is followed; unrelated or invalid messages are ignored', () => {
  const p = pageEnv({ deviceLight: false });
  p.otherTab('kka-admin-theme', 'light');
  assert.equal(p.theme(), 'light');
  p.otherTab('something-else', 'dark');
  assert.equal(p.theme(), 'light');
  p.otherTab('kka-admin-theme', 'banana');
  assert.equal(p.theme(), 'light');
});

test('switch: in a private window (storage blocked) nothing crashes and it still switches', () => {
  const p = pageEnv({ storageBroken: true, deviceLight: false });
  assert.equal(p.theme(), 'dark');
  assert.doesNotThrow(() => p.clickOnSwitch());
  assert.equal(p.theme(), 'light');
});

test('switch: the public website keeps its own separate choice', () => {
  const src = read('public/js/admin-theme.js');
  assert.match(src, /kka-admin-theme/);
  assert.doesNotMatch(src, /['"]kka-theme['"]/, 'it must not read or write the website visitor key');
});

// ================================================================== the buttons (public/js/admin-actions.js), in a pretend page
function actionsEnv() {
  const listeners = {}, asked = [], nodes = {};
  let answer = true;
  const document = {
    addEventListener: (type, fn, capture) => { listeners[type] = { fn, capture: !!capture }; },
    getElementById: (id) => nodes[id] || null
  };
  const window = { confirm: (msg) => { asked.push(msg); return answer; } };
  vm.runInNewContext(read('public/js/admin-actions.js'), { window, document });
  const el = (tag, attrs, extra) => Object.assign({ tagName: tag, style: {}, getAttribute: (k) => (k in (attrs || {}) ? attrs[k] : null) }, extra || {});
  return {
    asked, listeners, setAnswer(v) { answer = v; },
    node(id, tag) { nodes[id] = { tagName: tag || 'DIV', style: { display: '' } }; return nodes[id]; },
    el,
    fire(type, e) { listeners[type].fn(e); }
  };
}

test('buttons: a form marked data-confirm asks first, and Cancel stops it being sent', () => {
  const t = actionsEnv();
  const form = t.el('FORM', { 'data-confirm': 'Delete this photo?' });
  const run = () => { const e = { target: form, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; t.fire('submit', e); return e; };
  t.setAnswer(false);
  const no = run();
  assert.deepEqual(t.asked, ['Delete this photo?']);
  assert.equal(no.prevented && no.stopped, true, 'Cancel blocks the form');
  t.setAnswer(true);
  const yes = run();
  assert.equal(yes.prevented, false, 'OK lets it go');
  assert.equal(t.listeners.submit.capture, true, 'it runs before the page\'s own "Please wait" handler');
});

test('buttons: a form without data-confirm is never questioned', () => {
  const t = actionsEnv();
  t.setAnswer(false);
  const e = { target: t.el('FORM', {}), preventDefault() { throw new Error('should not block'); }, stopPropagation() {} };
  t.fire('submit', e);
  assert.deepEqual(t.asked, []);
});

test('buttons: the order status drop-down asks with the chosen status in the words; Cancel puts the old one back; OK sends the form', () => {
  const t = actionsEnv();
  let sent = 0;
  const sel = t.el('SELECT', { 'data-confirm-change': 'Change status to “{value}”? The customer will get an update email.', 'data-cur': 'Confirmed' }, { value: 'Shipped', defaultValue: 'Received', form: { submit() { sent += 1; } } });
  t.setAnswer(false);
  t.fire('change', { target: sel });
  assert.deepEqual(t.asked, ['Change status to “Shipped”? The customer will get an update email.']);
  assert.equal(sel.value, 'Confirmed', 'the old status is back');
  assert.equal(sent, 0);
  sel.value = 'Shipped'; t.setAnswer(true);
  t.fire('change', { target: sel });
  assert.equal(sent, 1);
  assert.equal(sel.value, 'Shipped');
  const plain = t.el('SELECT', {}, { value: 'x', form: { submit() { sent += 10; } } });
  t.fire('change', { target: plain });
  assert.equal(sent, 1, 'other drop-downs are left alone');
});

test('buttons: with no remembered status, Cancel falls back to the one the page loaded with', () => {
  const t = actionsEnv();
  const sel = t.el('SELECT', { 'data-confirm-change': 'Sure?' }, { value: 'B', defaultValue: 'A', form: { submit() {} } });
  t.setAnswer(false);
  t.fire('change', { target: sel });
  assert.equal(sel.value, 'A');
});

test('buttons: Edit shows the edit row and hides the normal row; Cancel does the reverse; several boxes can be named', () => {
  const t = actionsEnv();
  const view = t.node('view-1', 'TR'), edit = t.node('edit-1', 'TR'), extra = t.node('extra-1', 'DIV');
  edit.style.display = 'none';
  const editBtn = t.el('BUTTON', { 'data-show': 'edit-1 extra-1', 'data-hide': 'view-1' });
  editBtn.closest = () => editBtn;
  t.fire('click', { target: editBtn });
  assert.equal(view.style.display, 'none');
  assert.equal(edit.style.display, 'table-row', 'a table row comes back as a row');
  assert.equal(extra.style.display, 'block', 'anything else comes back as a block');
  const cancelBtn = t.el('BUTTON', { 'data-show': 'view-1', 'data-hide': 'edit-1 extra-1' });
  cancelBtn.closest = () => cancelBtn;
  t.fire('click', { target: cancelBtn });
  assert.equal(edit.style.display, 'none');
  assert.equal(view.style.display, 'table-row');
});

test('buttons: a name that is not on the page is skipped quietly', () => {
  const t = actionsEnv();
  const b = t.el('BUTTON', { 'data-show': 'nothing-here', 'data-hide': 'also-missing' });
  b.closest = () => b;
  assert.doesNotThrow(() => t.fire('click', { target: b }));
});

test('buttons: "Remove" takes away the nearest box of the named kind, and a click elsewhere does nothing', () => {
  const t = actionsEnv();
  let removed = 0;
  const box = { remove() { removed += 1; } };
  const btn = t.el('BUTTON', { 'data-remove': '.zone-card' });
  btn.closest = (sel) => (sel === '.zone-card' ? box : btn);
  t.fire('click', { target: btn });
  assert.equal(removed, 1);
  t.fire('click', { target: { closest: () => null } });
  t.fire('click', { target: {} });
  assert.equal(removed, 1);
});
