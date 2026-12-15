// The private link a customer opens to read, accept or decline their quote: /quote/<token>.
//
// The token is made from a random value saved with the quote (the "nonce") and the website's secret, so:
//   - the database only keeps a hash of the token (as before), and the token cannot be worked out from the database alone;
//   - the website CAN make the same link again later, which is what lets the automatic reminder email carry the link
//     without the link itself ever being stored.
// SESSION_SECRET is required in production (server.js refuses to start without it), so links keep working after a restart.
// A quote sent before this existed has no nonce: it simply gets no reminder (its first email is unchanged).
const crypto = require('crypto');

const secret = () => String(process.env.SESSION_SECRET || 'dev-only-quote-secret');
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newNonce = () => crypto.randomBytes(16).toString('hex');

function tokenFor(orderId, nonce) {
  if (!orderId || !nonce) return '';
  return crypto.createHmac('sha256', secret()).update('quote-link:v1:' + String(orderId) + ':' + String(nonce)).digest('hex').slice(0, 48);
}

// The link for a saved quote, or '' when it cannot be rebuilt (older quote, or the secret changed since it was sent).
function tokenForQuote(order) {
  const q = order && order.quote;
  if (!q || !q.nonce || !q.token_hash) return '';
  const t = tokenFor(order.id || String(order._id), q.nonce);
  return t && hashToken(t) === q.token_hash ? t : '';
}

module.exports = { hashToken, newNonce, tokenFor, tokenForQuote };
