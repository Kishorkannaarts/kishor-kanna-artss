// Rate limiters
const rateLimit = require('express-rate-limit');


// ---------- Rate limiting ----------
// A gentle global limit so no single visitor/bot can hammer the site, plus a
// much stricter limit on the two login forms specifically, since those are
// the routes brute-force attempts actually target.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false
});

// Dedicated, much tighter limit for the AI chat endpoint (each call costs
// a Gemini API request).
const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { reply: 'You are sending messages too quickly. Please wait a few minutes or reach us on WhatsApp.' }
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many login attempts. Please wait 15 minutes and try again.'
});

const trackLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: 'Too many lookups. Please wait a few minutes and try again.' });
const uploadLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 15, standardHeaders: true, legacyHeaders: false, message: 'Too many order attempts. Please wait a few minutes and try again.' });
// The silent "save what they typed" call of the order form: a real customer sends a handful of these, a script sends hundreds.
const progressLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { saved: false } });
const contactLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, message: 'Too many submissions. Please try again later.' });

module.exports = {
  trackLimiter,
  uploadLimiter,
  contactLimiter,
  progressLimiter,
  generalLimiter,
  chatLimiter,
  loginLimiter
};
