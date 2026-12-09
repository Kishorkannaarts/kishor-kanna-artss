// The email queue (services/outbox.js). Queueing an email only writes a row in the database; the mail library is needed only to SEND.
// This is the bug that made "the reservation ended" email vanish on a machine where the mail library was missing: queueing used to
// load that library first, failed, and the failure was only logged, so nothing was ever queued.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { createFakeMongo } = require('./fake-mongo');

const fake = createFakeMongo();
// The pretend database has no findOneAndUpdate; this small stand-in claims the oldest due row, like MongoDB does.
{
  const getDB = fake.db.getDB.bind(fake.db);
  fake.db.getDB = async () => {
    const real = await getDB();
    return { collection: (name) => {
      const c = real.collection(name);
      return Object.assign({}, c, {
        async findOneAndUpdate(filter, update) {
          const rows = (await c.find(filter).toArray()).sort((a, b) => String(a.next_attempt_at).localeCompare(String(b.next_attempt_at)));
          const row = rows[0];
          if (!row) return null;
          const r = await c.updateOne({ _id: row._id, status: filter.status }, update);
          return r && r.matchedCount === 1 ? { value: Object.assign({}, row, update.$set) } : null;
        }
      });
    } };
  };
}
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fake.db };

// Controls what happens when services/outbox.js asks for the mail library. It starts as MISSING, so the file itself must load (and
// queue emails) on a machine where the mail library is not there; a version of outbox.js that loads it at the top fails right here.
const mail = { loads: 0, sent: [], mode: 'missing', result: { sent: true } };
const realLoad = Module._load;
Module._load = function (request, parent) {
  if (parent && /[\\/]services[\\/]outbox\.js$/.test(parent.filename || '') && /(^|[\\/])mailer$/.test(request)) {
    mail.loads += 1;
    if (mail.mode === 'missing') { const e = new Error("Cannot find module 'nodemailer'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
    return { async sendMail(m) { mail.sent.push(m); return mail.result; }, isConfigured: () => true };
  }
  return realLoad.apply(this, arguments);
};
const outbox = require('../services/outbox');
test.after(() => { Module._load = realLoad; });

function reset(mode) {
  fake.reset();
  fake.unique('outbox', 'dedupe_key');
  mail.loads = 0; mail.sent.length = 0; mail.mode = mode || 'works'; mail.result = { sent: true };
}
const rows = () => fake.all('outbox');
const msg = (over) => Object.assign({ to: 'asha@example.com', subject: 'Your reservation has ended', html: '<p>Hi</p>', kind: 'reservation_expired', dedupeKey: 'reservation_expired:1' }, over);

test('an email is queued even when the mail library cannot be loaded at all', async () => {
  reset('missing');
  assert.equal(await outbox.enqueueMail(msg()), true);
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].status, 'pending');
  assert.equal(rows()[0].to, 'asha@example.com');
  assert.equal(rows()[0].kind, 'reservation_expired');
  assert.equal(mail.loads, 0, 'queueing never asks for the mail library');
});

test('the same event queued twice is still ONE email', async () => {
  reset();
  assert.equal(await outbox.enqueueMail(msg()), true);
  assert.equal(await outbox.enqueueMail(msg()), null);
  assert.equal(rows().length, 1);
  assert.equal(await outbox.enqueueMail(msg({ dedupeKey: 'reservation_expired:2' })), true, 'a different order is a different email');
  assert.equal(rows().length, 2);
});

test('no address, no email: nothing is queued', async () => {
  reset();
  assert.equal(await outbox.enqueueMail(msg({ to: '' })), null);
  assert.equal(rows().length, 0);
});

test('sending: a queued email goes out through the mail library and is marked sent', async () => {
  reset();
  await outbox.enqueueMail(msg());
  await outbox.processOutbox(5);
  assert.equal(mail.loads, 1, 'the library is loaded only when it is time to send');
  assert.equal(mail.sent.length, 1);
  assert.deepEqual([mail.sent[0].to, mail.sent[0].subject], ['asha@example.com', 'Your reservation has ended']);
  assert.equal(rows()[0].status, 'sent');
});

test('sending: a failed send is tried again later, and is given up on after five tries', async () => {
  reset();
  await outbox.enqueueMail(msg());
  mail.result = { error: 'provider is down' };
  await outbox.processOutbox(5);
  assert.equal(rows()[0].status, 'pending');
  assert.equal(rows()[0].attempts, 1);
  assert.ok(rows()[0].next_attempt_at > new Date().toISOString(), 'the next try is later');
  for (let i = 0; i < 4; i += 1) { rows()[0].next_attempt_at = new Date(Date.now() - 1000).toISOString(); await outbox.processOutbox(5); }
  assert.equal(rows()[0].status, 'failed');
  assert.equal(rows()[0].attempts, 5);
  assert.equal(rows()[0].last_error, 'provider is down');
});

test('sending when the mail library cannot be loaded: nothing is claimed, so no email is left stuck as "sending"', async () => {
  reset();
  await outbox.enqueueMail(msg());
  mail.mode = 'missing';
  await assert.rejects(() => outbox.processOutbox(5), /nodemailer/);
  assert.equal(rows()[0].status, 'pending', 'still waiting, ready for the next run');
  mail.mode = 'works';
  await outbox.processOutbox(5);
  assert.equal(rows()[0].status, 'sent', 'and it goes out as soon as the library is available');
});
