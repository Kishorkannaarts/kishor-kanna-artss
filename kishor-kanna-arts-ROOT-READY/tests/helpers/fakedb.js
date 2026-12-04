// Tiny in-memory stand-in for MongoDB (just the operations our services use). Test-only.
let seq = 0;
class ObjectId { constructor(v) { this.s = v ? String(v) : (++seq).toString(16).padStart(24, '0'); } toString() { return this.s; } }
const same = (a, b) => String(a) === String(b);
function matches(doc, q) {
  return Object.keys(q || {}).every((k) => {
    const v = q[k], d = doc[k];
    if (v && typeof v === 'object' && !(v instanceof ObjectId)) {
      if ('$in' in v) return v.$in.some((x) => same(x, d));
      if ('$ne' in v) return !same(v.$ne, d);
      if ('$exists' in v) return (d !== undefined) === v.$exists;
      if ('$lte' in v) return d !== undefined && d <= v.$lte;
      if ('$lt' in v) return d !== undefined && d < v.$lt;
    }
    return same(v, d);
  });
}
const store = {};
const uniqueFields = { manual_payments: 'utr_lock', payment_transactions: '_id', outbox: 'dedupe_key' };
function apply(r, u) {
  Object.assign(r, u.$set || {}); Object.keys(u.$unset || {}).forEach((k) => delete r[k]);
  if (u.$push) Object.keys(u.$push).forEach((k) => { r[k] = (r[k] || []).concat([u.$push[k]]); });
}
function collection(name) {
  const rows = store[name] = store[name] || [];
  return {
    insertOne: async (doc) => {
      if (!doc._id) doc._id = new ObjectId();
      const uk = uniqueFields[name];
      if (uk && doc[uk] !== undefined && rows.some((r) => same(r[uk], doc[uk]))) { const e = new Error('dup'); e.code = 11000; throw e; }
      rows.push(doc); return { insertedId: doc._id };
    },
    findOne: async (q) => rows.find((r) => matches(r, q)) || null,
    find: (q) => {
      let out = rows.filter((r) => matches(r, q));
      const wrap = (arr) => ({ toArray: async () => arr, limit: (n) => wrap(arr.slice(0, n)) });
      return Object.assign(wrap(out), { sort: (s) => { const k = Object.keys(s)[0]; out = out.slice().sort((a, b) => (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * s[k]); return wrap(out); } });
    },
    updateOne: async (q, u) => { const r = rows.find((x) => matches(x, q)); if (!r) return { matchedCount: 0 }; apply(r, u); return { matchedCount: 1 }; },
    updateMany: async (q, u) => { const hit = rows.filter((x) => matches(x, q)); hit.forEach((r) => apply(r, u)); return { matchedCount: hit.length, modifiedCount: hit.length }; },
    findOneAndUpdate: async (q, u, opts) => {
      let hit = rows.filter((x) => matches(x, q));
      if (opts && opts.sort) { const k = Object.keys(opts.sort)[0]; hit = hit.sort((a, b) => (a[k] > b[k] ? 1 : -1) * opts.sort[k]); }
      if (!hit.length) return null; apply(hit[0], u); return hit[0];
    },
    deleteOne: async (q) => { const i = rows.findIndex((r) => matches(r, q)); if (i >= 0) rows.splice(i, 1); },
    countDocuments: async (q) => rows.filter((r) => matches(r, q)).length
  };
}
const dbStub = {
  ObjectId, getDB: async () => ({ collection }),
  normalize: (d) => (d ? Object.assign({}, d, { id: String(d._id) }) : d),
  findById: async (c, id) => collection(c).findOne({ _id: id }),
  findOne: async (c, q) => collection(c).findOne(q),
  insertOne: async (c, d) => { await collection(c).insertOne(d); return dbStub.normalize(d); },
  updateById: async (c, id, set) => collection(c).updateOne({ _id: id }, { $set: set })
};
module.exports = { ObjectId, store, collection, dbStub, nextId: () => ++seq };
