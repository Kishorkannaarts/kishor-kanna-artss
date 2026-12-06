// WhatsApp sending (whatsapp.js): phone numbers, the values put into a template, and the request sent to Meta.
// Meta rejects a message when the number has no country code, or when a template value is empty, has a line break or tab,
// or has more than four spaces in a row. These tests make sure every message is cleaned before it is sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const wa = require('../whatsapp');

const ENV_KEYS = ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_API_VERSION', 'DEFAULT_COUNTRY_CODE'];
function withEnv(env, fn) {
  const saved = {}; ENV_KEYS.forEach((k) => { saved[k] = process.env[k]; delete process.env[k]; });
  Object.assign(process.env, env || {});
  const done = () => ENV_KEYS.forEach((k) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
  try { const r = fn(); if (r && typeof r.then === 'function') return r.finally(done); done(); return r; } catch (e) { done(); throw e; }
}
// Replaces fetch for one test and records every request.
async function withFetch(reply, fn) {
  const real = global.fetch; const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return reply; };
  try { await fn(calls); } finally { global.fetch = real; }
}
const ok = (json) => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) });
const CONFIGURED = { WHATSAPP_TOKEN: 'tok', WHATSAPP_PHONE_NUMBER_ID: '12345' };

// ---------------------------------------------------------------- phone numbers
test('toE164: every way customers type their number ends up as +country code + number', () => withEnv({}, () => {
  const table = {
    '9876543210': '+919876543210', '98765 43210': '+919876543210', '098765 43210': '+919876543210', '09876543210': '+919876543210',
    '+91 98765 43210': '+919876543210', '(+91) 98765-43210': '+919876543210', ' +919876543210 ': '+919876543210', '+91-98765-43210': '+919876543210',
    '919876543210': '+919876543210', '91 98765 43210': '+919876543210', '0091 98765 43210': '+919876543210',
    '+44 7911 123456': '+447911123456', '447911123456': '+447911123456', '0044 7911 123456': '+447911123456',
    '+1 (415) 555-0123': '+14155550123', '14155550123': '+14155550123',
    '98+76 543210': '+919876543210', '98765': '+9198765'
  };
  for (const [typed, e164] of Object.entries(table)) assert.equal(wa.toE164(typed), e164, JSON.stringify(typed));
  for (const nothing of [null, undefined, '', '   ', 'abc', '+', '000', '+ -']) assert.equal(wa.toE164(nothing), null, JSON.stringify(nothing));
  assert.equal(wa.toE164(9876543210), '+919876543210', 'a number typed as a number');
}));

test('toE164: the shop\'s own country comes from DEFAULT_COUNTRY_CODE', () => {
  withEnv({ DEFAULT_COUNTRY_CODE: '1' }, () => { assert.equal(wa.toE164('4155550123'), '+14155550123'); assert.equal(wa.toE164('+919876543210'), '+919876543210'); });
  withEnv({ DEFAULT_COUNTRY_CODE: '+44 ' }, () => assert.equal(wa.toE164('7911123456'), '+447911123456'));
  withEnv({ DEFAULT_COUNTRY_CODE: 'abc' }, () => assert.equal(wa.toE164('9876543210'), '+919876543210', 'nonsense falls back to 91'));
});

test('the order notifications use that same conversion (one version of it, not two)', () => {
  const dbPath = require.resolve('../db'); const had = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {} };
  try {
    delete require.cache[require.resolve('../notify')];
    const notify = require('../notify');
    assert.equal(notify.toE164, wa.toE164);
    assert.equal(notify.toE164('91 98765 43210'), '+919876543210');
  } finally { delete require.cache[require.resolve('../notify')]; if (had) require.cache[dbPath] = had; else delete require.cache[dbPath]; }
});

// ---------------------------------------------------------------- values put into a template
test('cleanParam: never empty, no line breaks or tabs, no runs of spaces, not too long', () => {
  const t = {
    'Asha Rao': 'Asha Rao', '  Asha   Rao  ': 'Asha Rao', 'Line one\nLine two': 'Line one Line two', 'a\r\nb\tc': 'a b c', 'x\n\n\n\ny': 'x y',
    'five     spaces': 'five spaces', 'non breaking': 'non breaking', 'tab\t\t\tseparated': 'tab separated',
    '': '-', '   ': '-', '\n\t': '-', null: '-', undefined: '-'
  };
  for (const [input, out] of Object.entries(t)) assert.equal(wa.cleanParam(input === 'null' ? null : input === 'undefined' ? undefined : input), out, JSON.stringify(input));
  assert.equal(wa.cleanParam(null), '-'); assert.equal(wa.cleanParam(undefined), '-');
  assert.equal(wa.cleanParam(0), '0'); assert.equal(wa.cleanParam(2500), '2500');
  assert.equal(wa.cleanParam('x'.repeat(2000)).length, 900);
  for (const v of ['a\nb', ' a  b ', '', null, 'x'.repeat(5000)]) { const c = wa.cleanParam(v); assert.ok(c && !/[\n\r\t]/.test(c) && !/ {2,}/.test(c) && c.length <= 900, JSON.stringify(v)); }
});

// ---------------------------------------------------------------- the request that is sent
test('sendTemplate sends digits-only numbers, cleaned values and the standard English language code', () => withEnv(CONFIGURED, () => withFetch(ok({ messages: [{ id: 'wamid.1' }] }), async (calls) => {
  const r = await wa.sendTemplate({ to: '+91 98765 43210', template: 'kka_date_rejected', params: ['Asha\nRao', 'KKA-1', '', undefined, 'Please pick\n\na new   date'] });
  assert.deepEqual(r, { messages: [{ id: 'wamid.1' }] });
  assert.equal(calls.length, 1);
  const { url, init, body } = calls[0];
  assert.equal(url, 'https://graph.facebook.com/v24.0/12345/messages');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer tok');
  assert.equal(body.messaging_product, 'whatsapp'); assert.equal(body.type, 'template');
  assert.equal(body.to, '919876543210', 'no plus, no spaces');
  assert.equal(body.template.name, 'kka_date_rejected');
  assert.deepEqual(body.template.language, { code: 'en' });
  assert.deepEqual(body.template.components, [{ type: 'body', parameters: ['Asha Rao', 'KKA-1', '-', '-', 'Please pick a new date'].map((text) => ({ type: 'text', text })) }]);
})));

test('sendTemplate adds the country code to a bare 10-digit number and keeps other countries as they are', () => withEnv(CONFIGURED, () => withFetch(ok({}), async (calls) => {
  await wa.sendTemplate({ to: '9876543210', template: 't', params: ['a'] });
  await wa.sendTemplate({ to: '919876543210', template: 't', params: ['a'] });
  await wa.sendTemplate({ to: '+447911123456', template: 't', params: ['a'] });
  await wa.sendTemplate({ to: '0044 7911 123456', template: 't', params: ['a'], language: 'en_US' });
  assert.deepEqual(calls.map((c) => c.body.to), ['919876543210', '919876543210', '447911123456', '447911123456']);
  assert.equal(calls[3].body.template.language.code, 'en_US');
})));

test('sendTemplate leaves out the parameter list when a template has no placeholders', () => withEnv(CONFIGURED, () => withFetch(ok({}), async (calls) => {
  await wa.sendTemplate({ to: '9876543210', template: 'plain_hello' });
  await wa.sendTemplate({ to: '9876543210', template: 'plain_hello', params: [] });
  await wa.sendTemplate({ to: '9876543210', template: 'plain_hello', params: 'not a list' });
  for (const c of calls) assert.ok(!('components' in c.body.template), 'an empty parameter list is rejected by Meta');
})));

test('sendTemplate: the Meta version can be changed from the settings, and nonsense is ignored', () => {
  const urlFor = (v) => withEnv(Object.assign({}, CONFIGURED, v === undefined ? {} : { WHATSAPP_API_VERSION: v }), () => withFetch(ok({}), async (calls) => {
    await wa.sendTemplate({ to: '9876543210', template: 't', params: ['a'] }); urlFor.last = calls[0].url;
  }));
  return (async () => {
    await urlFor(undefined); assert.match(urlFor.last, /\/v24\.0\/12345\/messages$/);
    await urlFor('v25.0'); assert.match(urlFor.last, /\/v25\.0\/12345\/messages$/);
    await urlFor(' v26.0 '); assert.match(urlFor.last, /\/v26\.0\//);
    for (const bad of ['latest', 'v2', '25.0', 'v25', 'v25.0/../x', '']) { await urlFor(bad); assert.match(urlFor.last, /\/v24\.0\//, JSON.stringify(bad)); }
  })();
});

test('sendTemplate: not set up, no number, and Meta refusing', async () => {
  await withEnv({}, () => withFetch(ok({}), async (calls) => {
    const log = console.log; console.log = () => {};
    try { assert.deepEqual(await wa.sendTemplate({ to: '9876543210', template: 't', params: ['a'] }), { skipped: true }); } finally { console.log = log; }
    assert.equal(calls.length, 0, 'nothing is sent when WhatsApp is not set up');
  }));
  await withEnv(CONFIGURED, () => withFetch(ok({}), async (calls) => {
    for (const to of [undefined, null, '', 'abc', '+']) await assert.rejects(wa.sendTemplate({ to, template: 't', params: ['a'] }), /no usable phone number/, JSON.stringify(to));
    assert.equal(calls.length, 0);
  }));
  await withEnv(CONFIGURED, () => withFetch({ ok: false, status: 400, text: async () => '{"error":{"code":132018}}', json: async () => ({}) }, async () => {
    await assert.rejects(wa.sendTemplate({ to: '9876543210', template: 't', params: ['a'] }), /WhatsApp API error \(400\): \{"error":\{"code":132018\}\}/);
  }));
});

test('the setup notes in whatsapp.js mention the two optional settings', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'whatsapp.js'), 'utf8');
  assert.match(src, /DEFAULT_COUNTRY_CODE/); assert.match(src, /WHATSAPP_API_VERSION/);
});
