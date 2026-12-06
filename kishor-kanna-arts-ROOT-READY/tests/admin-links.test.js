// No dead links in the admin panel.
//  - every link (<a href>), form (action) and button address that points into /admin has a real page or handler behind it
//  - every page you can open from the sidebar / Dashboard exists
//  - every Dashboard card opens a page that exists
// It reads the route files and the admin views as text, so it needs no database and no browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));

// ---- every admin route the server registers (GET and POST)
const routeFiles = walk(path.join(ROOT, 'routes')).concat([path.join(ROOT, 'server.js')]).filter((f) => f.endsWith('.js'));
const routes = { get: [], post: [] };
routeFiles.forEach((f) => {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/app\.(get|post)\(\s*(['"`])(\/admin[^'"`]*)\2/g)) routes[m[1]].push(m[3]);
});
const toRegExp = (p) => new RegExp('^' + p.replace(/:[A-Za-z_]+/g, '[^/?#]+').replace(/[/]/g, '\\/') + '$');
const has = (kind, urlPath) => routes[kind].some((r) => toRegExp(r).test(urlPath));

// "/admin/orders/<%= o.id %>/flow?x=1"  ->  "/admin/orders/x/flow"   (a template tag between slashes is an id; one stuck on the end is a query string)
function normalise(raw) {
  let s = raw.split('?')[0].split('#')[0];
  s = s.replace(/<%[-=][\s\S]*?%>/g, '\u0000');
  const cut = s.search(/[^/]\u0000/);
  if (cut !== -1) s = s.slice(0, cut + 1);
  return s.replace(/\u0000/g, 'x');
}

const views = walk(path.join(ROOT, 'views')).filter((f) => f.endsWith('.ejs'));
const found = [];   // { kind: 'get' | 'post', path, file, how }
views.forEach((f) => {
  const src = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f);
  for (const m of src.matchAll(/\bhref="(\/admin[^"]*)"/g)) found.push({ kind: 'get', path: normalise(m[1]), file: rel, how: 'link' });
  // a <form> without method="POST" is a search / filter form that loads a page (GET)
  for (const m of src.matchAll(/<form\b[^>]*>/g)) {
    const act = /\baction="(\/admin[^"]*)"/.exec(m[0]);
    if (!act) continue;
    const meth = /\bmethod="([A-Za-z]+)"/.exec(m[0]);
    found.push({ kind: meth && meth[1].toUpperCase() === 'POST' ? 'post' : 'get', path: normalise(act[1]), file: rel, how: 'form' });
  }
  // addresses built in the page's own script:  href: '/admin/orders/' + id + '/flow'   /   post: '/admin/orders/' + id + '/packing'
  for (const m of src.matchAll(/\b(href|post)\s*:\s*'(\/admin[^']*)'((?:\s*\+\s*[A-Za-z_.[\]]+\s*\+?\s*(?:'[^']*')?)*)/g)) {
    let p = m[2];
    if (m[3]) { const tail = /'([^']*)'\s*$/.exec(m[3]); p += 'x' + (tail ? tail[1] : ''); }
    found.push({ kind: m[1] === 'post' ? 'post' : 'get', path: normalise(p), file: rel, how: m[1] });
  }
});

test('the admin views contain links to check (so this test cannot pass by finding nothing)', () => {
  assert.ok(found.length > 150, 'found ' + found.length);
  assert.ok(routes.get.length > 40 && routes.post.length > 80, routes.get.length + ' GET / ' + routes.post.length + ' POST routes');
});

test('every admin link and form points at a page or handler that exists', () => {
  const dead = found.filter((x) => !has(x.kind, x.path)).map((x) => x.kind.toUpperCase() + ' ' + x.path + '  (' + x.how + ' in ' + x.file + ')');
  assert.deepEqual(Array.from(new Set(dead)), []);
});

test('every Dashboard card opens a page that exists', () => {
  const dash = require('../services/dashboard');
  const cards = dash.buildDashboard({ now: new Date('2026-12-06T14:06:00Z'), orders: [], ledgerRows: [], statuses: [], extra: {} }).cards;
  assert.ok(cards.length >= 15);
  cards.forEach((c) => {
    assert.match(c.href, /^\/admin\//, c.key + ' links inside the admin');
    assert.ok(has('get', c.href.split('?')[0]), c.key + ' -> ' + c.href + ' is not a page');
  });
});

test('every page in the sidebar menu exists, and the Dashboard links to the right places', () => {
  const sidebar = fs.readFileSync(path.join(ROOT, 'views/admin/partials/sidebar.ejs'), 'utf8');
  const linked = Array.from(sidebar.matchAll(/href: '(\/admin[^']*)'/g)).map((m) => m[1]).concat(Array.from(sidebar.matchAll(/href="(\/admin[^"<]*)"/g)).map((m) => m[1]));
  assert.ok(linked.length > 20, 'sidebar links found: ' + linked.length);
  linked.forEach((l) => assert.ok(has('get', l.split('?')[0]), 'sidebar link ' + l));
  const dashView = fs.readFileSync(path.join(ROOT, 'views/admin/dashboard.ejs'), 'utf8');
  ['/admin/artworks/new', '/admin/orders', '/admin/offers', '/admin/coupons', '/admin/blog/new', '/admin/calendar', '/admin/homepage-builder', '/admin/payments', '/admin/analytics', '/admin/referrals', '/admin/customers', '/admin/newsletter', '/admin/artworks']
    .forEach((l) => { assert.ok(dashView.includes('href="' + l), 'Dashboard has a link to ' + l); assert.ok(has('get', l), l + ' exists'); });
});
