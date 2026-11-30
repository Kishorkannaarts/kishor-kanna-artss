// Studio Academy: public Courses pages, waitlist, and admin course/lesson manager
const db = require('../db');
const mailer = require('../mailer');
const { COURSE_TRACKS, ah, csrfCheck, escapeHtml, isSpamBot, memoryUpload, requireAdmin, slugify, uploadImage } = require('../services/helpers');

// Turns a pasted video link into a safe embed URL (YouTube, Vimeo, Google Drive).
// Returns null for anything else, so only supported links are ever saved.
function lessonEmbedUrl(url) {
  url = String(url || '').trim();
  if (!url) return null;
  let m = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/) || url.match(/[?&]v=([A-Za-z0-9_-]{6,})/) ||
          url.match(/youtube\.com\/(?:shorts|embed)\/([A-Za-z0-9_-]{6,})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}?rel=0`;
  m = url.match(/drive\.google\.com\/file\/d\/([A-Za-z0-9_-]+)/);
  if (m) return `https://drive.google.com/file/d/${m[1]}/preview`;
  m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return `https://player.vimeo.com/video/${m[1]}`;
  return null;
}

async function uniqueSlug(title, ignoreId) {
  const base = slugify(title);
  let slug = base, n = 2;
  for (;;) {
    const hit = await db.findOne('courses', { slug });
    if (!hit || String(hit._id) === String(ignoreId)) return slug;
    slug = `${base}-${n++}`;
  }
}

module.exports = function registerAcademyRoutes(app) {

  app.locals.COURSE_TRACKS = COURSE_TRACKS;

  // ---------------- Public ----------------
  app.get('/courses', ah(async (req, res) => {
    const courses = db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 }));
    res.render('courses', { submitted: false, error: null, courses });
  }));

  app.get('/courses/:slug', ah(async (req, res, next) => {
    const course = db.normalize(await db.findOne('courses', { slug: req.params.slug, status: 'published' }));
    if (!course) return next();
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 }))
      // Locked lessons never get their video link sent to the browser.
      .map(l => ({ id: l.id, title: l.title, description: l.description, is_free: !!l.is_free, embed: l.is_free ? l.embed_url : null }));
    res.render('course-detail', { course, lessons });
  }));

  app.post('/courses/waitlist', ah(async (req, res) => {
    const courses = db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 }));
    if (isSpamBot(req)) return res.render('courses', { submitted: true, error: null, courses }); // silently drop, no tell for bots
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').toLowerCase().trim();
    const whatsapp = String(req.body.whatsapp || '').replace(/[^\d+]/g, '').slice(0, 16);
    const track = COURSE_TRACKS.includes(req.body.track) ? req.body.track : COURSE_TRACKS[0];
    if (!name || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).render('courses', { submitted: false, error: 'Please enter your name and a valid email.', courses });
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
    res.render('courses', { submitted: true, error: null, courses });
  }));

  // ---------------- Admin: waitlist ----------------
  app.get('/admin/course-waitlist', requireAdmin, ah(async (req, res) => {
    res.render('admin/course-waitlist', { signups: db.normalize(await db.find('course_waitlist', {}, { created_at: -1 })) });
  }));

  // ---------------- Admin: courses ----------------
  app.get('/admin/courses', requireAdmin, ah(async (req, res) => {
    const courses = db.normalize(await db.find('courses', {}, { created_at: -1 }));
    const counts = {};
    for (const c of courses) counts[c.id] = await db.count('course_lessons', { course_id: c.id });
    res.render('admin/courses', { courses, counts });
  }));

  app.post('/admin/courses/add', requireAdmin, memoryUpload.single('thumbnail'), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect('/admin/courses');
    const thumb = await uploadImage(req.file, 'courses');
    const r = await db.insertOne('courses', {
      title, slug: await uniqueSlug(title),
      summary: String(req.body.summary || '').trim().slice(0, 300),
      description: String(req.body.description || '').trim().slice(0, 5000),
      price: String(req.body.price || '').trim().slice(0, 40),
      track: COURSE_TRACKS.includes(req.body.track) ? req.body.track : '',
      thumbnail_url: thumb || null,
      status: 'draft'   // always starts hidden; publish when lessons are ready
    });
    const id = r && (r.insertedId || r.id || r._id);
    res.redirect(id ? `/admin/courses/${id}` : '/admin/courses');
  }));

  app.get('/admin/courses/:id', requireAdmin, ah(async (req, res, next) => {
    const course = db.normalize(await db.findById('courses', req.params.id));
    if (!course) return next();
    const lessons = db.normalize(await db.find('course_lessons', { course_id: course.id }, { position: 1, created_at: 1 }));
    res.render('admin/course-edit', { course, lessons, error: req.query.error || null });
  }));

  app.post('/admin/courses/:id/update', requireAdmin, memoryUpload.single('thumbnail'), csrfCheck, ah(async (req, res) => {
    const title = String(req.body.title || '').trim().slice(0, 120);
    if (!title) return res.redirect(`/admin/courses/${req.params.id}`);
    const set = {
      title, slug: await uniqueSlug(title, req.params.id),
      summary: String(req.body.summary || '').trim().slice(0, 300),
      description: String(req.body.description || '').trim().slice(0, 5000),
      price: String(req.body.price || '').trim().slice(0, 40),
      track: COURSE_TRACKS.includes(req.body.track) ? req.body.track : '',
      status: req.body.status === 'published' ? 'published' : 'draft'
    };
    const thumb = await uploadImage(req.file, 'courses');
    if (thumb) set.thumbnail_url = thumb;
    await db.updateById('courses', req.params.id, set);
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/delete', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    await mdb.collection('course_lessons').deleteMany({ course_id: req.params.id });
    await db.deleteById('courses', req.params.id);
    res.redirect('/admin/courses');
  }));

  // ---------------- Admin: lessons ----------------
  app.post('/admin/courses/:id/lessons/add', requireAdmin, ah(async (req, res) => {
    const embed = lessonEmbedUrl(req.body.video_url);
    if (!embed) return res.redirect(`/admin/courses/${req.params.id}?error=` + encodeURIComponent('Use a YouTube, Vimeo or Google Drive video link.'));
    const existing = await db.count('course_lessons', { course_id: req.params.id });
    await db.insertOne('course_lessons', {
      course_id: req.params.id,
      title: String(req.body.title || '').trim().slice(0, 120) || 'Untitled lesson',
      description: String(req.body.description || '').trim().slice(0, 2000),
      video_url: String(req.body.video_url).trim(), embed_url: embed,
      position: parseInt(req.body.position) || existing + 1,
      is_free: req.body.is_free === 'on'
    });
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/update', requireAdmin, ah(async (req, res) => {
    const embed = lessonEmbedUrl(req.body.video_url);
    if (!embed) return res.redirect(`/admin/courses/${req.params.id}?error=` + encodeURIComponent('Use a YouTube, Vimeo or Google Drive video link.'));
    await db.updateById('course_lessons', req.params.lid, {
      title: String(req.body.title || '').trim().slice(0, 120) || 'Untitled lesson',
      description: String(req.body.description || '').trim().slice(0, 2000),
      video_url: String(req.body.video_url).trim(), embed_url: embed,
      position: parseInt(req.body.position) || 1,
      is_free: req.body.is_free === 'on'
    });
    res.redirect(`/admin/courses/${req.params.id}`);
  }));

  app.post('/admin/courses/:id/lessons/:lid/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('course_lessons', req.params.lid);
    res.redirect(`/admin/courses/${req.params.id}`);
  }));
};
