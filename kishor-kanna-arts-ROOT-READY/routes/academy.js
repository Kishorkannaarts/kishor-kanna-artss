// Studio Academy waitlist
const db = require('../db');
const mailer = require('../mailer');
const { COURSE_TRACKS, ah, escapeHtml, isSpamBot, requireAdmin } = require('../services/helpers');

module.exports = function registerAcademyRoutes(app) {

  app.locals.COURSE_TRACKS = COURSE_TRACKS;

  // Reserved for the future course platform (live classes, recorded courses,
  // student dashboard). For now it's a waitlist page — this keeps the URL and
  // nav slot stable so the real platform can slot in later without a redesign.
  app.get('/courses', (req, res) => res.render('courses', { submitted: false, error: null }));

  app.post('/courses/waitlist', ah(async (req, res) => {
    if (isSpamBot(req)) return res.render('courses', { submitted: true }); // silently drop, no tell for bots
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').toLowerCase().trim();
    const whatsapp = String(req.body.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 16);
    const track = COURSE_TRACKS.includes(req.body.track) ? req.body.track : COURSE_TRACKS[0];
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).render('courses', { submitted: false, error: 'Please enter your name and a valid email.' });
    }
    const mdb = await db.getDB();
    const existing = await mdb.collection('course_waitlist').findOne({ email });
    await mdb.collection('course_waitlist').updateOne(
      { email },
      { $set: { name, email, whatsapp, track, whatsapp_optin: !!whatsapp }, $setOnInsert: { created_at: new Date().toISOString() } },
      { upsert: true }
    );
    // Welcome email only on first signup, so re-submitting never spams.
    if (!existing) {
      const s = res.locals.settings;
      mailer.sendMail({ to: email, subject: `You're on the ${s.site_name} Academy waitlist`,
        html: `<p>Hi ${escapeHtml(name)},</p><p>Thank you for joining the priority waitlist for the <b>${escapeHtml(s.site_name)} Studio Academy</b>. You asked about: <b>${escapeHtml(track)}</b>.</p><p>We'll email you first when enrolment opens${whatsapp ? ' and message you on WhatsApp' : ''}.</p><p>— ${escapeHtml(s.site_name)}</p>` });
      if (process.env.NOTIFY_EMAIL) {
        mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New Academy waitlist signup',
          html: `<p><b>${escapeHtml(name)}</b> (${escapeHtml(email)}${whatsapp ? ', ' + escapeHtml(whatsapp) : ''}) — ${escapeHtml(track)}</p>` });
      }
    }
    res.render('courses', { submitted: true });
  }));

  // ---- Course Waitlist (reserved for the future course platform) ----
  app.get('/admin/course-waitlist', requireAdmin, ah(async (req, res) => {
    res.render('admin/course-waitlist', { signups: db.normalize(await db.find('course_waitlist', {}, { created_at: -1 })) });
  }));};
