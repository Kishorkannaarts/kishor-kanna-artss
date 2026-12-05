// Public pages: home, portfolio, about, contact, chat, newsletter, reviews, gallery, blog, policies
const chatbot = require('../chatbot');
const db = require('../db');
const pricing = require('../services/pricing');
const mailer = require('../mailer');
const { GALLERY_PAGE_SIZE, ah, csrfCheck, getAllServices, withGridPrices, isSpamBot, memoryUpload, renderTemplate, uploadImage, videoEmbedUrl } = require('../services/helpers');
const { chatLimiter, contactLimiter } = require('../services/limiters');

module.exports = function registerPublicRoutes(app) {

  // Clicking a Portfolio photo opens the order form already set to that photo's art type and size
  // (the same link the Shop's "Order Now" button uses; the price is then worked out from the Pricing grid).
  const portfolioOrderHref = function (category, size) {
    return '/order?art_type=' + encodeURIComponent(category || '') + (size ? '&size=' + encodeURIComponent(size) : '');
  };

  // Link for an art-type card on the homepage: the Portfolio page for that art type, unless the admin typed some other link.
  // An empty link, or the old Shop default (/portfolio?category=...) that the admin form used to save, counts as "not typed".
  const portfolioCardLink = function (saved, category) {
    const link = String(saved || '').trim();
    if (link && !/^\/portfolio\?category=/i.test(link)) return link;
    return '/our-portfolio?type=' + encodeURIComponent(category || '');
  };

  // Until the first Portfolio photo is added (Admin > Portfolio Photos), the Portfolio shows the Shop artworks so it is never empty.
  // A tap opens the order form for the art type + size; a one-off original opens its own page (it cannot be re-ordered).
  const artworkAsPortfolioItem = function (a) {
    return {
      id: a.id, title: a.title, category: a.category, size: a.size, price: a.price, image: a.image, image_url: a.image,
      artwork_mode: a.artwork_mode, sold: !!a.sold,
      href: a.artwork_mode === 'original' ? '/portfolio/' + a.id : portfolioOrderHref(a.category, a.size)
    };
  };


  // =========================================================
  // PUBLIC ROUTES
  // =========================================================

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
      `User-agent: *\n` +
      `Disallow: /admin\n` +
      `Disallow: /track-order\n` +
      `Allow: /\n\n` +
      `Sitemap: ${res.locals.siteUrl}/sitemap.xml\n`
    );
  });

  app.get('/sitemap.xml', ah(async (req, res) => {
    const base = res.locals.siteUrl;
    const today = new Date().toISOString().split('T')[0];
    const staticUrls = [
      { loc: '/', priority: '1.0', changefreq: 'daily' },
      { loc: '/portfolio', priority: '0.9', changefreq: 'daily' },
      { loc: '/our-portfolio', priority: '0.8', changefreq: 'weekly' },
      { loc: '/order', priority: '0.8', changefreq: 'monthly' },
      { loc: '/about', priority: '0.7', changefreq: 'monthly' },
      { loc: '/blog', priority: '0.7', changefreq: 'weekly' },
      { loc: '/contact', priority: '0.6', changefreq: 'monthly' },
      { loc: '/privacy-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/shipping-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/refund-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/cancellation-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/terms', priority: '0.3', changefreq: 'yearly' }
    ];
    if (res.locals.settings.courses_enabled) staticUrls.push({ loc: '/courses', priority: '0.6', changefreq: 'weekly' });

    const artworks = db.normalize(await db.find('artworks', {}, { created_at: -1 }));
    const posts = db.normalize(await db.find('posts', { published: true }, { created_at: -1 }));
    const sitemapCourses = res.locals.settings.courses_enabled ? db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 })) : [];

    const urlEntries = [
      ...staticUrls.map(u => ({ loc: base + u.loc, priority: u.priority, changefreq: u.changefreq, lastmod: today })),
      ...artworks.map(a => ({ loc: `${base}/portfolio/${a.id}`, priority: '0.6', changefreq: 'monthly', lastmod: (a.created_at ? new Date(a.created_at).toISOString().split('T')[0] : today) })),
      ...sitemapCourses.map(c => ({ loc: `${base}/courses/${c.slug}`, priority: '0.6', changefreq: 'monthly', lastmod: (c.created_at ? new Date(c.created_at).toISOString().split('T')[0] : today) })),
      ...posts.map(p => ({ loc: `${base}/blog/${p.slug}`, priority: '0.5', changefreq: 'monthly', lastmod: (p.created_at ? new Date(p.created_at).toISOString().split('T')[0] : today) }))
    ];

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urlEntries.map(u =>
        `  <url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`
      ).join('\n') +
      `\n</urlset>`;

    res.type('application/xml').send(xml);
  }));

  app.get('/', ah(async (req, res) => {
    // All of these reads are independent of each other, so running them in
    // parallel with Promise.all cuts total DB wait time on this (highest
    // traffic) page down to roughly the slowest single query instead of the
    // sum of ~14 sequential round-trips.
    const [
      featuredRaw, testimonialsRaw, videosRaw, services, offers, blocks,
      recentPosts, beforeAfterRaw, galleryPhotosRaw, instagramPhotosRaw,
      artTypes, categoryCardsRaw, faqsRaw, occasions, howItWorks, stripRaw, artworkTotal, portfolioRaw, portfolioCount
    ] = await Promise.all([
      db.find('artworks', { featured: true }, { created_at: -1 }, 8),
      db.find('testimonials', { approved: true }, { created_at: -1 }, 6),
      db.find('videos', {}, { created_at: -1 }, 12),
      getAllServices(),
      db.find('offers', { active: true }, { created_at: -1 }),
      db.find('blocks', {}, { created_at: 1 }),
      db.find('posts', { published: true }, { created_at: -1 }, 3),
      db.find('artworks', { before_image: { $exists: true, $ne: null } }, { created_at: -1 }, 6),
      db.find('gallery_photos', { approved: true }, { created_at: -1 }, 8),
      db.find('instagram_gallery', {}, { created_at: -1 }, 8),
      db.getArtTypes(),
      db.find('category_cards', {}),
      db.find('faqs', {}, { created_at: 1 }, 6),
      db.getOccasions(),
      db.getHowItWorks(),
      db.find('artworks', {}, { created_at: -1 }, 30),
      db.count('artworks'),
      db.find('portfolio_items', {}, { created_at: -1 }, 30),
      db.count('portfolio_items')
    ]);

    const featured = withGridPrices(db.normalize(featuredRaw), services);

    // Auto-scrolling portfolio strip. Normally it shows the Portfolio photos (Admin > Portfolio Photos), newest first;
    // a tap opens the order form for that photo's art type + size. Until the first Portfolio photo is added it shows
    // the newest Shop artworks (Featured first) exactly as before, so the homepage is never empty. Either way the
    // price is the Pricing-grid price (originals keep their own), the same one the Shop shows.
    const portfolioPool = withGridPrices(db.normalize(portfolioRaw), services).filter(function (p) { return p && p.image_url; });
    let portfolioStrip, portfolioTotal, portfolioLink;
    if (portfolioPool.length) {
      portfolioStrip = portfolioPool.slice(0, 16).map(function (p) {
        return { id: p.id, title: p.title || p.category, category: p.category, size: p.size, price: p.price, image: p.image_url, href: portfolioOrderHref(p.category, p.size) };
      });
      portfolioTotal = Math.max(Number(portfolioCount) || 0, portfolioPool.length);
      portfolioLink = '/our-portfolio';
    } else {
      const stripPool = withGridPrices(db.normalize(stripRaw), services).filter(function (a) { return a && a.image; });
      portfolioStrip = stripPool.filter(function (a) { return a.featured; })
        .concat(stripPool.filter(function (a) { return !a.featured; }))
        .slice(0, 16)
        .map(artworkAsPortfolioItem);
      portfolioTotal = artworkTotal;
      portfolioLink = '/our-portfolio';      // "See all" always opens the Portfolio page, never the Shop
    }
    const testimonials = db.normalize(testimonialsRaw).map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));
    const videos = db.normalize(videosRaw).map(v => ({ ...v, embed_url: videoEmbedUrl(v.video_url) }));
    const recentPostsNorm = db.normalize(recentPosts);
    const beforeAfter = db.normalize(beforeAfterRaw).filter(a => a.image && a.before_image);
    const galleryPhotos = db.normalize(galleryPhotosRaw);
    const instagramPhotos = db.normalize(instagramPhotosRaw);
    const faqs = db.normalize(faqsRaw);

    // "Shop by Art Style" tiles — image, description, starting price and
    // button now come from the admin-managed category_cards collection
    // (see /admin/taxonomy). If admin hasn't set a card yet for a given art
    // type, we fall back to a sample artwork image so the section never
    // looks broken/empty while it's being filled in.
    const categoryCards = db.normalize(categoryCardsRaw);
    const categoryCardMap = {};
    categoryCards.forEach(function (c) { categoryCardMap[c.art_type] = c; });

    // The fallback artwork lookups (only run for categories missing an admin
    // image) are independent of each other too, so they're parallelized as
    // a second batch rather than looped with a sequential await inside.
    const topArtTypes = artTypes.slice(0, 8);
    const fallbackSamples = await Promise.all(topArtTypes.map(function (cat) {
      const card = categoryCardMap[cat];
      if (card && card.image) return null; // admin already set an image — no lookup needed
      return db.find('artworks', { category: cat }, { created_at: -1 }, 1);
    }));

    // The "From ₹…" price on each tile is the cheapest size in the Pricing grid, so it always agrees with the shop.
    // Only if an art type has no grid price yet does the hand-typed starting price from Admin > Taxonomy show.
    const shopSizes = (res.locals.sizes || []).map(function (z) { return String(z).trim().toLowerCase(); });
    const gridFrom = function (cat) {
      const svc = (services || []).find(function (sv) { return String(sv.title || '').trim().toLowerCase() === String(cat || '').trim().toLowerCase(); });
      if (!svc || !svc.prices) return 0;
      let best = 0;
      Object.keys(svc.prices).forEach(function (sz) {
        const k = String(sz).trim().toLowerCase();
        if (k === 'custom' || (shopSizes.length && shopSizes.indexOf(k) === -1)) return;
        const n = parseFloat(String(svc.prices[sz] || '').replace(/[^0-9.]/g, ''));
        if (n > 0 && (!best || n < best)) best = n;
      });
      return best;
    };

    const categoryPreviews = topArtTypes.map(function (cat, i) {
      const card = categoryCardMap[cat];
      let image = card && card.image ? card.image : null;
      if (!image) {
        const sampleRaw = fallbackSamples[i];
        const sample = sampleRaw ? db.normalize(sampleRaw)[0] : null;
        image = sample ? sample.image : null;
      }
      return {
        name: cat,
        image: image,
        description: (card && card.description) || '',
        starting_price: gridFrom(cat) > 0 ? String(gridFrom(cat)) : ((card && card.starting_price) || ''),
        button_text: (card && card.button_text) || 'View Collection',
        // "View Collection" / "Explore ..." opens the Portfolio page (photos only, tap a photo = order form) for that art type.
        // The old default (the Shop page for the art type, which has Order buttons) that the admin form saved earlier is treated
        // as "no custom link"; any other link the admin typed is kept as it is.
        button_link: portfolioCardLink(card && card.button_link, cat)
      };
    });

    res.render('index', { featured, testimonials, videos, services, offers, blocks, recentPosts: recentPostsNorm, beforeAfter, galleryPhotos, instagramPhotos, categoryPreviews, faqs, occasions, howItWorks, portfolioStrip, portfolioTotal, portfolioLink });
  }));

  // The Portfolio page: a photo wall using the Portfolio photos (separate from the Shop photos). Price and size come from
  // the same Pricing grid as the Shop; there is no order button - tapping a photo opens the order form for it.
  app.get('/our-portfolio', ah(async (req, res) => {
    const [raw, services, artTypes] = await Promise.all([
      db.find('portfolio_items', {}, { created_at: -1 }, 300), getAllServices(), db.getArtTypes()
    ]);
    const ownPhotos = db.normalize(raw).filter(function (p) { return p && p.image_url; });
    let items;
    if (ownPhotos.length) {
      items = withGridPrices(ownPhotos, services)
        .map(function (p) { return Object.assign({}, p, { href: portfolioOrderHref(p.category, p.size) }); });
    } else {
      const shopRaw = await db.find('artworks', {}, { created_at: -1 }, 300);
      const shop = withGridPrices(db.normalize(shopRaw), services).filter(function (a) { return a && a.image; });
      items = shop.filter(function (a) { return a.featured; }).concat(shop.filter(function (a) { return !a.featured; })).map(artworkAsPortfolioItem);
    }
    const allCount = items.length;
    // Filter chips: art types in the shop's own order, only the ones that have photos (plus any older name still in use).
    const counts = new Map();
    items.forEach(function (p) { const k = String(p.category || '').trim(); if (k) counts.set(k.toLowerCase(), { name: k, count: ((counts.get(k.toLowerCase()) || {}).count || 0) + 1 }); });
    const types = [];
    (artTypes || []).forEach(function (t) { const c = counts.get(String(t).trim().toLowerCase()); if (c) { types.push({ name: String(t), count: c.count }); counts.delete(String(t).trim().toLowerCase()); } });
    counts.forEach(function (c) { types.push(c); });
    // /our-portfolio?type=Blood Art (from the art-type cards on the homepage) shows only that art type; with no such photos it
    // shows everything plus a short note. The value is only compared to names (never put into a database query).
    const asked = String(typeof req.query.type === 'string' ? req.query.type : (typeof req.query.category === 'string' ? req.query.category : '')).trim().slice(0, 80);
    let activeType = '', missingType = '';
    if (asked) {
      const hit = types.find(function (t) { return String(t.name).trim().toLowerCase() === asked.toLowerCase(); });
      if (hit) { activeType = hit.name; items = items.filter(function (p) { return String(p.category || '').trim().toLowerCase() === hit.name.trim().toLowerCase(); }); }
      else missingType = asked;
    }
    res.render('our-portfolio', { items, types, activeType, missingType, allCount });
  }));

  app.get('/portfolio', ah(async (req, res) => {
    // req.query.category must be a plain string before it goes into a DB
    // filter — Express parses bracket-style query strings like
    // ?category[$ne]=x into a nested object, which would otherwise let a
    // visitor inject a raw Mongo operator ($ne, $regex, etc.) into the query.
    const category = (typeof req.query.category === 'string' && req.query.category) || null;
    const search = (typeof req.query.search === 'string' ? req.query.search : '').trim();
    let artworks = db.normalize(await db.find('artworks', {}, { created_at: -1 }));
    if (category) {
      const ck = category.trim().toLowerCase();
      artworks = artworks.filter(a => String(a.category || '').trim().toLowerCase() === ck);
    }

    if (search) {
      const q = search.toLowerCase();
      artworks = artworks.filter(a =>
        (a.title || '').toLowerCase().includes(q) ||
        (a.description || '').toLowerCase().includes(q) ||
        (a.category || '').toLowerCase().includes(q)
      );
    }

    const categories = await db.getArtTypes();
    // Only look up wishlist state for logged-in customers — keeps the page fast
    // and avoids an unnecessary query for anonymous visitors.
    let wishlistIds = [];
    if (req.session && req.session.customerId) {
      const wishRows = await db.find('wishlist', { customer_id: req.session.customerId });
      wishlistIds = wishRows.map(w => w.artwork_id);
    }
    const services = await getAllServices();
    artworks = withGridPrices(artworks, services);
    res.render('portfolio', { artworks, categories, activeCategory: category, searchQuery: search, wishlistIds, services });
  }));

  app.get('/portfolio/:id', ah(async (req, res) => {
    const artwork = db.normalize(await db.findById('artworks', req.params.id));
    if (!artwork) return res.status(404).render('404');
  // Best-effort match: a Service titled the same as this artwork's category
    // (e.g. "Pencil Art") carries the real per-size price table.
    const allServices = await getAllServices();
    const matchedService = pricing.core.findService(allServices, artwork.category);
    // "You Might Also Like" — other pieces in the same category first (most
    // relevant to someone already looking at this style), topped up with the
    // most recent artworks overall if the category doesn't have enough on its
    // own, so the section never looks sparse on a small catalog.
    let related = db.normalize(await db.find(
      'artworks',
      { category: artwork.category, _id: { $ne: new db.ObjectId(artwork.id) } },
      { created_at: -1 },
      4
    ));
    if (related.length < 4) {
      const excludeIds = [artwork.id, ...related.map(a => a.id)].map(id => new db.ObjectId(id));
      const fillers = db.normalize(await db.find(
        'artworks',
        { _id: { $nin: excludeIds } },
        { created_at: -1 },
        4 - related.length
      ));
      related = related.concat(fillers);
    }

    let isWishlisted = false;
    if (req.session && req.session.customerId) {
      isWishlisted = !!(await db.findOne('wishlist', { customer_id: req.session.customerId, artwork_id: artwork.id }));
    }

    const artworkReviews = db.normalize(await db.find('testimonials', { artwork_id: artwork.id, approved: true }, { created_at: -1 }))
      .map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));

    related = withGridPrices(related, allServices);
    res.render('artwork-detail', { artwork: withGridPrices(artwork, allServices), related, isWishlisted, matchedService, artworkReviews, selectedSize: String(req.query.size || '').slice(0, 40) });
  }));

  // Retired as a separate page — Services and the Shop/Portfolio catalog were
  // two parallel systems (a hand-managed "services" list vs. the real product
  // catalog), which is why the mega-menu links here felt broken: this page
  // never showed actual, buyable pieces. Shop is now the single catalog.
  // 301 keeps old bookmarks/search-engine links alive.
  app.get('/services', (req, res) => res.redirect(301, '/portfolio'));

  app.get('/about', ah(async (req, res) => {
    let testimonials = db.normalize(await db.find('testimonials', { approved: true }, { created_at: -1 }))
      .map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));

    const reviewFilter = req.query.type || null; // 'video' | 'photo' | 'text'
    if (reviewFilter === 'video') testimonials = testimonials.filter(t => t.embed_url);
    else if (reviewFilter === 'photo') testimonials = testimonials.filter(t => t.photo_url && !t.embed_url);
    else if (reviewFilter === 'text') testimonials = testimonials.filter(t => !t.embed_url && !t.photo_url);

    const faqs = db.normalize(await db.find('faqs', {}, { created_at: 1 }));
    const studioPhotos = db.normalize(await db.find('studio_photos', {}, { created_at: 1 }));
    const awards = db.normalize(await db.find('awards', {}, { created_at: 1 }));
    const timeline = db.normalize(await db.find('timeline_milestones', {}, { created_at: 1 }));
    const videos = db.normalize(await db.find('videos', {}, { created_at: -1 })).slice(0, 6)
      .map(v => ({ ...v, embed_url: videoEmbedUrl(v.video_url) })).filter(v => v.embed_url);
    res.render('about', { testimonials, faqs, reviewFilter, studioPhotos, awards, timeline, videos });
  }));

  app.get('/contact', (req, res) => res.render('contact', { sent: false }));

  app.post('/contact', contactLimiter, ah(async (req, res) => {
    if (isSpamBot(req)) return res.render('contact', { sent: true }); // silently drop, no tell for bots
    const { name, email, phone, subject, message } = req.body;
    await db.insertOne('messages', { name, email, phone, subject, message, read: false });
    // [P2] Every enquiry also becomes a lead with a status and follow-up trail (no automatic messaging).
    await db.insertOne('leads', { name, email, phone, source: 'contact_form', message: String(message || '').slice(0, 1000), status: 'new', follow_up_date: '' }).catch(() => {});
    if (process.env.NOTIFY_EMAIL) {
      const s = res.locals.settings;
      const data = { name, email: email || '-', phone: phone || '-', subject: subject || '(no subject)', message, site_name: s.site_name };
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_contact_form_admin_subject, data), html: renderTemplate(s.tmpl_contact_form_admin_body, data).replace(/\n/g, '<br>') });
    }
    res.render('contact', { sent: true });
  }));

  // Chat widget backend. Conversation history lives in the session (capped
  // to the last few turns) so the model has short-term memory without a DB
  // table. Failures never surface a raw error to the visitor — just a plain
  // fallback message pointing them at Contact/WhatsApp instead.
  app.post('/api/chat', chatLimiter, ah(async (req, res) => {
    const userMessage = String((req.body && req.body.message) || '').trim();
    if (!userMessage) return res.status(400).json({ error: 'Message is required.' });
    if (userMessage.length > 800) return res.status(400).json({ error: 'Message is too long.' });

    if (!req.session.chatHistory) req.session.chatHistory = [];
    req.session.chatHistory.push({ role: 'user', content: userMessage });
    req.session.chatHistory = req.session.chatHistory.slice(-12);

  if (!chatbot.isConfigured()) {
      return res.json({ reply: "Chat isn't set up on this site yet — please reach out via the Contact page or WhatsApp instead." });
    }

    try {
      const [artTypes, sizes, services] = await Promise.all([
        db.getArtTypes(),
        db.getSizes(),
        getAllServices()
      ]);
      const reply = await chatbot.chat(req.session.chatHistory, { artTypes, sizes, services, siteUrl: res.locals.siteUrl });
      req.session.chatHistory.push({ role: 'assistant', content: reply });
      req.session.chatHistory = req.session.chatHistory.slice(-12);
      res.json({ reply });
    } catch (err) {
      console.error('[chatbot] reply failed:', err.message);
      res.json({ reply: "Sorry, I'm having trouble replying right now — please reach us via the Contact page or WhatsApp instead." });
    }
  }));
  app.post('/newsletter', contactLimiter, ah(async (req, res) => {
    if (isSpamBot(req)) return res.redirect(req.get('Referrer') || '/'); // silently drop, no tell for bots
    try { await db.insertOne('newsletter', { email: req.body.email }); } catch (e) {}
    res.redirect(req.get('Referrer') || '/');
  }));

  app.post('/testimonials', memoryUpload.single('photo'), csrfCheck, ah(async (req, res) => {
    if (isSpamBot(req)) return res.redirect('/about?thanks=1'); // silently drop, no tell for bots
    const { name, message, rating, video_url, artwork_id, redirect_to } = req.body;
    const photoUrl = await uploadImage(req.file, 'reviews');
    // Only accept a video link if we can actually turn it into an embeddable
    // player — a broken/unsupported link is worse than no video at all.
    const validVideoUrl = videoEmbedUrl(video_url) ? video_url.trim() : null;
    // A review submitted while logged in is tied to a real customer account,
    // so it's fair to mark it verified automatically. Anonymous submissions
    // still need a human to confirm before they earn the badge.
    const isVerifiedCustomer = !!(req.session && req.session.customerId);
    // Only trust a same-site relative path here — never redirect off-domain.
    const safeRedirect = (redirect_to && redirect_to.startsWith('/')) ? redirect_to : '/about?thanks=1';
    await db.insertOne('testimonials', {
      name, message, rating: parseInt(rating) || 5, approved: false,
      photo_url: photoUrl || null,
      video_url: validVideoUrl,
      verified: isVerifiedCustomer,
      customer_id: (req.session && req.session.customerId) || null,
      artwork_id: artwork_id || null
    });
    if (process.env.NOTIFY_EMAIL) {
      const s = res.locals.settings;
      const data = { name, message, rating: parseInt(rating) || 5, site_name: s.site_name };
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_new_review_admin_subject, data), html: renderTemplate(s.tmpl_new_review_admin_body, data).replace(/\n/g, '<br>') });
    }
    res.redirect(safeRedirect.includes('?') ? safeRedirect + '&thanks=1' : safeRedirect + '?thanks=1');
  }));
  app.get('/gallery', ah(async (req, res) => {
    const allPhotos = db.normalize(await db.find('gallery_photos', { approved: true }, { created_at: -1 }));
    const photos = allPhotos.slice(0, GALLERY_PAGE_SIZE);
    res.render('gallery-public', { photos, submitted: req.query.thanks === '1', hasMore: allPhotos.length > GALLERY_PAGE_SIZE, pageSize: GALLERY_PAGE_SIZE });
  }));

  // Infinite-scroll pagination for the gallery masonry grid.
  app.get('/gallery/photos.json', ah(async (req, res) => {
    const skip = Math.max(0, parseInt(req.query.skip) || 0);
    const allPhotos = db.normalize(await db.find('gallery_photos', { approved: true }, { created_at: -1 }));
    const page = allPhotos.slice(skip, skip + GALLERY_PAGE_SIZE);
    res.json({ photos: page, hasMore: skip + GALLERY_PAGE_SIZE < allPhotos.length });
  }));

  app.post('/gallery/submit', memoryUpload.single('photo'), csrfCheck, ah(async (req, res) => {
    if (isSpamBot(req)) return res.redirect('/gallery'); // silently drop, no tell for bots
    if (!req.file) {
      const allPhotos = db.normalize(await db.find('gallery_photos', { approved: true }, { created_at: -1 }));
      const photos = allPhotos.slice(0, GALLERY_PAGE_SIZE);
      return res.render('gallery-public', { photos, submitted: false, submitError: 'Please choose a photo to upload.', hasMore: allPhotos.length > GALLERY_PAGE_SIZE, pageSize: GALLERY_PAGE_SIZE });
    }
    const { name, caption } = req.body;
    const photoUrl = await uploadImage(req.file, 'customer-gallery');
    await db.insertOne('gallery_photos', {
      name: (name || '').trim() || 'A Happy Customer',
      caption: (caption || '').trim(),
      photo_url: photoUrl,
      approved: false,
      customer_id: (req.session && req.session.customerId) || null
    });
    res.redirect('/gallery?thanks=1');
  }));

  app.get('/blog', ah(async (req, res) => {
    const category = (typeof req.query.category === 'string' && req.query.category) || null;
    const filter = { published: true };
    if (category) filter.category = category;
    const posts = db.normalize(await db.find('posts', filter, { created_at: -1 }));
    const allPosts = category ? db.normalize(await db.find('posts', { published: true }, { created_at: -1 })) : posts;
    const categories = [...new Set(allPosts.map(p => p.category).filter(Boolean))];
    res.render('blog_list', { posts, categories, activeCategory: category });
  }));

  app.get('/blog/:slug', ah(async (req, res) => {
    const post = db.normalize(await db.findOne('posts', { slug: req.params.slug, published: true }));
    if (!post) return res.status(404).render('404');
    res.render('blog_post', { post });
  }));

  app.get('/privacy-policy', (req, res) => res.render('privacy-policy'));
  app.get('/shipping-policy', (req, res) => res.render('shipping-policy'));
  app.get('/refund-policy', (req, res) => res.render('refund-policy'));
  app.get('/cancellation-policy', (req, res) => res.render('cancellation-policy'));
  app.get('/terms', (req, res) => res.render('terms'));};
