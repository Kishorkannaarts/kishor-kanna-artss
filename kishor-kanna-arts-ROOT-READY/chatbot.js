// chatbot.js
// On-site chat assistant (Google Gemini). It answers ONLY from facts that are
// read live from this website's own data: settings, services + prices, art
// styles, sizes, FAQs, offers, how-it-works, occasions, featured artworks and
// the policy pages. If Gemini is not set up or fails, it still answers common
// questions straight from the same facts (FAQ matching + topic answers), so a
// visitor is never left with "chat isn't set up".
//
// SETUP (unchanged): set GEMINI_API_KEY in your environment (free key at
// https://aistudio.google.com/app/apikey). Optional: GEMINI_MODEL.

const fs = require('fs');
const path = require('path');
const db = require('./db');
const { inr } = require('./services/money');   // prices are written ₹1,500, the same as on the website
const priceFacts = require('./services/price-facts');   // every price the assistant says is made from the Prices page's own table

const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;

// The server asks this before calling chat(). We always say yes, because
// chat() has its own no-AI fallback built from website facts.
function isConfigured() { return true; }
function hasGeminiKey() { return !!process.env.GEMINI_API_KEY; }

// ---------- helpers ----------
function htmlToText(s) {
  return String(s || '')
    .replace(/<%[\s\S]*?%>/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#?\w+;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 600);

let policyCache = null;
function getPolicies() {
  if (policyCache) return policyCache;
  const files = [
    ['Shipping policy', 'shipping-policy'], ['Refund policy', 'refund-policy'],
    ['Cancellation policy', 'cancellation-policy'], ['Terms and conditions', 'terms'],
    ['Privacy policy', 'privacy-policy']
  ];
  policyCache = files.map(([label, f]) => {
    try { return { label, text: clean(htmlToText(fs.readFileSync(path.join(__dirname, 'views', f + '.ejs'), 'utf8')), 1100) }; }
    catch (e) { return { label, text: '' }; }
  }).filter(p => p.text);
  return policyCache;
}

// ---------- live knowledge (cached 60s) ----------
let kCache = { at: 0, data: null };
async function getKnowledge() {
  if (kCache.data && Date.now() - kCache.at < 60000) return kCache.data;
  const safe = async (p, d) => { try { return await p; } catch (e) { return d; } };
  const [settings, artTypes, sizes, faqs, offers, how, occasions, cards, artworks] = await Promise.all([
    safe(db.getAllSettings(), {}), safe(db.getArtTypes(), []), safe(db.getSizes(), []),
    safe(db.find('faqs', {}, { created_at: 1 }, 40), []),
    safe(db.find('offers', { active: true }, { created_at: -1 }), []), safe(db.getHowItWorks(), []),
    safe(db.getOccasions(), []), safe(db.find('category_cards', {}), []),
    safe(db.find('artworks', {}, { created_at: -1 }, 15), [])
  ]);
  const s = settings || {};
  const lines = [];
  lines.push(`Business: ${s.site_name || 'Kishor Kanna Arts'} — custom hand-made portraits and artworks made from the customer's photo, shipped worldwide (delivery charge depends on the country and is shown at checkout).`);
  if (s.about_text) lines.push(`About: ${clean(s.about_text, 700)}`);
  if (s.about_mission) lines.push(`Mission: ${clean(s.about_mission, 300)}`);
  if (s.about_years_experience) lines.push(`Experience: ${clean(s.about_years_experience, 20)}+ years`);
  const contact = [];
  if (s.contact_phone) contact.push(`phone ${clean(s.contact_phone, 40)}`);
  if (s.whatsapp_number) contact.push(`WhatsApp ${clean(s.whatsapp_number, 40)}`);
  if (s.contact_email) contact.push(`email ${clean(s.contact_email, 80)}`);
  if (s.contact_address) contact.push(`address ${clean(s.contact_address, 200)}`);
  if (s.business_hours) contact.push(`hours ${clean(s.business_hours, 200)}`);
  if (s.instagram_url) contact.push('Instagram page is linked on the site');
  if (contact.length) lines.push(`Contact: ${contact.join('; ')}`);
  if (s.delivery_note) lines.push(`Delivery note: ${clean(s.delivery_note, 300)}`);
  if (artTypes.length) lines.push(`Art styles offered: ${artTypes.join(', ')}`);
  if (sizes.length) lines.push(`Sizes offered: ${sizes.join(', ')}`);
  // Prices are NOT taken from here (a typed "starting price", an old copy of a style, a price typed on an artwork): they are added at answer time from the
  // price list, by services/price-facts.js - see priceFactsFor() below.
  (cards || []).forEach(c => {
    if (c && c.art_type && c.description) lines.push(`Style "${c.art_type}": ${clean(c.description, 200)}`);
  });
  if ((how || []).length) lines.push('How ordering works: ' + how.map((h, i) => `${i + 1}) ${h.title} — ${h.text}`).join(' '));
  if ((occasions || []).length) lines.push('Popular gift occasions: ' + occasions.map(o => o.name).join(', '));
  (offers || []).forEach(o => lines.push(`Current offer: ${clean(o.title, 100)}${o.discount_percent ? ' (' + o.discount_percent + '% off)' : ''}. ${clean(o.message, 200)}`));
  const aw = (artworks || []).filter(a => a && a.title).slice(0, 10)
    .map(a => `${clean(a.title, 60)} (${clean(a.category, 30)})`);
  if (aw.length) lines.push('Sample artworks in the portfolio: ' + aw.join('; '));
  const faqLines = (faqs || []).filter(f => f && f.question && f.answer).map(f => `Q: ${clean(f.question, 200)} A: ${clean(f.answer, 500)}`);
  const policies = getPolicies();
  const data = { settings: s, lines, faqLines, faqs: (faqs || []).filter(f => f && f.question && f.answer), policies, artTypes, sizes, how: how || [] };
  kCache = { at: Date.now(), data };
  return data;
}

// The price facts for one answer: sentences made from the price list the website itself shows (merged copies, frame, people, delivery). `context` is what the
// chat route already loaded ({ artTypes, sizes, services }); anything missing is read here the same way the route reads it. Never cached, so a price that was
// just changed in Admin is never quoted from the old list. Any trouble gives no price sentences (the assistant then says it is not sure), never a wrong one.
async function priceFactsFor(context) {
  try {
    const c = context || {};
    const services = Array.isArray(c.services) ? c.services : await require('./services/helpers').getAllServices();
    const artTypes = Array.isArray(c.artTypes) ? c.artTypes : await db.getArtTypes();
    const sizes = Array.isArray(c.sizes) ? c.sizes : await db.getSizes();
    const cfg = await require('./services/pricing').getConfig();
    const priceLines = priceFacts.lines({ artTypes, sizes, services, cfg });
    const serviceLines = services.map(sv => ({ title: clean(sv.title || sv.name, 80), d: clean(sv.description, 220) })).filter(x => x.title && x.d)
      .map(x => `Service "${x.title}": ${x.d}`);
    return { priceLines, serviceLines };
  } catch (e) {
    console.error('[chatbot] could not read the price list:', e && e.message);
    return { priceLines: [], serviceLines: [] };
  }
}

// ---------- prompt ----------
function buildSystemPrompt(k) {
  const policyText = k.policies.map(p => `${p.label}: ${p.text}`).join('\n');
  return `You are the friendly customer-support assistant for ${k.settings.site_name || 'Kishor Kanna Arts'}, a custom hand-drawn art studio.

STRICT RULES
- Answer ONLY using the WEBSITE FACTS below. If the answer is there, give it clearly and completely (include prices, sizes, steps and contact details when asked).
- If the answer is NOT in the facts, say honestly that you are not sure and give the phone, WhatsApp or email from the facts so they can ask the team. Never invent prices, delivery days, discounts, policies or promises.
- Reply in the same language the customer writes in (English, Hindi, Telugu, Tamil, etc.). Warm, simple, short: 2-4 sentences unless more detail is needed.
- Plain text only: no Markdown, no asterisks, no links or URLs. Name pages in words (e.g. "the Track Order page").
- Ordering flow on this site: browse Portfolio/Services, open the Order page, pick art style and size, upload a reference photo and give the delivery address, then place the order. The studio confirms the order and sends the UPI payment details (UPI ID and a QR code) by email and WhatsApp. The customer pays the advance by UPI, then sends the UTR number and a payment screenshot on the Pay page. Work starts after the advance is checked in the bank. When the artwork is ready the customer approves it and pays the remaining balance the same way; it is packed and shipped after the full payment is checked. The customer tracks the order on the Track Order page. Payment is by UPI only (no cards or net banking).
- Encourage the customer to place an order when it fits, without being pushy.

WEBSITE FACTS
${k.lines.concat(k.serviceLines || []).join('\n')}

PRICES (in Indian rupees; these are exactly the prices on the Prices page. Quote only these numbers and never work out or guess another price)
${(k.priceLines || []).join('\n') || '(no prices are set yet - say you are not sure and give the contact details)'}

FREQUENTLY ASKED QUESTIONS
${k.faqLines.join('\n') || '(none added yet)'}

POLICIES
${policyText}`;
}

// ---------- no-AI fallback (also used if Gemini errors) ----------
const STOP = new Set('the and for are you your with what how can does do is a an of to in on it i me my we our this that have has will would from about please tell any there their they them'.split(' '));
const words = t => String(t || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
const contactLine = s => {
  const bits = [];
  if (s.whatsapp_number) bits.push('WhatsApp ' + s.whatsapp_number);
  if (s.contact_phone) bits.push('call ' + s.contact_phone);
  if (s.contact_email) bits.push('email ' + s.contact_email);
  return bits.length ? bits.join(', ') : 'the Contact page';
};
const firstSentences = (t, n) => (String(t).match(/[^.!?]+[.!?]+/g) || [t]).slice(0, n).join(' ').trim();

function fallbackAnswer(q, k) {
  const s = k.settings; const ql = String(q || '').toLowerCase(); const qw = words(q);
  // 1) best FAQ match
  let best = null, bestScore = 0;
  k.faqs.forEach(f => {
    const fw = new Set(words(f.question + ' ' + f.answer));
    const hit = qw.filter(w => fw.has(w)).length;
    const score = qw.length ? hit / qw.length : 0;
    if (hit >= 2 && score > bestScore) { best = f; bestScore = score; }
  });
  if (best && bestScore >= 0.5) return clean(best.answer, 600);
  // 2) topic answers from real data
  if (/price|cost|rate|how much|charges|budget/.test(ql)) {
    const pl = k.priceLines || [];
    if (pl.length) return 'Our prices — ' + pl.slice(0, 8).join(' ') + ' Your exact total, with delivery, shows on the Order page.';
  }
  const pol = n => (k.policies.find(p => p.label.toLowerCase().indexOf(n) === 0) || {}).text;
  if (/ship|deliver|courier|dispatch|how long|days|when will/.test(ql) && pol('shipping')) return firstSentences(pol('shipping').replace(/^Shipping Policy\s*/i, ''), 3);
  if (/refund|money back|return/.test(ql) && pol('refund')) return firstSentences(pol('refund').replace(/^Refund Policy\s*/i, ''), 3);
  if (/cancel/.test(ql) && pol('cancellation')) return firstSentences(pol('cancellation').replace(/^Cancellation Policy\s*/i, ''), 3);
  if (/track|status|where is my/.test(ql)) return 'You can track your order anytime on the Track Order page using your order code and phone number.';
  if (/contact|phone|call|whatsapp|email|address|location|reach|hours|timing/.test(ql)) return `You can reach us: ${contactLine(s)}${s.business_hours ? '. Hours: ' + s.business_hours : ''}.`;
  if (/style|type|pencil|canvas|pen|digital|painting|portrait|size/.test(ql) && k.artTypes.length) return `We make: ${k.artTypes.join(', ')}.${k.sizes.length ? ' Sizes: ' + k.sizes.join(', ') + '.' : ''} Tell me which one you like and I will guide you.`;
  if (/order|how|start|buy|book|process/.test(ql) && k.how.length) return 'Ordering is simple: ' + k.how.map((h, i) => `${i + 1}) ${h.title}`).join(', ') + '. You can start on the Order page.';
  return `I'm not fully sure about that one. Please ask our team directly — ${contactLine(s)} — and they will help you quickly.`;
}

// ---------- main ----------
// messages: [{ role: 'user'|'assistant', content }]
async function chat(messages, context) {
  const k = Object.assign({}, await getKnowledge(), await priceFactsFor(context));
  const lastUser = ([...messages].reverse().find(m => m.role === 'user') || {}).content || '';
  if (!hasGeminiKey()) return fallbackAnswer(lastUser, k);
  try {
    const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
    const res = await fetch(`${GEMINI_URL}?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemPrompt(k) }] },
        contents, generationConfig: { maxOutputTokens: 500, temperature: 0.3 }
      })
    });
    if (!res.ok) throw new Error(`Gemini API error (${res.status}): ${(await res.text().catch(() => '')).slice(0, 200)}`);
    const data = await res.json();
    const reply = ((data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || []).map(p => p.text).join('').trim();
    if (!reply) throw new Error('Gemini returned an empty reply.');
    return reply;
  } catch (err) {
    console.error('[chatbot] Gemini failed, using website-facts fallback:', err.message);
    return fallbackAnswer(lastUser, k);
  }
}

module.exports = { chat, isConfigured, buildSystemPrompt, getKnowledge, fallbackAnswer, priceFactsFor };
