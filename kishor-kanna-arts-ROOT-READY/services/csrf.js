// CSRF protection, all in one place.
//
// A forged request (a form on another website that quietly posts to ours while the owner is logged in) must never be able
// to change anything. Every state-changing request (POST, PUT, PATCH, DELETE) has to prove it came from one of OUR pages:
//
//   1. Every session gets a random token (ensureToken). Our forms send it back as the hidden "_csrf" field
//      (or an X-CSRF-Token header) and csrfCheck compares it.
//   2. Normal forms are checked here before any route runs (guard).
//   3. A file-upload form (multipart) cannot be read until its upload step has run, so the upload step itself checks the
//      token right after it has read the form (uploadStep). Every upload goes through memoryUpload (services/helpers.js),
//      so no upload route can forget the check.
//   4. A route that has no upload step never accepts multipart at all: protectRoutes() puts a refusal in front of it.
//      (Before this, a forged form sent as "multipart" skipped the check on routes whose handler needs no form field,
//      such as "confirm order" or "start production".)
//   5. Second wall: a browser that says "Sec-Fetch-Site: cross-site" is refused for every state-changing request.
//
// Server-to-server calls (payment and WhatsApp webhooks) and three small browser calls that change nothing important
// are listed in EXEMPT_PATHS. The webhooks check their own signatures.
const crypto = require('crypto');

const EXEMPT_PATHS = ['/webhooks/razorpay', '/webhooks/whatsapp', '/api/chat', '/coupon/validate', '/order/save-progress'];
const STATE_CHANGING = ['POST', 'PUT', 'PATCH', 'DELETE'];
const VERBS = ['post', 'put', 'patch', 'delete'];

const TEXT_BAD_TOKEN = 'Your session expired or the form was submitted incorrectly. Please go back, refresh the page, and try again.';
const TEXT_CROSS_SITE = 'This request did not come from our website, so it was not accepted.';
const TEXT_NO_UPLOAD = 'This form cannot be sent this way. Please go back, refresh the page, and try again.';

const isStateChanging = (req) => STATE_CHANGING.includes(String(req && req.method || '').toUpperCase());
const isExempt = (req) => EXEMPT_PATHS.includes(req && req.path);
const isMultipart = (req) => String((req && req.headers && req.headers['content-type']) || '').toLowerCase().includes('multipart/form-data');
const isCrossSite = (req) => String((req && req.headers && req.headers['sec-fetch-site']) || '').toLowerCase() === 'cross-site';

// True when the request carries the session's own token (form field first, then header).
function tokenIsValid(req) {
  let sent = (req.body && req.body._csrf) || (req.headers && req.headers['x-csrf-token']);
  if (Array.isArray(sent)) sent = sent[sent.length - 1];   // tolerate a form that accidentally carries the token twice
  const expected = req.session && req.session.csrfToken;
  return typeof sent === 'string' && typeof expected === 'string' && sent.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}

function csrfCheck(req, res, next) {
  if (!tokenIsValid(req)) return res.status(403).send(TEXT_BAD_TOKEN);
  next();
}

// Gives the session its token and hands it to every page (res.locals.csrfToken).
function ensureToken(req, res, next) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.locals.csrfToken = req.session.csrfToken;
  next();
}

// Runs before every route.
function guard(req, res, next) {
  if (!isStateChanging(req) || isExempt(req)) return next();
  if (isCrossSite(req)) return res.status(403).send(TEXT_CROSS_SITE);
  // The form of an upload cannot be read yet. Its upload step checks the token; a route without one refuses multipart.
  if (isMultipart(req)) return next();
  return csrfCheck(req, res, next);
}

// Put in front of every route that has no upload step.
function refuseMultipart(req, res, next) {
  if (isMultipart(req) && !isExempt(req)) return res.status(403).send(TEXT_NO_UPLOAD);
  next();
}

// Wraps an upload step (multer): once the form has been read, the token is checked before the route goes on.
// A step that fails (wrong file type, too large) reports its error the same way as before, without a token check,
// and nothing has been changed at that point.
function uploadStep(step) {
  const wrapped = (req, res, next) => step(req, res, (err) => {
    if (err) return next(err);
    csrfCheck(req, res, next);
  });
  wrapped.acceptsUploads = true;
  return wrapped;
}

// For a route that calls an upload step itself, inside its own function (to show its own message when a file is refused).
function usesUpload(fn) {
  fn.acceptsUploads = true;
  return fn;
}

// Call once, before any route is registered. After this, every route registered with app.post / put / patch / delete is
// covered: normal forms by guard, uploads by their upload step, and nothing else can receive multipart.
function protectRoutes(app) {
  VERBS.forEach((verb) => {
    const original = app[verb];
    if (typeof original !== 'function' || original.csrfProtected) return;
    const protectedVerb = function (path, ...handlers) {
      if (!handlers.length) return original.call(this, path);
      const flat = handlers.flat(Infinity);
      const takesUploads = flat.some((h) => h && h.acceptsUploads === true);
      return original.call(this, path, ...(takesUploads ? flat : [refuseMultipart].concat(flat)));
    };
    protectedVerb.csrfProtected = true;
    app[verb] = protectedVerb;
  });
  return app;
}

module.exports = {
  EXEMPT_PATHS, TEXT_BAD_TOKEN, TEXT_CROSS_SITE, TEXT_NO_UPLOAD,
  isStateChanging, isExempt, isMultipart, isCrossSite, tokenIsValid,
  csrfCheck, ensureToken, guard, refuseMultipart, uploadStep, usesUpload, protectRoutes
};
