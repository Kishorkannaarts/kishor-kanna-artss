// Shared by the route-level tests that play a customer or admin story through the REAL route files and services.
// Only the outside world is a stand-in: Express, MongoDB (tests/fake-mongo.js), Cloudinary, multer, mail, WhatsApp, Razorpay.
// Every request runs through the same protection server.js puts in front of the routes (token check, upload step, route guard).
const assert = require('node:assert/strict');
const Module = require('module');
const { createFakeMongo } = require('./fake-mongo');

function boot(routeFiles) {
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.SITE_URL = 'https://shop.test';
  delete process.env.NOTIFY_EMAIL;

  const mail = [];            // every email the routes and the notifier tried to send
  const uploads = [];         // every picture sent to Cloudinary
  const razorpay = { calls: [], configured: false };   // every Razorpay payment link the routes asked for
  const step = (q, r, c) => c();
  const stubs = {
    cloudinary: { v2: { config() {}, uploader: {
      async upload(src) { const url = 'https://res.cloudinary.com/x/photo-' + (uploads.length + 1) + '.jpg'; uploads.push({ src, url }); return { secure_url: url, public_id: 'kka/photo-' + uploads.length }; },
      async destroy() {} }, url: (id) => 'https://signed.example/' + id } },
    multer: Object.assign(() => ({ single: () => step, array: () => step, fields: () => step, none: () => step, any: () => step }), { memoryStorage: () => ({}) }),
    'express-rate-limit': () => (q, r, n) => n(),
    express: { json: () => step },
    mongodb: {}, nodemailer: { createTransport: () => ({}) },
    bcryptjs: { hash: async (s) => 'h:' + s, compare: async (s, h) => h === 'h:' + s, hashSync: (s) => 'h:' + s, compareSync: (s, h) => h === 'h:' + s }
  };
  const original = Module._load;
  Module._load = function (request, parent, isMain) { return Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : original.call(this, request, parent, isMain); };

  const mongo = createFakeMongo();
  const fakeDb = Object.assign({}, mongo.db, { async getArtTypes() { return []; }, async getSizes() { return []; }, async getOccasions() { return []; }, async getHowItWorks() { return []; }, async deleteById() {} });
  const replace = (file, exports) => { const p = require.resolve(file); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  replace('../db', fakeDb);
  replace('../mailer', { sendMail: (m) => { mail.push(m); return Promise.resolve({ sent: true }); }, isConfigured: () => true });
  replace('../notify', { notifyOrder() {}, isConfigured: () => false });
  replace('../razorpay', {
    isConfigured: () => razorpay.configured,
    async createPaymentLink(a) { razorpay.calls.push(a); return { short_url: 'https://rzp.test/pay', id: 'plink_1' }; },
    async fetchPaymentLink() { return null; }, verifyWebhookSignature: () => false
  });

  const notifier = require('../services/notifier');
  notifier.setDeps({
    mailer: { isConfigured: () => true, async sendMail(m) { mail.push(m); return { sent: true }; } },
    whatsapp: { isConfigured: () => false, async sendTemplate() { return { skipped: true }; } },
    toE164: (p) => '+91' + String(p).replace(/^\+/, '')
  });

  const csrf = require('../services/csrf');
  const pricing = require('../services/pricing');
  const routes = {};
  const app = { get: (p, ...h) => { routes['GET ' + p] = h.flat(Infinity); }, post: (p, ...h) => { routes['POST ' + p] = h.flat(Infinity); }, use() {}, set() {}, locals: {} };
  csrf.protectRoutes(app);
  routeFiles.forEach((f) => require('../' + f)(app));

  // Plays one request through the same chain server.js builds: token given to the session, global check, then the route.
  async function call(key, { params = {}, body = {}, query = {}, session = {}, headers = {}, file = null, files = null, locals = {}, token = 'tok' } = {}) {
    const chain = routes[key];
    assert.ok(chain, 'route registered: ' + key);
    const [method, path] = key.split(' ');
    const req = {
      method, path, originalUrl: path, get: (h) => ({ host: 'shop.test' }[String(h).toLowerCase()]), protocol: 'https', params, query, file, files, headers: Object.assign({}, headers), ip: '1.1.1.1',
      body: token ? Object.assign({ _csrf: token }, body) : Object.assign({}, body),
      session: null
    };
    // The browser's session. Like the real one it can be started afresh (regenerate: what the admin login does the moment it succeeds,
    // so a session id seen before logging in is useless afterwards) or ended (destroy). Both are invisible when a test lists the session's contents.
    const makeSession = (data) => {
      const s = Object.assign({}, data);
      Object.defineProperty(s, 'regenerate', { enumerable: false, value(cb) { out.regenerated += 1; req.session = makeSession({}); cb(); } });
      Object.defineProperty(s, 'destroy', { enumerable: false, value(cb) { out.destroyed += 1; req.session = null; if (cb) cb(); } });
      return s;
    };
    const out = { rendered: null, redirected: null, status: 200, sent: null, json: null, headers: {}, cookies: {}, clearedCookies: [], regenerated: 0, destroyed: 0 };   // headers / cookies: what the route put on the response
    req.session = makeSession(Object.assign({ csrfToken: 'tok' }, session));
    const res = {
      locals: Object.assign({ siteUrl: 'https://shop.test', pricingCfg: pricing.normalizeConfig({}), settings: new Proxy({ site_name: 'KKA' }, { get: (t, k) => (k in t ? t[k] : 'Hello {name} {order_code}') }) }, locals),
      render(v, d) { out.rendered = { view: v, data: d }; return res; }, redirect(a, b) { out.redirected = typeof a === 'number' ? b : a; out.redirectStatus = typeof a === 'number' ? a : 302; return res; },
      status(s) { out.status = s; return res; }, send(t) { out.sent = t; return res; }, json(o) { out.json = o; return res; },
      set(a, b) { if (a && typeof a === 'object') Object.keys(a).forEach((k) => { out.headers[k.toLowerCase()] = a[k]; }); else if (a) out.headers[String(a).toLowerCase()] = b; return res; },
      setHeader(a, b) { if (a) out.headers[String(a).toLowerCase()] = b; return res; }, type() { return res; },
      cookie(name, value, options) { out.cookies[name] = { value, options: options || {} }; return res; }, clearCookie(name, options) { out.clearedCookies.push(name); delete out.cookies[name]; return res; }
    };
    for (const handler of [csrf.ensureToken, csrf.guard].concat(chain)) {
      let nexted = false;
      await new Promise((resolve, reject) => {
        const next = (e) => { nexted = true; e ? reject(e) : resolve(); };
        let r;
        try { r = handler(req, res, next); } catch (e) { return reject(e); }
        if (r && r.then) r.then(() => resolve(), reject); else if (!nexted) setImmediate(() => resolve());
      });
      if (out.rendered || out.redirected || out.sent || out.json) break;
    }
    out.res = res;
    out.req = req;   // so a test can carry the same browser session (cookies) into its next request
    return out;
  }

  const settle = () => new Promise((r) => setTimeout(r, 30));
  const ADMIN = { isAdmin: true, adminUser: 'kishor' };
  // The message an admin route put on the redirect (?err=... or ?ok=...).
  const flash = (r, kind) => decodeURIComponent((new RegExp('[?&]' + (kind || 'err') + '=([^&]*)').exec(r.redirected || '') || [])[1] || '');
  return { mongo, call, mail, uploads, razorpay, routes, settle, ADMIN, flash, notifier };
}

module.exports = { boot };
