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

module.exports = {
  generalLimiter,
  chatLimiter,
  loginLimiter
};
