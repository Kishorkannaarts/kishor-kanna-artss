// [P2] Lead CRM: every enquiry has a status, source, follow-up date and an audit trail.
const db = require('../../db');
const audit = require('../../services/audit');
const { ah, csrfCheck, escapeHtml, requireAdmin } = require('../../services/helpers');
const STATUSES = ['new', 'contacted', 'interested', 'quote_sent', 'follow_up_due', 'converted', 'lost'];
const when = (i) => i ? new Date(i).toLocaleDateString('en-IN') : '';

module.exports = function registerLeadRoutes(app) {
  app.get('/admin/leads', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const filter = STATUSES.includes(req.query.status) ? { status: req.query.status } : {};
    const leads = await mdb.collection('leads').find(filter).sort({ follow_up_date: 1, created_at: -1 }).limit(200).toArray();
    const today = new Date().toISOString().slice(0, 10);
    res.render('admin/ops-log', {
      active: 'leads', title: 'Leads', flash: '',
      intro: 'Enquiries from the contact form. Follow-ups never contact the person automatically; opted-out or converted leads are left alone.',
      formHtml: `<p>Filter: <a href="/admin/leads">all</a> ${STATUSES.map(s => `<a href="/admin/leads?status=${s}">${s}</a>`).join(' · ')}</p>`,
      cols: ['Received', 'Name', 'Contact', 'Source', 'Message', 'Update'],
      rows: leads.map(l => [when(l.created_at), l.name || '', [l.email, l.phone].filter(Boolean).join(' / '), l.source || '', (l.message || '').slice(0, 120),
        { html: `<form method="POST" action="/admin/leads/${l._id}" style="display:flex;gap:4px;flex-wrap:wrap;">
          <select name="status">${STATUSES.map(s => `<option ${l.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
          <input type="date" name="follow_up_date" value="${escapeHtml(l.follow_up_date || '')}" ${l.follow_up_date && l.follow_up_date <= today && !['converted','lost'].includes(l.status) ? 'style="border-color:var(--danger)"' : ''}>
          <input name="note" placeholder="Note" maxlength="200">
          <button class="btn btn-primary btn-sm">Save</button></form>` }])
    });
  }));

  app.post('/admin/leads/:id', requireAdmin, csrfCheck, ah(async (req, res) => {
    const status = STATUSES.includes(req.body.status) ? req.body.status : 'new';
    const follow = /^\d{4}-\d{2}-\d{2}$/.test(req.body.follow_up_date || '') ? req.body.follow_up_date : '';
    const mdb = await db.getDB();
    const set = { status, follow_up_date: follow, last_contact_at: new Date().toISOString() };
    const update = { $set: set };
    if (req.body.note) update.$push = { notes: { at: new Date().toISOString(), text: String(req.body.note).slice(0, 200) } };
    await mdb.collection('leads').updateOne({ _id: new db.ObjectId(req.params.id) }, update);
    audit.log(req, 'lead.update', 'lead', req.params.id, { status, follow_up_date: follow });
    res.redirect('/admin/leads');
  }));
};
