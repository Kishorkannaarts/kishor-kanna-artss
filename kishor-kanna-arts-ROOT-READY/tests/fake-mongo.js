// A small pretend MongoDB for the refer / discount / wallet tests (not a test itself: the test runner only runs *.test.js).
// It behaves like the real thing where these tests need it to:
//  - one update changes ONE document in ONE step, so two clicks at the same moment cannot both win ("atomic")
//  - $set (also a dotted place such as 'submissions.2.feedback'), $inc, $unset, $push, $addToSet, $pull and the filters $ne, $gt, $gte, $lt, $lte, $in, $nin, $exists, $or, $and and the coupon's $expr check
//  - a filter on a list field matches when the list contains the value (like MongoDB)
//  - modifiedCount is 1 only when something really changed (setting a field to the value it already has changes nothing)
//  - every call lets other callers run first (an `await`), so tests can really make two requests overlap
//  - faults can be planted (the Nth call to a collection fails) and hooks can run right after a read
class OID { constructor(v) { this.v = String(v); } toString() { return this.v; } }

function createFakeMongo() {
  const data = {};                // collection name -> array of documents
  const hooks = { afterFindById: null };
  const faults = [];              // { col, op, left } -> the next `left` calls to col.op throw
  const calls = [];               // every write, in order: { col, op, filter, update }

  const col = (name) => data[name] || (data[name] = []);
  const idOf = (d) => String(d._id);
  const clone = (d) => (d ? JSON.parse(JSON.stringify(d)) : d);

  // MongoDB's idea of "true" inside an expression: not false, null, undefined or 0
  const truthy = (v) => !(v === false || v === null || v === undefined || v === 0);

  // The few expression operators the website uses inside $expr (the coupon "uses left" check)
  function evalExpr(doc, e) {
    if (typeof e === 'string' && e.startsWith('$')) return doc[e.slice(1)];
    if (Array.isArray(e) || e === null || typeof e !== 'object') return e;
    const op = Object.keys(e)[0];
    const a = [].concat(e[op]).map((x) => evalExpr(doc, x));
    switch (op) {
      case '$or': return a.some(truthy);
      case '$and': return a.every(truthy);
      case '$not': return !truthy(a[0]);
      case '$lt': return a[0] < a[1];
      case '$lte': return a[0] <= a[1];
      case '$gt': return a[0] > a[1];
      case '$gte': return a[0] >= a[1];
      case '$eq': return a[0] === a[1];
      case '$ifNull': return (a[0] === null || a[0] === undefined) ? a[1] : a[0];
      default: throw new Error('fake mongo: unsupported expression ' + op);
    }
  }

  function matches(doc, filter) {
    return Object.keys(filter || {}).every((k) => {
      const want = filter[k];
      if (k === '$or') return want.some((f) => matches(doc, f));
      if (k === '$and') return want.every((f) => matches(doc, f));
      if (k === '$expr') return truthy(evalExpr(doc, want));
      const have = doc[k];
      if (want && typeof want === 'object' && !(want instanceof OID) && !Array.isArray(want)) {
        return Object.keys(want).every((op) => {
          const v = want[op];
          if (op === '$ne') return k === '_id' ? String(have) !== String(v) : have !== v;
          if (op === '$gt') return have != null && have > v;
          if (op === '$gte') return have != null && have >= v;
          if (op === '$lt') return have != null && have < v;
          if (op === '$lte') return have != null && have <= v;
          if (op === '$nin') return !v.some((x) => (k === '_id' ? String(x) === String(have) : x === have));
          if (op === '$in') return v.some((x) => (k === '_id' ? String(x) === String(have) : x === have));
          if (op === '$exists') return (have !== undefined) === !!v;
          throw new Error('fake mongo: unsupported filter ' + op);
        });
      }
      if (Array.isArray(have) && !Array.isArray(want)) return have.some((x) => x === want);
      return k === '_id' ? String(have) === String(want) : have === want;
    });
  }

  // sets doc['a.b.c'] the way MongoDB does: walks into objects and list positions
  function setPath(doc, path, value) {
    const parts = path.split('.');
    let cur = doc;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (cur[parts[i]] === undefined || cur[parts[i]] === null) cur[parts[i]] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }

  function apply(doc, u) {
    const before = JSON.stringify(doc);
    Object.keys(u).forEach((op) => { if (!['$set', '$inc', '$unset', '$push', '$addToSet', '$pull'].includes(op)) throw new Error('fake mongo: unsupported update ' + op); });
    Object.entries(u.$set || {}).forEach(([k, v]) => { if (k.includes('.')) setPath(doc, k, v); else doc[k] = v; });
    Object.keys(u.$unset || {}).forEach((k) => { delete doc[k]; });
    Object.entries(u.$inc || {}).forEach(([k, v]) => { doc[k] = (Number(doc[k]) || 0) + v; });
    Object.entries(u.$push || {}).forEach(([k, v]) => { doc[k] = (doc[k] || []).concat([v]); });
    Object.entries(u.$addToSet || {}).forEach(([k, v]) => { const list = doc[k] || []; doc[k] = list.includes(v) ? list : list.concat([v]); });
    Object.entries(u.$pull || {}).forEach(([k, v]) => { doc[k] = (doc[k] || []).filter((x) => x !== v); });
    return JSON.stringify(doc) !== before;
  }

  function maybeFail(name, op) {
    const f = faults.find((x) => x.col === name && x.op === op && x.left > 0);
    if (f) { f.left -= 1; throw new Error('pretend database failure (' + name + '.' + op + ')'); }
  }

  const collection = (name) => ({
    async updateOne(filter, update) {
      await null;                                   // let other requests run first
      maybeFail(name, 'updateOne');
      calls.push({ col: name, op: 'updateOne', filter, update });
      const doc = col(name).find((d) => matches(d, filter));
      if (!doc) return { matchedCount: 0, modifiedCount: 0 };
      return { matchedCount: 1, modifiedCount: apply(doc, update) ? 1 : 0 };
    },
    async insertOne(doc) {
      await null;
      maybeFail(name, 'insertOne');
      calls.push({ col: name, op: 'insertOne', doc });
      const d = Object.assign({ _id: doc._id !== undefined ? doc._id : name + '-' + (col(name).length + 1) }, doc);
      col(name).push(d);
      return { insertedId: d._id };
    },
    async updateMany(filter, update) {
      await null;
      calls.push({ col: name, op: 'updateMany', filter, update });
      const docs = col(name).filter((d) => matches(d, filter));
      let modified = 0;
      docs.forEach((d) => { if (apply(d, update)) modified += 1; });
      return { matchedCount: docs.length, modifiedCount: modified };
    },
    async deleteMany(filter) {
      await null;
      calls.push({ col: name, op: 'deleteMany', filter });
      const keep = col(name).filter((d) => !matches(d, filter));
      const deleted = col(name).length - keep.length;
      data[name] = keep;
      return { deletedCount: deleted };
    },
    async countDocuments(filter) { await null; return col(name).filter((d) => matches(d, filter)).length; },
    async findOne(filter) { await null; return clone(col(name).find((d) => matches(d, filter)) || null); },
    // like the driver's cursor: .sort({field: 1 or -1}) .skip(n) .limit(n) .project(...) in any order, then .toArray()
    find(filter) {
      let sortBy = null, skipN = 0, limitN = 0;
      const cursor = {
        sort(spec) { sortBy = spec; return cursor; },
        skip(n) { skipN = n; return cursor; },
        limit(n) { limitN = n; return cursor; },
        project() { return cursor; },
        async toArray() {
          await null;
          let rows = col(name).filter((d) => matches(d, filter)).map(clone);
          if (sortBy) {
            const keys = Object.keys(sortBy);
            rows.sort((a, b) => {
              for (const k of keys) {
                const x = a[k], y = b[k];
                if (x === y) continue;
                if (x === undefined || x === null) return 1;
                if (y === undefined || y === null) return -1;
                return (x < y ? -1 : 1) * (sortBy[k] < 0 ? -1 : 1);
              }
              return 0;
            });
          }
          if (skipN) rows = rows.slice(skipN);
          if (limitN) rows = rows.slice(0, limitN);
          return rows;
        }
      };
      return cursor;
    }
  });

  const db = {
    ObjectId: OID,
    normalize: (d) => (Array.isArray(d) ? d.map((x) => Object.assign({}, x, { id: idOf(x) })) : (d ? Object.assign({}, d, { id: idOf(d) }) : d)),
    async getDB() { return { collection }; },
    async getAllSettings() { return Object.assign({}, data.__settings && data.__settings[0]); },
    async getSetting(k) { return (data.__settings && data.__settings[0] || {})[k]; },
    async setSetting(k, v) { (data.__settings || (data.__settings = [{}]))[0][k] = v; },
    async findOne(name, filter) { await null; return clone(col(name).find((d) => matches(d, filter)) || null); },
    async findById(name, id) {
      await null;
      const d = clone(col(name).find((x) => idOf(x) === String(id)) || null);
      if (hooks.afterFindById) hooks.afterFindById(name, id);
      return d;
    },
    async count(name, filter) { await null; return col(name).filter((d) => matches(d, filter)).length; },
    // like the real db.insertOne: stamps created_at and hands back the saved document with its id
    async insertOne(name, doc) { doc.created_at = new Date().toISOString(); const r = await collection(name).insertOne(doc); return Object.assign({}, doc, { _id: r.insertedId, id: String(r.insertedId) }); },
    async updateById(name, id, set) { const r = await collection(name).updateOne({ _id: id }, { $set: set }); return r; },
    // like the real db.find: when a sort such as { position: 1 } is given the rows come back in that order
    async find(name, filter, sort) {
      await null;
      const rows = col(name).filter((d) => matches(d, filter)).map(clone);
      if (!sort) return rows;
      const keys = Object.keys(sort);
      return rows.sort((a, b) => {
        for (const k of keys) {
          const x = a[k], y = b[k];
          if (x === y) continue;
          if (x === undefined || x === null) return 1;
          if (y === undefined || y === null) return -1;
          return (x < y ? -1 : 1) * (sort[k] < 0 ? -1 : 1);
        }
        return 0;
      });
    }
  };

  return {
    db,
    OID,
    hooks,
    calls,
    settings(obj) { data.__settings = [Object.assign({}, obj)]; },
    seed(name, docs) { data[name] = docs.map((d) => JSON.parse(JSON.stringify(d))); },
    all(name) { return col(name); },
    get(name, id) { return col(name).find((d) => idOf(d) === String(id)); },
    failNext(name, op, times = 1) { faults.push({ col: name, op, left: times }); },
    clearFaults() { faults.length = 0; },
    reset() { Object.keys(data).forEach((k) => { delete data[k]; }); calls.length = 0; faults.length = 0; hooks.afterFindById = null; }
  };
}

module.exports = { createFakeMongo, OID };
