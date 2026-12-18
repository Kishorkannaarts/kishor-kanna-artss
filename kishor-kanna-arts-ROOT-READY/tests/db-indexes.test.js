// The database safety nets are really asked for when the site starts. This runs the REAL db.initSchema() against a small
// recording stand-in for the MongoDB driver and reads back exactly which indexes it asks MongoDB to build, and in which order.
// (A live MongoDB cannot be reached from the test machine. The one check that needs the real database is on the Atlas "Indexes" tab:
// orders -> original_lock_1 -> UNIQUE, SPARSE. See ACCEPTANCE_TESTS.md.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

process.env.MONGODB_URI = 'mongodb://stand-in.test/kka';
const dbPath = require.resolve('../db');

// A recording MongoDB driver. failOn(collection, spec) -> true makes that createIndex fail like MongoDB does for duplicate data.
function recorder(opts) {
  const o = opts || {};
  const log = [];
  class MongoClient {
    constructor(uri) { log.push({ type: 'client', uri }); }
    async connect() { log.push({ type: 'connect' }); }
    db(name) {
      log.push({ type: 'use', name });
      return { collection: (col) => ({
        async updateOne(filter, update, options) { log.push({ type: 'updateOne', col, filter, update, options }); return { matchedCount: 1 }; },
        async updateMany(filter, update) { log.push({ type: 'updateMany', col, filter, update }); return { matchedCount: 0 }; },
        async createIndex(spec, options) {
          log.push({ type: 'createIndex', col, spec, options });
          if (o.failOn && o.failOn(col, spec)) { const e = new Error('E11000 duplicate key error collection: ' + col + ' index: ' + Object.keys(spec)[0] + '_1'); e.code = 11000; throw e; }
          return Object.keys(spec).map((k) => k + '_' + spec[k]).join('_');
        }
      }) };
    }
  }
  return { MongoClient, log };
}

// Loads a fresh copy of the real db.js whose "mongodb" is the recording driver.
function loadDb(rec) {
  delete require.cache[dbPath];
  const realLoad = Module._load;
  Module._load = function (request, parent) {
    if (request === 'mongodb' && parent && parent.filename === dbPath) {
      const real = realLoad.apply(this, arguments);
      return { ObjectId: real.ObjectId, MongoClient: rec.MongoClient };
    }
    return realLoad.apply(this, arguments);
  };
  try { return require('../db'); } finally { Module._load = realLoad; }
}

const indexes = (rec) => rec.log.filter((x) => x.type === 'createIndex');
const find = (rec, col, field) => indexes(rec).find((x) => x.col === col && Object.keys(x.spec)[0] === field);

test('starting the site builds the unique original_lock index on orders (unique AND sparse)', async () => {
  const rec = recorder();
  await loadDb(rec).initSchema();
  const ix = find(rec, 'orders', 'original_lock');
  assert.ok(ix, 'MongoDB was asked to build an index on orders.original_lock');
  assert.deepEqual(ix.spec, { original_lock: 1 });
  assert.equal(ix.options.unique, true, 'unique: two orders can never hold the same artwork');
  assert.equal(ix.options.sparse, true, 'sparse: the many orders with no lock are not counted as duplicates of each other');
  assert.equal(indexes(rec).filter((x) => x.col === 'orders' && 'original_lock' in x.spec).length, 1, 'asked for once');
});

test('the other database safety nets are built too (one order code, one form token, one open payment, one use of a UTR, one email per event, one review per order)', async () => {
  const rec = recorder();
  await loadDb(rec).initSchema();
  const want = [
    ['orders', 'order_code', { unique: true }],
    ['orders', 'checkout_token', { unique: true, sparse: true }],
    ['manual_payments', 'utr_lock', { unique: true, sparse: true }],
    ['manual_payments', 'open_lock', { unique: true, sparse: true }],
    ['testimonials', 'review_lock', { unique: true, sparse: true }],
    ['outbox', 'dedupe_key', { unique: true, sparse: true }],
    ['notification_log', 'dedupe_key', { unique: true, sparse: true }],
    ['track_otps', 'order_id', { unique: true }]
  ];
  for (const [col, field, opts] of want) {
    const ix = find(rec, col, field);
    assert.ok(ix, col + '.' + field + ' index is built');
    Object.keys(opts).forEach((k) => assert.equal(ix.options[k], opts[k], col + '.' + field + ' is ' + k));
  }
});

test('old locks on unpaid orders are cleared BEFORE the unique index is built, and paid orders keep theirs', async () => {
  const rec = recorder();
  await loadDb(rec).initSchema();
  const iClean = rec.log.findIndex((x) => x.type === 'updateMany' && x.col === 'orders');
  const iIndex = rec.log.findIndex((x) => x.type === 'createIndex' && x.col === 'orders' && 'original_lock' in x.spec);
  assert.ok(iClean >= 0 && iIndex >= 0);
  assert.ok(iClean < iIndex, 'the clean-up runs first, so an old unpaid lock can never make the index build fail and stop the site starting');
  const clean = rec.log[iClean];
  assert.deepEqual(clean.update, { $unset: { original_lock: '' } });
  assert.deepEqual(clean.filter.original_lock, { $exists: true });
  assert.deepEqual(clean.filter.advance_paid, { $ne: true }, 'an order whose advance was paid is not touched');
  assert.deepEqual(clean.filter.balance_paid, { $ne: true }, 'an order whose balance was paid is not touched');
  assert.equal(Object.keys(clean.filter).sort().join(), 'advance_paid,balance_paid,original_lock', 'nothing else widens the clean-up');
});

test('if MongoDB refuses to build the original_lock index, start-up FAILS instead of running without it', async () => {
  const rec = recorder({ failOn: (col, spec) => col === 'orders' && 'original_lock' in spec });
  await assert.rejects(() => loadDb(rec).initSchema(), /E11000|original_lock/);
  assert.equal(find(rec, 'orders', 'checkout_token'), undefined, 'nothing after the failed index is quietly carried on with');
});

test('starting again is safe: the same index is asked for in exactly the same way (MongoDB ignores one that already exists)', async () => {
  const first = recorder(), second = recorder();
  await loadDb(first).initSchema();
  await loadDb(second).initSchema();
  assert.deepEqual(indexes(second).map((x) => [x.col, x.spec, x.options]), indexes(first).map((x) => [x.col, x.spec, x.options]));
});

test('the website only starts listening after the database is ready, and stops if it cannot get ready', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = src.indexOf('initDbWithRetry()\n');
  assert.ok(start > 0, 'server.js starts through initDbWithRetry()');
  const tail = src.slice(start);
  assert.ok(tail.indexOf('.then(') < tail.indexOf('app.listen('), 'app.listen only runs inside .then(), after initSchema succeeded');
  assert.match(tail, /\.catch\(\(err\) => \{[\s\S]*process\.exit\(1\)/, 'a failed start-up exits instead of serving without the safety nets');
  assert.match(src, /await db\.initSchema\(\)/);
  assert.match(src, /attempt === maxAttempts\) throw err/, 'a short outage is retried, a real failure is not hidden');
});
