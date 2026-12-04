// [P1] Audit log of admin actions: who did what, to which record, when, from where.
const db = require('../db');
async function log(req, action, entity, entityId, details) {
  try {
    const mdb = await db.getDB();
    await mdb.collection('audit_log').insertOne({
      at: new Date().toISOString(), actor: (req && req.session && req.session.adminUser) || 'admin',
      ip: (req && (req.ip || (req.connection && req.connection.remoteAddress))) || null,
      action, entity, entity_id: entityId ? String(entityId) : null, details: details || null
    });
  } catch (e) { console.error('[audit] failed:', e.message); } // auditing must never break the action itself
}
module.exports = { log };
