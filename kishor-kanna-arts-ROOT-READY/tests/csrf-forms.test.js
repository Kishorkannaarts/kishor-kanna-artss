// Every form that posts to the server must be able to send the CSRF token. A form either carries the hidden "_csrf" field
// in its own markup, or its page includes one of the scripts that add the field to every POST form
// (public pages: partials/footer, admin pages: admin/partials/sidebar). This reads the real page files, so a new page
// with a POST form and no way to send the token is caught before it ships.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const VIEWS = path.join(__dirname, '..', 'views');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(VIEWS).filter((f) => f.endsWith('.ejs'));
const rel = (f) => path.relative(VIEWS, f).replace(/\\/g, '/');
const read = (f) => fs.readFileSync(f, 'utf8');
const isPartial = (f) => /(^|\/)partials\//.test(rel(f));

// Pages (not partials) and everything each one includes, followed through include('...') calls.
function includeTree(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const re = /include\(\s*['"]([^'"]+)['"]/g; let m;
  while ((m = re.exec(read(file)))) {
    const found = [path.resolve(path.dirname(file), m[1] + '.ejs'), path.resolve(VIEWS, m[1] + '.ejs')].find((p) => fs.existsSync(p));
    if (found) includeTree(found, seen);
  }
  return seen;
}
const postForms = (src) => {
  const out = []; const re = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi; let m;
  while ((m = re.exec(src))) {
    const method = (/method\s*=\s*["']?(\w+)/i.exec(m[1]) || [])[1] || 'get';
    if (/^post$/i.test(method)) out.push({ attrs: m[1], body: m[2], hasToken: /_csrf|csrfToken/.test(m[2]) || /_csrf/.test(m[1]) });
  }
  return out;
};
const injectors = files.filter((f) => /querySelectorAll\(\s*'form\[method/.test(read(f)) && /\.name\s*=\s*'_csrf'/.test(read(f))).map(rel);
const pages = files.filter((f) => !isPartial(f));

test('the scripts that add the token to every POST form exist and cover both spellings of the method', () => {
  assert.ok(injectors.includes('partials/footer.ejs'), 'public pages: footer injector');
  assert.ok(injectors.includes('admin/partials/sidebar.ejs'), 'admin pages: sidebar injector');
  ['partials/footer.ejs', 'admin/partials/sidebar.ejs'].forEach((i) => assert.match(read(path.join(VIEWS, i)), /form\[method="POST"\], form\[method="post"\]/, i + ' matches POST and post'));
});

test('every page with a POST form can send the token (own field, or an injector included by the page)', () => {
  const problems = [];
  let pagesWithForms = 0;
  pages.forEach((page) => {
    const tree = includeTree(page);
    const forms = [...tree].flatMap((f) => postForms(read(f)));
    if (!forms.length) return;
    pagesWithForms++;
    const tokenless = forms.filter((f) => !f.hasToken);
    if (!tokenless.length) return;
    const injected = [...tree].some((f) => injectors.includes(rel(f))) || [...tree].some((f) => /name\s*=\s*['"]_csrf['"]/.test(read(f)));
    if (!injected) problems.push(rel(page) + ': ' + tokenless.length + ' POST form(s) cannot send the token (e.g. ' + tokenless[0].attrs.trim().replace(/\s+/g, ' ').slice(0, 80) + ')');
  });
  assert.ok(pagesWithForms >= 30, 'pages with POST forms found: ' + pagesWithForms);
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('no script in a page builds its own form or posts without sending the token', () => {
  const allowedUnprotected = ['/coupon/validate', '/order/save-progress', '/api/chat'];   // exempt on the server: they change nothing important
  const sources = files.map((f) => ({ f: rel(f), src: read(f) })).concat(
    walk(path.join(__dirname, '..', 'public', 'js')).filter((f) => f.endsWith('.js') && !/\.min\./.test(f)).map((f) => ({ f: 'public/js/' + path.basename(f), src: read(f) })));
  const problems = [];
  sources.forEach(({ f, src }) => {
    if (/createElement\(\s*['"]form['"]\s*\)/.test(src)) problems.push(f + ' builds a form in script: it must add the token itself');
    const re = /fetch\(\s*(['"`])([^'"`]+)\1\s*,\s*\{([\s\S]{0,400}?)\}\s*\)/g; let m;
    while ((m = re.exec(src))) {
      if (!/method\s*:\s*['"]POST['"]/i.test(m[3])) continue;
      const url = m[2].split('?')[0];
      const sendsToken = /_csrf|csrf/i.test(src.slice(Math.max(0, m.index - 600), m.index + m[0].length + 300));
      if (!sendsToken && !allowedUnprotected.some((u) => url === u)) problems.push(f + ': POST ' + url + ' without the token');
    }
  });
  assert.deepEqual(problems, [], problems.join('\n'));
});
