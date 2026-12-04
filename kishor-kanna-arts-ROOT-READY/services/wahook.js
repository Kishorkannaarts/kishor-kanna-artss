// WhatsApp Cloud API webhook helpers: pure and unit-testable.
const crypto = require('crypto');

// Meta signs the RAW request body with the app secret: X-Hub-Signature-256: sha256=<hex hmac>.
function verifySignature(rawBody, header, secret) {
  if (!secret || !rawBody || !header) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(String(header)), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Pulls delivery receipts out of the webhook payload: [{ id, status, errorText, at }]
function extractStatuses(body) {
  const out = [];
  ((body && body.entry) || []).forEach((e) => (e.changes || []).forEach((c) => {
    ((c.value && c.value.statuses) || []).forEach((st) => {
      if (!st || !st.id || !st.status) return;
      const err = st.errors && st.errors[0];
      out.push({
        id: String(st.id), status: String(st.status),
        errorText: err ? [err.code, err.title || err.message].filter(Boolean).join(': ') : '',
        at: st.timestamp ? new Date(Number(st.timestamp) * 1000).toISOString() : null
      });
    });
  }));
  return out;
}

module.exports = { verifySignature, extractStatuses };
