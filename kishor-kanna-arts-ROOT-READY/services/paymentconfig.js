// Stores the manual-UPI payment configuration. Kept in its OWN collection (not the general `settings`
// collection) because every page render receives all general settings in res.locals; keeping UPI
// config separate means a public template can never print it by accident.
const db = require('../db');
const upi = require('./upi');

const DOC_ID = 'upi';

async function getConfig() {
  const mdb = await db.getDB();
  const row = await mdb.collection('payment_config').findOne({ _id: DOC_ID });
  return Object.assign({}, upi.DEFAULTS, row ? row.value : {});
}

async function saveConfig(value, by) {
  const mdb = await db.getDB();
  await mdb.collection('payment_config').updateOne({ _id: DOC_ID },
    { $set: { value, updated_at: new Date().toISOString(), updated_by: by || 'admin' } }, { upsert: true });
}

module.exports = { getConfig, saveConfig };
