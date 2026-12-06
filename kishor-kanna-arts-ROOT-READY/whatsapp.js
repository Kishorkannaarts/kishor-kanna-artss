// whatsapp.js
// Sends WhatsApp order updates via Meta's WhatsApp Cloud API using plain
// fetch — no SDK dependency, same pattern as mailer.js's Brevo integration.
//
// SETUP (see README "WhatsApp Setup" for the full walkthrough):
// 1. Create a Meta developer app at developers.facebook.com and add the
//    "WhatsApp" product to it.
// 2. Under WhatsApp > API Setup, note your Phone Number ID and generate a
//    permanent access token (System User token, not the 24-hour test token).
// 3. Under WhatsApp Manager > Message Templates, create and submit each
//    template named below for approval (category: Utility). Each template's
//    body must contain the same number of {{1}}, {{2}}... placeholders, in
//    the same order, as the `params` list for that event in notify.js.
//    Approval is usually minutes, occasionally up to a day or two.
// 4. Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID in .env.
//    Optional: DEFAULT_COUNTRY_CODE (default 91) and WHATSAPP_API_VERSION.
//
// IMPORTANT: Meta only allows free-form text replies within a 24-hour
// window after the customer messages you first. Anything the business
// sends first — which is every notification in this file — MUST use an
// approved template, or the API will reject it. That's why this module
// only exposes sendTemplate(), not a plain-text send.

// Meta retires each Graph API version about two years after it comes out (v20.0 stopped on 24 Sept 2026 and Meta now quietly
// runs those calls on a newer version). Set WHATSAPP_API_VERSION in .env (for example v25.0) to move on without changing code.
const DEFAULT_API_VERSION = 'v24.0';
function apiVersion() {
  const v = String(process.env.WHATSAPP_API_VERSION || '').trim();
  return /^v\d{1,2}\.\d$/.test(v) ? v : DEFAULT_API_VERSION;
}

function isConfigured() {
  return !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

// Turns whatever a customer typed into E.164 ("+919876543210"), or null when there are no digits at all.
//   "+91 98765 43210", "(+91) 98765-43210"  -> +919876543210   already has its country code
//   "98765 43210", "09876543210"            -> +919876543210   a 10-digit local number gets this shop's country (DEFAULT_COUNTRY_CODE, 91)
//   "919876543210", "0044 7911 123456"      -> +919876543210, +447911123456   11+ digits: the country code was typed without the "+"
function toE164(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  const digits = text.replace(/\D/g, '');
  if (!digits) return null;
  if (/^[^\d]*\+/.test(text)) return '+' + digits;      // a "+" in front of the first digit
  const national = digits.replace(/^0+/, '');          // a leading 0 is the local dialling prefix, 00 the international one
  if (!national) return null;
  if (national.length >= 11) return '+' + national;
  const cc = String(process.env.DEFAULT_COUNTRY_CODE || '91').replace(/\D/g, '') || '91';
  return '+' + cc + national;
}

// Meta rejects a template value that is empty, or has a line break, a tab or more than four spaces in a row, and a message
// can hold about 1,024 characters in all. One admin note with a line break must not stop a customer's whole message, so every
// value is tidied first: whitespace becomes single spaces, nothing is ever empty, and very long text is cut.
function cleanParam(value) {
  const t = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return (t || '-').slice(0, 900);
}

async function sendTemplate({ to, template, params, language }) {
  if (!isConfigured()) {
    console.log('[whatsapp] Not configured - skipped message to', to);
    return { skipped: true };
  }
  // The Graph API wants digits only: no "+", and the country code must be there.
  const number = (toE164(to) || '').replace(/^\+/, '');
  if (!number) throw new Error('WhatsApp: there is no usable phone number to send to.');
  const values = (Array.isArray(params) ? params : []).map(cleanParam);
  const url = `https://graph.facebook.com/${apiVersion()}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const body = {
    messaging_product: 'whatsapp',
    to: number,
    type: 'template',
    template: {
      name: template,
      language: { code: language || 'en' }
    }
  };
  // A template with no {{placeholders}} must not carry an empty parameter list.
  if (values.length) body.template.components = [{ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) }];

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`WhatsApp API error (${res.status}): ${errText}`);
  }
  return res.json();
}

module.exports = { isConfigured, sendTemplate, toE164, cleanParam };
