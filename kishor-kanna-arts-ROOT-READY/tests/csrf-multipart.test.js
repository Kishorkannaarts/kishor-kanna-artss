// File-upload forms (multipart) and the CSRF token, with REAL multipart bytes.
// The other CSRF tests use an upload stand-in that does not read anything. This one builds genuine multipart/form-data bodies
// (boundaries, binary file bytes, fields before and after the file) and reads them with Node's own multipart parser, the way
// multer does: the form fields exist only AFTER the upload step has read the whole form. The real csrf.js runs unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const csrf = require('../services/csrf');

const TOKEN = 'a'.repeat(64);
const BOUNDARY = '----kkaBoundary7MA4YWxkTrZu0gW';

// ---- a multipart body, built by hand ----
function multipart(parts, boundary) {
  const b = boundary || BOUNDARY;
  const chunks = [];
  for (const p of parts) {
    let head = '--' + b + '\r\nContent-Disposition: form-data; name="' + p.name + '"' + (p.filename ? '; filename="' + p.filename + '"' : '') + '\r\n';
    if (p.type) head += 'Content-Type: ' + p.type + '\r\n';
    chunks.push(Buffer.from(head + '\r\n'), Buffer.isBuffer(p.value) ? p.value : Buffer.from(String(p.value)), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from('--' + b + '--\r\n'));
  return Buffer.concat(chunks);
}

// ---- multer's behaviour, using Node's multipart reader ----
// Fills req.body (text fields; a name sent twice becomes a list) and req.file, and refuses a file that is too big.
function uploadReader({ maxBytes } = {}) {
  return async (req, res, next) => {
    const ct = String((req.headers && req.headers['content-type']) || '');
    if (!/^multipart\/form-data/i.test(ct)) return next();
    let form;
    try { form = await new Response(req.rawBody, { headers: { 'content-type': ct } }).formData(); }
    catch (e) { return next(Object.assign(new Error('Malformed multipart form'), { code: 'LIMIT_UNEXPECTED_FILE' })); }
    req.body = Object.create(null);
    for (const [name, value] of form.entries()) {
      if (typeof value === 'string') {
        if (name in req.body) req.body[name] = [].concat(req.body[name], value); else req.body[name] = value;
      } else {
        const buffer = Buffer.from(await value.arrayBuffer());
        if (maxBytes && buffer.length > maxBytes) return next(Object.assign(new Error('File too large'), { code: 'LIMIT_FILE_SIZE' }));
        req.file = { fieldname: name, originalname: value.name, mimetype: value.type, buffer, size: buffer.length };
      }
    }
    next();
  };
}

// ---- runs a request through the real chain: token for the session, global guard, then the route's own handlers ----
async function send(handlers, { method = 'POST', path = '/upload', headers = {}, parts, body, session, rawBody } = {}) {
  const out = { status: 200, text: null, reached: false, error: null, req: null };
  const req = {
    method, path, headers: Object.assign({}, headers), session: session || { csrfToken: TOKEN }, body: body ? Object.assign({}, body) : undefined,
    rawBody: rawBody || (parts ? multipart(parts) : null)
  };
  if (parts) req.headers['content-type'] = 'multipart/form-data; boundary=' + BOUNDARY;
  const res = { locals: {}, status(c) { out.status = c; return res; }, send(t) { out.text = t; done(); return res; } };
  let done = () => {};
  const finished = new Promise((r) => { done = r; });
  const run = async () => {
    for (const h of [csrf.ensureToken, csrf.guard].concat(handlers)) {
      let moved = false;
      await new Promise((resolve) => {
        const next = (err) => { moved = true; if (err) out.error = err; resolve(); };
        const r = h(req, res, next);
        if (r && r.then) r.then(() => { if (!moved) setImmediate(resolve); }, (e) => { out.error = e; resolve(); });
        else setImmediate(resolve);
        done = resolve;
      });
      if (!moved) return;           // the step ended the request (an error page)
      if (out.error) return;
    }
    out.reached = true;
  };
  await Promise.race([run(), finished.then(() => {})]);
  out.req = req;
  return out;
}

// What a real upload route looks like: the upload step (checked by csrf.uploadStep) and then the route itself.
const uploadRoute = (opts) => [csrf.uploadStep(uploadReader(opts))];
const jpegBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]), Buffer.from('\r\n--not-a-boundary\r\n'), Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x0d, 0x0a, 0xff, 0xd9])]);
const photo = { name: 'image', filename: 'portrait.jpg', type: 'image/jpeg', value: jpegBytes };
const field = (name, value) => ({ name, value });

test('the stand-in really reads multipart bytes: fields, a binary file, and nothing is lost', async () => {
  const r = await send(uploadRoute(), { parts: [field('_csrf', TOKEN), field('name', 'Asha'), photo, field('notes', 'two\r\nlines')] });
  assert.ok(r.reached);
  assert.equal(r.req.body.name, 'Asha');
  assert.equal(r.req.body.notes, 'two\r\nlines');
  assert.equal(r.req.file.originalname, 'portrait.jpg');
  assert.equal(r.req.file.mimetype, 'image/jpeg');
  assert.ok(r.req.file.buffer.equals(jpegBytes), 'the picture arrives byte for byte (including zero bytes and line breaks inside it)');
});

test('upload with the token BEFORE the file: accepted', async () => {
  const r = await send(uploadRoute(), { parts: [field('_csrf', TOKEN), field('name', 'Asha'), photo] });
  assert.ok(r.reached, 'the route ran');
  assert.equal(r.status, 200);
});

test('upload with the token AFTER the file (the form had not been fully read when the file arrived): still accepted', async () => {
  const r = await send(uploadRoute(), { parts: [photo, field('name', 'Asha'), field('_csrf', TOKEN)] });
  assert.ok(r.reached, 'the token is checked once the whole form has been read');
});

test('upload with NO token: refused, and the route (and so the photo upload) never runs', async () => {
  const r = await send(uploadRoute(), { parts: [field('name', 'Asha'), photo] });
  assert.equal(r.reached, false);
  assert.equal(r.status, 403);
  assert.equal(r.text, csrf.TEXT_BAD_TOKEN);
});

test('upload with a WRONG token, an empty token, or a token of the wrong length: refused', async () => {
  for (const bad of ['b'.repeat(64), '', 'a'.repeat(63), 'a'.repeat(65), 'undefined']) {
    const r = await send(uploadRoute(), { parts: [field('_csrf', bad), photo] });
    assert.equal(r.reached, false, 'token "' + bad.slice(0, 8) + '..." (' + bad.length + ' long) is refused');
    assert.equal(r.status, 403);
  }
});

test('upload with the token in the X-CSRF-Token header instead of a form field: accepted', async () => {
  const r = await send(uploadRoute(), { headers: { 'x-csrf-token': TOKEN }, parts: [field('name', 'Asha'), photo] });
  assert.ok(r.reached);
});

test('upload where the token field is sent twice: the later one counts', async () => {
  const ok = await send(uploadRoute(), { parts: [field('_csrf', 'x'.repeat(64)), field('_csrf', TOKEN), photo] });
  assert.ok(ok.reached, 'wrong first, right last: accepted');
  const bad = await send(uploadRoute(), { parts: [field('_csrf', TOKEN), field('_csrf', 'x'.repeat(64)), photo] });
  assert.equal(bad.reached, false, 'right first, wrong last: refused');
});

test('upload from another website (the browser says cross-site): refused even with a valid token', async () => {
  const r = await send(uploadRoute(), { headers: { 'sec-fetch-site': 'cross-site' }, parts: [field('_csrf', TOKEN), photo] });
  assert.equal(r.reached, false);
  assert.equal(r.status, 403);
  assert.equal(r.text, csrf.TEXT_CROSS_SITE);
  const same = await send(uploadRoute(), { headers: { 'sec-fetch-site': 'same-origin' }, parts: [field('_csrf', TOKEN), photo] });
  assert.ok(same.reached, 'the same upload from our own page is fine');
});

test('a file that is too big is turned away by the upload step itself, before the token check, and nothing runs', async () => {
  const r = await send(uploadRoute({ maxBytes: 10 }), { parts: [field('_csrf', TOKEN), photo] });
  assert.equal(r.reached, false);
  assert.equal(r.error && r.error.code, 'LIMIT_FILE_SIZE', 'the route sees the normal "file too large" error');
});

test('a broken multipart body is an error, never a free pass', async () => {
  const r = await send(uploadRoute(), { headers: { 'content-type': 'multipart/form-data; boundary=' + BOUNDARY }, rawBody: Buffer.from('this is not a multipart body') });
  assert.equal(r.reached, false);
});

test('a route WITHOUT an upload step refuses multipart outright, even with a valid token inside it', async () => {
  const app = { post(p, ...h) { this.last = h.flat(Infinity); } };
  csrf.protectRoutes(app);
  app.post('/admin/orders/:id/confirm', (req, res, next) => next());   // reaching the end of the chain means the route would have run
  const r = await send(app.last, { path: '/admin/orders/1/confirm', parts: [field('_csrf', TOKEN)] });
  assert.equal(r.reached, false);
  assert.equal(r.status, 403);
  assert.equal(r.text, csrf.TEXT_NO_UPLOAD);
});

test('a normal form: with the token it goes through, without it it is refused', async () => {
  const app = { post(p, ...h) { this.last = h.flat(Infinity); } };
  csrf.protectRoutes(app);
  app.post('/contact', (req, res, next) => next());
  const good = await send(app.last, { path: '/contact', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: { _csrf: TOKEN, name: 'Asha' } });
  assert.ok(good.reached);
  const none = await send(app.last, { path: '/contact', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: { name: 'Asha' } });
  assert.equal(none.reached, false);
  assert.equal(none.status, 403);
});

test('a page request (GET) never needs a token, and the payment and WhatsApp webhooks keep their own signature checks', async () => {
  assert.ok((await send([], { method: 'GET', path: '/order' })).reached);
  assert.ok((await send([], { path: '/webhooks/razorpay', headers: { 'content-type': 'application/json' }, body: {} })).reached);
  assert.ok((await send([], { path: '/webhooks/whatsapp', headers: { 'content-type': 'application/json' }, body: {} })).reached);
});

test('a session that has no token yet is given one, and an empty session token never matches an empty form token', async () => {
  const session = {};
  const r = await send(uploadRoute(), { session, parts: [field('_csrf', ''), photo] });
  assert.ok(session.csrfToken && session.csrfToken.length === 64, 'the session now has a token');
  assert.equal(r.reached, false);
});
