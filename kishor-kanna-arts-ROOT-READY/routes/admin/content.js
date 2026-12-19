// Admin: testimonials, about, galleries, blog, FAQs, homepage, site layout, messages, newsletter
const db = require('../../db');
const homeConfig = require('../../home-config');
const mailer = require('../../mailer');
const gifts = require('../../services/gifts');
const styleExtras = require('../../services/style-extras');
const siteLayout = require('../../layout-config');
const realNumbers = require('../../services/real-numbers');
const proofNumbers = require('../../services/proof-numbers');
const { ah, csrfCheck, getAllServices, memoryUpload, parseJsonField, requireAdmin, slugify, uploadImage, videoEmbedUrl, withGridPrices } = require('../../services/helpers');

module.exports = function registerAdminContentRoutes(app) {

  // What the website counted (customers from delivered orders, stars from approved reviews) and what visitors see, in plain sentences for the
  // two admin pages that edit these numbers. Counts again first, so the artist never sees a number that is a minute old.
  async function numbersStatus(settings) {
    realNumbers.invalidate();
    const real = await realNumbers.get();
    return proofNumbers.describe(settings, real, homeConfig.getProofNumbers(settings, real));
  }

  // ---- Testimonials ----
  app.get('/admin/testimonials', requireAdmin, ah(async (req, res) => {
    const testimonials = db.normalize(await db.find('testimonials', {}, { created_at: -1 }))
      .map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));
    const artworks = db.normalize(await db.find('artworks', {}, { created_at: -1 }));
    res.render('admin/testimonials', { testimonials, artworks });
  }));

  app.post('/admin/testimonials/add', requireAdmin, memoryUpload.single('photo'), csrfCheck, ah(async (req, res) => {
    const { name, message, rating, video_url, artwork_id } = req.body;
    const photoUrl = await uploadImage(req.file, 'reviews');
    const validVideoUrl = videoEmbedUrl(video_url) ? video_url.trim() : null;
    // Reviews the admin adds directly (e.g. copied from Google/WhatsApp) are
    // auto-verified — the admin is vouching for them personally.
    await db.insertOne('testimonials', {
      name, message, rating: parseInt(rating) || 5, approved: true,
      photo_url: photoUrl || null, video_url: validVideoUrl, verified: true,
      artwork_id: artwork_id || null
    });
    realNumbers.invalidate();   // the average rating changed
    res.redirect('/admin/testimonials');
  }));

  app.post('/admin/testimonials/:id/approve', requireAdmin, ah(async (req, res) => {
    await db.updateById('testimonials', req.params.id, { approved: true });
    realNumbers.invalidate();
    res.redirect('/admin/testimonials');
  }));

  app.post('/admin/testimonials/:id/unapprove', requireAdmin, ah(async (req, res) => {
    await db.updateById('testimonials', req.params.id, { approved: false });
    realNumbers.invalidate();
    res.redirect('/admin/testimonials');
  }));

  app.post('/admin/testimonials/:id/verify', requireAdmin, ah(async (req, res) => {
    const t = await db.findById('testimonials', req.params.id);
    await db.updateById('testimonials', req.params.id, { verified: !(t && t.verified) });
    res.redirect('/admin/testimonials');
  }));

  app.post('/admin/testimonials/:id/update', requireAdmin, ah(async (req, res) => {
    const { name, message, rating, artwork_id } = req.body;
    await db.updateById('testimonials', req.params.id, { name, message, rating: parseInt(rating) || 5, artwork_id: artwork_id || null });
    realNumbers.invalidate();
    res.redirect('/admin/testimonials');
  }));

  app.post('/admin/testimonials/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('testimonials', req.params.id);
    realNumbers.invalidate();
    res.redirect('/admin/testimonials');
  }));

  // ---- About Page Content: Studio Photos, Awards, Journey Timeline ----
  // These are deliberately empty until the admin adds real entries — we never
  // invent studio history, award names, or dates on the business's behalf.
  app.get('/admin/about-content', requireAdmin, ah(async (req, res) => {
    const studioPhotos = db.normalize(await db.find('studio_photos', {}, { created_at: 1 }));
    const awards = db.normalize(await db.find('awards', {}, { created_at: 1 }));
    const timeline = db.normalize(await db.find('timeline_milestones', {}, { created_at: 1 }));
    res.render('admin/about-content', { studioPhotos, awards, timeline });
  }));

  app.post('/admin/about-content/studio-photo/add', requireAdmin, memoryUpload.single('photo'), csrfCheck, ah(async (req, res) => {
    const url = await uploadImage(req.file, 'studio');
    if (url) await db.insertOne('studio_photos', { image_url: url, caption: req.body.caption || '' });
    res.redirect('/admin/about-content');
  }));
  app.post('/admin/about-content/studio-photo/:id/delete', requireAdmin, csrfCheck, ah(async (req, res) => {
    await db.deleteById('studio_photos', req.params.id);
    res.redirect('/admin/about-content');
  }));

  app.post('/admin/about-content/award/add', requireAdmin, csrfCheck, ah(async (req, res) => {
    const { title, year, issuer } = req.body;
    if (title) await db.insertOne('awards', { title, year: year || '', issuer: issuer || '' });
    res.redirect('/admin/about-content');
  }));
  app.post('/admin/about-content/award/:id/delete', requireAdmin, csrfCheck, ah(async (req, res) => {
    await db.deleteById('awards', req.params.id);
    res.redirect('/admin/about-content');
  }));

  app.post('/admin/about-content/timeline/add', requireAdmin, csrfCheck, ah(async (req, res) => {
    const { year_label, text } = req.body;
    if (text) await db.insertOne('timeline_milestones', { year_label: year_label || '', text });
    res.redirect('/admin/about-content');
  }));
  app.post('/admin/about-content/timeline/:id/delete', requireAdmin, csrfCheck, ah(async (req, res) => {
    await db.deleteById('timeline_milestones', req.params.id);
    res.redirect('/admin/about-content');
  }));

  // ---- Customer Gallery ----
  app.get('/admin/customer-gallery', requireAdmin, ah(async (req, res) => {
    const photos = db.normalize(await db.find('gallery_photos', {}, { created_at: -1 }));
    res.render('admin/gallery-admin', { photos });
  }));

  app.post('/admin/customer-gallery/:id/approve', requireAdmin, ah(async (req, res) => {
    await db.updateById('gallery_photos', req.params.id, { approved: true });
    res.redirect('/admin/customer-gallery');
  }));

  app.post('/admin/customer-gallery/:id/unapprove', requireAdmin, ah(async (req, res) => {
    await db.updateById('gallery_photos', req.params.id, { approved: false });
    res.redirect('/admin/customer-gallery');
  }));

  app.post('/admin/customer-gallery/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('gallery_photos', req.params.id);
    res.redirect('/admin/customer-gallery');
  }));

  // ---- Instagram Gallery (admin-managed — no Instagram API/login required) ----
  app.get('/admin/instagram-gallery', requireAdmin, ah(async (req, res) => {
    const photos = db.normalize(await db.find('instagram_gallery', {}, { created_at: -1 }));
    res.render('admin/instagram-gallery', { photos });
  }));

  app.post('/admin/instagram-gallery/save', requireAdmin, memoryUpload.single('image'), csrfCheck, ah(async (req, res) => {
    const uploadedUrl = await uploadImage(req.file, 'instagram-gallery');
    if (!uploadedUrl) return res.redirect('/admin/instagram-gallery');
    await db.insertOne('instagram_gallery', { image_url: uploadedUrl, caption: req.body.caption || '', link_url: req.body.link_url || '' });
    res.redirect('/admin/instagram-gallery');
  }));

  app.post('/admin/instagram-gallery/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('instagram_gallery', req.params.id);
    res.redirect('/admin/instagram-gallery');
  }));

  // ---- Portfolio photos ----
  // The photos on the public Portfolio page (/our-portfolio) and in the scrolling strip on the homepage. They are
  // kept apart from the Shop photos (artworks / art categories): only the art type and size are shared, and the
  // price is never typed here - it is looked up in the Pricing grid so it always matches the Shop.
  const matchOf = (list, v) => {
    const k = String(v || '').trim().toLowerCase();
    return (list || []).find(x => String(x).trim().toLowerCase() === k) || '';
  };
  const back = (kind, text) => '/admin/portfolio-photos?' + kind + '=' + encodeURIComponent(text);

  app.get('/admin/portfolio-photos', requireAdmin, ah(async (req, res) => {
    const services = await getAllServices();
    const items = withGridPrices(db.normalize(await db.find('portfolio_items', {}, { created_at: -1 })), services);
    const occasions = (await db.getOccasions()).map(o => ({ name: o.name, emoji: o.emoji }));
    res.render('admin/portfolio-photos', { items, occasions, msg: String(req.query.msg || '').slice(0, 200), err: String(req.query.err || '').slice(0, 200) });
  }));

  app.post('/admin/portfolio-photos/add', requireAdmin, memoryUpload.array('images', 20), csrfCheck, ah(async (req, res) => {
    const category = matchOf(res.locals.artTypes, req.body.category);
    const size = matchOf(res.locals.sizes, req.body.size);
    const title = String(req.body.title || '').trim().slice(0, 80);
    const files = req.files || [];
    const tags = gifts.cleanTags(req.body.occasion_tags, await db.getOccasions());
    if (!category) return res.redirect(back('err', 'Choose an art type.'));
    if (!size) return res.redirect(back('err', 'Choose a size.'));
    if (!files.length) return res.redirect(back('err', 'Choose at least one photo.'));
    let added = 0, skipped = 0;
    for (const f of files) {
      let url = null;
      try { url = await uploadImage(f, 'portfolio'); } catch (e) { url = null; }
      if (!url) { skipped++; continue; }
      await db.insertOne('portfolio_items', { image_url: url, title, category, size, occasion_tags: tags });
      added++;
    }
    if (!added) return res.redirect(back('err', 'The photos could not be saved. Use JPG, PNG or WebP photos, and check that photo storage (Cloudinary) is set up.'));
    res.redirect(back('msg', added + (added === 1 ? ' photo' : ' photos') + ' added to the Portfolio.' + (skipped ? ' ' + skipped + ' could not be saved.' : '')));
  }));

  app.post('/admin/portfolio-photos/:id/update', requireAdmin, ah(async (req, res) => {
    const category = matchOf(res.locals.artTypes, req.body.category);
    const size = matchOf(res.locals.sizes, req.body.size);
    if (!category || !size) return res.redirect(back('err', 'Choose an art type and a size.'));
    const change = { title: String(req.body.title || '').trim().slice(0, 80), category, size };
    // Only change the ticked occasions when the form really had the tick boxes (an old page left open must not clear them).
    if (req.body.occasion_form === '1') change.occasion_tags = gifts.cleanTags(req.body.occasion_tags, await db.getOccasions());
    await db.updateById('portfolio_items', req.params.id, change);
    res.redirect(back('msg', 'Saved.'));
  }));

  app.post('/admin/portfolio-photos/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('portfolio_items', req.params.id);
    res.redirect(back('msg', 'Photo removed from the Portfolio.'));
  }));

  // ---- Messages ----
  app.get('/admin/messages', requireAdmin, ah(async (req, res) => {
    const mdb = await db.getDB();
    const messages = db.normalize(await db.find('messages', {}, { created_at: -1 }));
    await mdb.collection('messages').updateMany({ read: false }, { $set: { read: true } });
    res.render('admin/messages', { messages });
  }));

  app.post('/admin/messages/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('messages', req.params.id);
    res.redirect('/admin/messages');
  }));

  // ---- Newsletter ----
  app.get('/admin/newsletter', requireAdmin, ah(async (req, res) => {
    res.render('admin/newsletter', { subscribers: db.normalize(await db.find('newsletter', {}, { created_at: -1 })), notice: null });
  }));

  app.get('/admin/newsletter/export', requireAdmin, ah(async (req, res) => {
    const subscribers = await db.find('newsletter', {}, { created_at: -1 });
    const csv = 'email,subscribed_at\n' + subscribers.map(s => `${s.email},${s.created_at}`).join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename=subscribers.csv');
    res.send(csv);
  }));

  app.post('/admin/newsletter/send', requireAdmin, ah(async (req, res) => {
    const { subject, message } = req.body;
    const subscribers = await db.find('newsletter', {}, { created_at: -1 });
    const siteName = res.locals.settings.site_name;
    let sentCount = 0;
    for (const s of subscribers) {
      const result = await mailer.sendMail({ to: s.email, subject, html: `<div>${message.replace(/\n/g, '<br>')}</div><p style="margin-top:20px;color:#888;font-size:12px;">— ${siteName}</p>` });
      if (result && result.sent) sentCount++;
    }
    res.render('admin/newsletter', {
      subscribers: db.normalize(await db.find('newsletter', {}, { created_at: -1 })),
      notice: mailer.isConfigured() ? `Sent to ${sentCount} of ${subscribers.length} subscribers.` : 'Email not configured yet — nothing was sent.'
    });
  }));

  // ---- Homepage Content ----
  app.get('/admin/homepage-content', requireAdmin, ah(async (req, res) => {
    res.render('admin/homepage-content', { numbers: await numbersStatus(res.locals.settings) });
  }));

  // ---- Meet the Artist: photo, name/title, bio (Home + About pages) ----
  app.get('/admin/meet-artist', requireAdmin, (req, res) => {
    res.render('admin/meet-artist', {
      saved: req.query.saved === '1',
      uploadFailed: req.query.upload === 'failed',
      cloudinaryReady: !!process.env.CLOUDINARY_CLOUD_NAME
    });
  });

  app.post('/admin/meet-artist/save', requireAdmin, memoryUpload.single('about_image'), csrfCheck, ah(async (req, res) => {
    const b = req.body || {};
    const longText = (v, max) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max);
    await db.setSetting('artist_name', siteLayout.cleanText(b.artist_name, 60));
    await db.setSetting('artist_role', siteLayout.cleanText(b.artist_role, 80));
    await db.setSetting('artist_heading', siteLayout.cleanText(b.artist_heading, 60));
    await db.setSetting('artist_bio_home', longText(b.artist_bio_home, 400));
    await db.setSetting('about_text', longText(b.about_text, 3000));
    await db.setSetting('about_years_experience', siteLayout.cleanText(b.about_years_experience, 4).replace(/[^0-9]/g, ''));
    await db.setSetting('artist_photo_shape', ['portrait', 'square', 'landscape'].includes(b.artist_photo_shape) ? b.artist_photo_shape : 'portrait');
    await db.setSetting('artist_photo_focus', ['top', 'center', 'bottom'].includes(b.artist_photo_focus) ? b.artist_photo_focus : 'top');
    await db.setSetting('artist_show_home', b.artist_show_home === 'on' ? 'on' : 'off');

    let uploadFailed = false;
    if (b.remove_photo === 'on') {
      await db.setSetting('about_image_url', '');
    } else if (req.file) {
      const url = await uploadImage(req.file, 'about');
      if (url) await db.setSetting('about_image_url', url); else uploadFailed = true;
    }
    res.redirect('/admin/meet-artist?saved=1' + (uploadFailed ? '&upload=failed' : ''));
  }));

  app.get('/admin/site-layout', requireAdmin, ah(async (req, res) => {
    res.render('admin/site-layout', {
      saved: req.query.saved === '1',
      reset: req.query.reset === '1',
      cfg: {
        numbers: await numbersStatus(res.locals.settings),   // what the two counted boxes would show right now
        nav: res.locals.navItems,
        recommendedNav: siteLayout.recommendedNav(),
        stats: siteLayout.getStats(res.locals.settings),
        promises: siteLayout.getPromises(res.locals.settings),
        footer: homeConfig.getFooter(res.locals.settings),
        icons: siteLayout.ICONS,
        displayFonts: Object.keys(siteLayout.DISPLAY_FONTS),
        bodyFonts: Object.keys(siteLayout.BODY_FONTS)
      }
    });
  }));

  app.post('/admin/site-layout/save', requireAdmin, ah(async (req, res) => {
    const b = req.body || {};
    await db.setSetting('nav_items_json', JSON.stringify(siteLayout.sanitizeNav(parseJsonField(b.nav_json))));
    await db.setSetting('nav_portfolio_decided', '1'); // from now on the saved menu is used as-is (no automatic Portfolio link)
    await db.setSetting('nav_how_decided', '1');       // ... and no automatic How It Works link in "More" either
    await db.setSetting('nav_prices_decided', '1');    // ... nor an automatic Prices link
    await db.setSetting('trust_stats_json', JSON.stringify(siteLayout.sanitizeStats(parseJsonField(b.stats_json))));
    await db.setSetting('stats_orders_decided', '1');  // ... and no automatic "Orders Received" box in the numbers bar
    await db.setSetting('promise_items_json', JSON.stringify(siteLayout.sanitizePromises(parseJsonField(b.promises_json))));
    await db.setSetting('footer_json', JSON.stringify(homeConfig.sanitizeFooter(parseJsonField(b.footer_json))));
    await db.setSetting('nav_cta_label', siteLayout.cleanText(b.nav_cta_label, 24));
    await db.setSetting('nav_cta_url', siteLayout.cleanUrl(b.nav_cta_url));
    await db.setSetting('font_display', siteLayout.DISPLAY_FONTS[b.font_display] ? b.font_display : 'Fraunces');
    await db.setSetting('font_body', siteLayout.BODY_FONTS[b.font_body] ? b.font_body : 'Inter');
    await db.setSetting('font_scale', siteLayout.FONT_SCALES[b.font_scale] ? b.font_scale : 'normal');
    res.redirect('/admin/site-layout?saved=1');
  }));

  // Puts everything back to the original design.
  app.post('/admin/site-layout/reset', requireAdmin, ah(async (req, res) => {
    for (const k of ['nav_items_json', 'nav_portfolio_decided', 'nav_how_decided', 'nav_prices_decided', 'trust_stats_json', 'stats_orders_decided', 'promise_items_json', 'footer_json', 'nav_cta_label', 'nav_cta_url', 'font_display', 'font_body', 'font_scale']) {
      await db.setSetting(k, '');
    }
    res.redirect('/admin/site-layout?reset=1');
  }));

  // ---- Homepage Builder: section order / show-hide / wording, hero, why-cards ----
  app.get('/admin/homepage-builder', requireAdmin, (req, res) => {
    const st = res.locals.settings;
    res.render('admin/homepage-builder', {
      saved: req.query.saved === '1',
      reset: req.query.reset === '1',
      cfg: {
        sections: homeConfig.getSections(st),
        defs: homeConfig.SECTION_DEFS.reduce((o, d) => { o[d.key] = { label: d.label, info: d.info, hasHead: !!d.hasHead, hasSub: !!d.hasSub, hasBtn: !!d.hasBtn }; return o; }, {}),
        hero: homeConfig.getHero(st),
        heroMax: homeConfig.HERO_MAX_CHECKS,
        why: homeConfig.getWhy(st),
        icons: siteLayout.ICONS,
        cloudinaryReady: !!process.env.CLOUDINARY_CLOUD_NAME
      }
    });
  });

  app.post('/admin/homepage-builder/save', requireAdmin, ah(async (req, res) => {
    const b = req.body || {};
    const st = res.locals.settings;
    await db.setSetting('home_sections_json', JSON.stringify(homeConfig.sanitizeSections(parseJsonField(b.sections_json), st)));
    await db.setSetting(homeConfig.HERO_KEY, JSON.stringify(homeConfig.sanitizeHero(parseJsonField(b.hero_json))));
    await db.setSetting('why_items_json', JSON.stringify(homeConfig.sanitizeWhy(parseJsonField(b.why_json))));
    res.redirect('/admin/homepage-builder?saved=1');
  }));

  app.post('/admin/homepage-builder/reset', requireAdmin, ah(async (req, res) => {
    for (const k of ['home_sections_json', homeConfig.HERO_KEY, 'home_hero_json', 'why_items_json']) await db.setSetting(k, '');   // 'home_hero_json' is the old, unused name
    res.redirect('/admin/homepage-builder?reset=1');
  }));

  // ---- Blog ----
  app.get('/admin/blog', requireAdmin, ah(async (req, res) => {
    res.render('admin/blog', { posts: db.normalize(await db.find('posts', {}, { created_at: -1 })) });
  }));

  app.get('/admin/blog/new', requireAdmin, (req, res) => res.render('admin/blog-form', { post: null }));

  app.get('/admin/blog/:id/edit', requireAdmin, ah(async (req, res) => {
    const post = db.normalize(await db.findById('posts', req.params.id));
    if (!post) return res.redirect('/admin/blog');
    res.render('admin/blog-form', { post });
  }));

  app.post('/admin/blog/save', requireAdmin, memoryUpload.single('cover_image'), csrfCheck, ah(async (req, res) => {
    const { id, title, excerpt, content, published, category } = req.body;
    const uploadedUrl = await uploadImage(req.file, 'blog');
    if (id) {
      const existing = await db.findById('posts', id);
      const cover_image = uploadedUrl || (existing ? existing.cover_image : null);
      await db.updateById('posts', id, { title, excerpt, content, cover_image, category, published: !!published });
    } else {
      let slug = slugify(title);
      const clash = await db.findOne('posts', { slug });
      if (clash) slug = slug + '-' + Date.now().toString().slice(-5);
      await db.insertOne('posts', { title, slug, excerpt, content, cover_image: uploadedUrl, category, published: !!published });
    }
    res.redirect('/admin/blog');
  }));

  app.post('/admin/blog/:id/publish-toggle', requireAdmin, ah(async (req, res) => {
    const post = await db.findById('posts', req.params.id);
    if (post) await db.updateById('posts', req.params.id, { published: !post.published });
    res.redirect('/admin/blog');
  }));

  app.post('/admin/blog/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('posts', req.params.id);
    res.redirect('/admin/blog');
  }));

  // ---- Custom Content Blocks (free-form fields, no code needed) ----
  app.get('/admin/blocks', requireAdmin, ah(async (req, res) => {
    res.render('admin/blocks', { blocks: db.normalize(await db.find('blocks', {}, { created_at: 1 })) });
  }));

  app.post('/admin/blocks/save', requireAdmin, ah(async (req, res) => {
    await db.insertOne('blocks', { title: req.body.title, text: req.body.text });
    res.redirect('/admin/blocks');
  }));

  app.post('/admin/blocks/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('blocks', req.params.id);
    res.redirect('/admin/blocks');
  }));

  // ---- FAQs (About page, Home page, and the page of each art style) ----
  // A question can be limited to one art style: it then shows on that style's page only. "Everywhere" (nothing chosen) keeps the old behaviour.
  const faqArtTypes = async () => { try { return await db.getArtTypes(); } catch (e) { return []; } };
  app.get('/admin/faqs', requireAdmin, ah(async (req, res) => {
    res.render('admin/faqs', { faqs: db.normalize(await db.find('faqs', {}, { created_at: 1 })), artTypes: await faqArtTypes() });
  }));

  app.post('/admin/faqs/add', requireAdmin, ah(async (req, res) => {
    const art_type = styleExtras.cleanFaqStyle(req.body.art_type, await faqArtTypes());
    await db.insertOne('faqs', { question: req.body.question, answer: req.body.answer, art_type });
    res.redirect('/admin/faqs');
  }));

  app.post('/admin/faqs/:id/update', requireAdmin, ah(async (req, res) => {
    const change = { question: req.body.question, answer: req.body.answer };
    // Only change the style when this form had the style box (an old page left open in a tab must not clear it).
    if (req.body.faq_form === '1') change.art_type = styleExtras.cleanFaqStyle(req.body.art_type, await faqArtTypes());
    await db.updateById('faqs', req.params.id, change);
    res.redirect('/admin/faqs');
  }));

  app.post('/admin/faqs/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('faqs', req.params.id);
    res.redirect('/admin/faqs');
  }));};
