// Public pages: home, portfolio, about, contact, chat, newsletter, reviews, gallery, blog, policies
const chatbot = require('../chatbot');
const db = require('../db');
const courseAccess = require('../services/courses');
const academySwitch = require('../services/academy-switch');   // ON / OFF switch of the Academy (Admin > Settings)
const pricing = require('../services/pricing');
const priceGuide = require('../services/price-guide');   // the Prices page: every style and size, add-ons and delivery, from the order form's own calculator
const readyBy = require('../services/ready-by');   // "Ready to ship by about <date>": the Prices page and the art style pages say the same date as the order form
const seoData = require('../services/seo-data');
const gifts = require('../services/gifts');
const styleExtras = require('../services/style-extras');
const { noteLines: noteLinesOf } = require('../services/price-list');   // the notes the owner wrote for an art style, as lines
const browse = require('../services/portfolio-browse');
const mailer = require('../mailer');
const referral = require('../referral');
const refer = require('../services/refer');
const reviewLink = require('../services/review-link');
const videoPlaces = require('../services/video-places');   // which videos show on the How It Works, Home and Artist pages (ticked in Admin > Videos)
const { GALLERY_PAGE_SIZE, ah, csrfCheck, slugify, getAllServices, withGridPrices, isSpamBot, memoryUpload, renderTemplate, uploadImage, videoEmbedUrl } = require('../services/helpers');
const { chatLimiter, contactLimiter } = require('../services/limiters');

// The sizes list for the "From" prices: the one the server already put on this request, or - if it is missing for any reason - read again.
const sizesOf = async (res) => ((res.locals.sizes && res.locals.sizes.length) ? res.locals.sizes : await db.getSizes());

module.exports = function registerPublicRoutes(app) {

  // Order link for a Portfolio photo's art type + size (the same link the Shop's "Order Now" button uses; the price is then
  // worked out from the Pricing grid). It is the Order button on the photo's own page, never a button in the photo grid.
  const portfolioOrderHref = function (category, size) {
    return '/order?art_type=' + encodeURIComponent(category || '') + (size ? '&size=' + encodeURIComponent(size) : '');
  };
  // "Interested in learning this art style?": a published course of the same art style, or nothing. Never stops the page from opening.
  const courseHintFor = async function (res, text) {
    try {
      if (!res.locals.settings || res.locals.settings.courses_enabled !== 'on') return null;
      return await courseAccess.courseForArt(text);
    } catch (e) { return null; }
  };
  // Tapping a Portfolio photo opens that photo's own page (/our-portfolio/<id>), which has the Order button.
  const portfolioItemHref = function (id) { return '/our-portfolio/' + encodeURIComponent(String(id)); };

  // Until the first Portfolio photo is added (Admin > Portfolio Photos), the Portfolio shows the Shop artworks so it is never
  // empty; each one opens its normal Shop artwork page (/portfolio/<id>), which has the Order button.
  const artworkAsPortfolioItem = function (a) {
    return {
      id: a.id, title: a.title, category: a.category, size: a.size, price: a.price, image: a.image, image_url: a.image,
      href: '/portfolio/' + a.id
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
      `Disallow: /track/\n` +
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
      { loc: '/custom-artwork', priority: '0.6', changefreq: 'monthly' },
      { loc: '/about', priority: '0.7', changefreq: 'monthly' },
      { loc: '/how-it-works', priority: '0.6', changefreq: 'monthly' },
      { loc: '/prices', priority: '0.7', changefreq: 'weekly' },
      { loc: '/blog', priority: '0.7', changefreq: 'weekly' },
      { loc: '/contact', priority: '0.6', changefreq: 'monthly' },
      { loc: '/refer-and-earn', priority: '0.5', changefreq: 'monthly' },
      { loc: '/privacy-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/shipping-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/refund-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/cancellation-policy', priority: '0.3', changefreq: 'yearly' },
      { loc: '/terms', priority: '0.3', changefreq: 'yearly' }
    ];
    // One page per occasion (see /gifts/:slug).
    try { (await db.getOccasions()).forEach(o => staticUrls.push({ loc: '/gifts/' + slugify(o.name), priority: '0.7', changefreq: 'weekly' })); } catch (e) { /* the sitemap still works without them */ }
    // One page per art style (see /art/:slug).
    try { (await db.getArtTypes()).forEach(t => staticUrls.push({ loc: '/art/' + slugify(t), priority: '0.8', changefreq: 'weekly' })); } catch (e) { /* the sitemap still works without them */ }
    // The Academy lines are in the map only while the Academy switch is ON. (This used to ask "is the setting there?", and the saved word "off" is there too.)
    const academyOn = academySwitch.isOn(res.locals.settings);
    if (academyOn) staticUrls.push({ loc: '/courses', priority: '0.6', changefreq: 'weekly' });
    // Art-style pages and the workshops page: listed only while a published course fits them.
    if (academyOn) {
      try {
        const pub = await courseAccess.publishedCourses();
        Object.keys(courseAccess.LANDINGS).forEach(k => { if (courseAccess.landingFor(k, pub)) staticUrls.push({ loc: '/courses/' + k, priority: '0.6', changefreq: 'monthly' }); });
        if (courseAccess.upcomingWorkshops(pub).length) staticUrls.push({ loc: '/workshops', priority: '0.5', changefreq: 'weekly' });
      } catch (e) { /* the sitemap still works without them */ }
    }

    const artworks = db.normalize(await db.find('artworks', {}, { created_at: -1 }));
    // Every Portfolio photo's own page (/our-portfolio/<id>): a photo without a picture has no page, so it is left out.
    const portfolioPages = db.normalize(await db.find('portfolio_items', {}, { created_at: -1 }, 1000)).filter(p => p && p.id && p.image_url);
    const posts = db.normalize(await db.find('posts', { published: true }, { created_at: -1 }));
    const sitemapCourses = academyOn ? db.normalize(await db.find('courses', { status: 'published' }, { created_at: -1 })) : [];

    const urlEntries = [
      ...staticUrls.map(u => ({ loc: base + u.loc, priority: u.priority, changefreq: u.changefreq, lastmod: today })),
      ...artworks.map(a => ({ loc: `${base}/portfolio/${a.id}`, priority: '0.6', changefreq: 'monthly', lastmod: (a.created_at ? new Date(a.created_at).toISOString().split('T')[0] : today) })),
      ...portfolioPages.map(p => ({ loc: `${base}${portfolioItemHref(p.id)}`, priority: '0.6', changefreq: 'monthly', lastmod: (p.created_at ? new Date(p.created_at).toISOString().split('T')[0] : today) })),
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
      artTypes, categoryCardsRaw, faqsRaw, occasions, howItWorks, stripRaw, artworkTotal, portfolioRaw, portfolioCount, occasionPhotosRaw
    ] = await Promise.all([
      db.find('artworks', { featured: true }, { created_at: -1 }, 8),
      db.find('testimonials', { approved: true }, { created_at: -1 }, 6),
      db.find('videos', {}, { created_at: -1 }, 100),     // all of them (a few dozen at most): the ticks in Admin > Videos decide which 12 the home row shows
      getAllServices(),
      db.find('offers', { active: true }, { created_at: -1 }),
      db.find('blocks', {}, { created_at: 1 }),
      db.find('posts', { published: true }, { created_at: -1 }, 3),
      db.find('artworks', { before_image: { $exists: true, $ne: null } }, { created_at: -1 }, 6),
      db.find('gallery_photos', { approved: true }, { created_at: -1 }, 8),
      db.find('instagram_gallery', {}, { created_at: -1 }, 12),
      db.getArtTypes(),
      db.find('category_cards', {}),
      db.find('faqs', {}, { created_at: 1 }, 60),
      db.getOccasions(),
      db.getHowItWorks(),
      db.find('artworks', {}, { created_at: -1 }, 30),
      db.count('artworks'),
      db.find('portfolio_items', {}, { created_at: -1 }, 30),
      db.count('portfolio_items'),
      db.find('portfolio_items', { occasion_tags: { $exists: true } }, { created_at: -1 }, 80)   // photos ticked for a gift occasion: their picture on the home cards
    ]);

    const featured = withGridPrices(db.normalize(featuredRaw), services);

    // A gift card shows the newest photo ticked for it (Admin > Portfolio Photos); no ticked photo = the emoji, as before.
    const occasionCovers = gifts.coversFor(occasions, db.normalize(occasionPhotosRaw));
    const occasionCards = (occasions || []).map(o => ({ ...o, cover: occasionCovers[o.name] || '' }));

    // Auto-scrolling portfolio strip. Normally it shows the Portfolio photos (Admin > Portfolio Photos), newest first;
    // a tap opens that photo's own page (with the Order button). Until the first Portfolio photo is added it shows
    // the newest Shop artworks (Featured first), each opening its Shop artwork page, so the homepage is never empty.
    // Either way the price is the Pricing-grid price, the same one the Shop shows.
    const portfolioPool = withGridPrices(db.normalize(portfolioRaw), services).filter(function (p) { return p && p.image_url; });
    let portfolioStrip, portfolioTotal, portfolioLink;
    if (portfolioPool.length) {
      portfolioStrip = portfolioPool.slice(0, 16).map(function (p) {
        return { id: p.id, title: p.title || p.category, category: p.category, size: p.size, price: p.price, image: p.image_url, href: portfolioItemHref(p.id) };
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
      portfolioLink = '/our-portfolio';      // "See all" always opens the Portfolio page (every photo, still), never the Shop
    }
    const testimonials = db.normalize(testimonialsRaw).map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));
    const videos = videoPlaces.forPlace(db.normalize(videosRaw), 'home', videoPlaces.HOME_LIMIT).map(v => ({ ...v, embed_url: videoEmbedUrl(v.video_url) }));
    const recentPostsNorm = db.normalize(recentPosts);
    const beforeAfter = db.normalize(beforeAfterRaw).filter(a => a.image && a.before_image);
    const galleryPhotos = db.normalize(galleryPhotosRaw);
    const instagramPhotos = db.normalize(instagramPhotosRaw);
    const faqs = styleExtras.generalFaqs(db.normalize(faqsRaw), 6); // a question written for one art style is shown on that style's page only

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

    // The "From ₹…" price on each style card is the cheapest size in the price list (services/price-guide.js, fromPrices): the very number the Prices page,
    // the style pages, the gift pages, the phone bottom bar and the chat assistant use. A style with no price yet shows no "From" at all. (There used to be
    // a second, hand-typed "starting price" in Admin > Taxonomy that could disagree with the price list: it is not used any more.)
    const sizeList = await sizesOf(res);
    const froms = priceGuide.fromPrices({ artTypes, services, sizes: sizeList });
    res.locals.fromPriceBar = froms.overall;   // the phone bottom bar: "From ₹…"
    const fromOf = function (cat) { const f = froms.byStyle[String(cat || '').trim().toLowerCase()]; return f ? f.from : 0; };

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
        starting_price: fromOf(cat) > 0 ? String(fromOf(cat)) : '',
        button_text: (card && card.button_text) || 'View Collection',
        button_link: (card && card.button_link) || ('/portfolio?category=' + encodeURIComponent(cat))
      };
    });

    // The slim Refer & Earn banner: the same two numbers as the Refer & Earn page (Admin > Referrals & Wallet), read from the settings
    // that are already loaded for this request. null while both are 0, and the home page then leaves the banner out.
    // A banner is only decoration, so if anything about it ever goes wrong the page simply shows without it.
    let referBanner = null;
    try { referBanner = refer.buildReferBanner(referral.referralSettingsFrom(res.locals.settings)); }
    catch (e) { console.error('Refer & Earn banner skipped: ' + (e && e.message)); }

    // Homepage "Art Courses & Academy" and "Upcoming workshops": filled only when Courses are on and something is published. Never stops the page.
    let academy = { journey: [], workshops: [], total: 0 };
    try { academy = await courseAccess.homeAcademy(res.locals.settings); } catch (e) { /* the two sections simply stay hidden */ }
    let students = { works: [], total: 0 };
    try { students = await courseAccess.homeStudents(res.locals.settings); } catch (e) { /* the student artwork section simply stays hidden */ }
    res.render('index', { academy, students, featured, testimonials, videos, services, offers, blocks, recentPosts: recentPostsNorm, beforeAfter, galleryPhotos, instagramPhotos, categoryPreviews, faqs, occasions: occasionCards, howItWorks, portfolioStrip, portfolioTotal, portfolioLink, referBanner });
  }));

  // The Prices page: every art style and size in one table, and what a frame, more people, express priority and delivery add. All of it is read
  // with the same functions and settings as the order form (services/price-guide.js), so it can never show a different number. A style or size
  // with no price yet is left out, and with no prices at all the page says so instead of showing an empty table.
  app.get('/prices', ah(async (req, res) => {
    const [artTypes, services, sizes, cfg, readyNote] = await Promise.all([db.getArtTypes(), getAllServices(), db.getSizes(), pricing.getConfig(), readyBy.forPage(db)]);
    res.render('prices', { guide: priceGuide.build({ artTypes, services, sizes, cfg }, slugify), readyNote });
  }));

  // The How It Works page: the order steps (the same words as the home page strip, edited in Admin > Homepage Content), a standing
  // grid of the videos ticked "How It Works page" in Admin > Videos, and the first 6 questions marked "Everywhere" in Admin > FAQs (the same
  // ones as the Home page). It never fails for lack of videos or questions, and a question list that cannot be read only leaves them out.
  app.get('/how-it-works', ah(async (req, res) => {
    const HOW_FAQ_LIMIT = 6;
    const readFaqs = async () => { try { return await db.find('faqs', {}, { created_at: 1 }, 60); } catch (e) { return []; } };      // the questions are extra: if they cannot be read, the page still opens without them
    const [steps, videosRaw, faqsRaw] = await Promise.all([db.getHowItWorks(), db.find('videos', {}, { created_at: -1 }, 100), readFaqs()]);
    const videos = videoPlaces.forPlace(db.normalize(videosRaw), 'how', videoPlaces.HOW_LIMIT).map(v => ({ ...v, embed_url: videoEmbedUrl(v.video_url) }));
    const everywhere = styleExtras.generalFaqs(db.normalize(faqsRaw));      // only the "Everywhere" ones, in the order added (a question for one art style belongs on that style's page)
    res.render('how-it-works', { steps, videos, faqs: everywhere.slice(0, HOW_FAQ_LIMIT), faqTotal: everywhere.length });
  }));

  // The Portfolio page: a photo wall using the Portfolio photos (separate from the Shop photos). Price and size come from
  // the same Pricing grid as the Shop; there is no order button - tapping a photo opens the order form for it.
  app.get('/our-portfolio', ah(async (req, res) => {
    const safeList = async (fn) => { try { const v = await fn(); return Array.isArray(v) ? v : []; } catch (e) { return []; } };   // a filter list that cannot be read must never stop the page
    const [raw, services, artTypes, occasionList] = await Promise.all([db.find('portfolio_items', {}, { created_at: -1 }, 300), getAllServices(), safeList(() => db.getArtTypes()), safeList(() => db.getOccasions())]);
    const ownPhotos = db.normalize(raw).filter(function (p) { return p && p.image_url; });
    let items;
    if (ownPhotos.length) {
      items = withGridPrices(ownPhotos, services)
        .map(function (p) { return Object.assign({}, p, { href: portfolioItemHref(p.id) }); });
    } else {
      const shopRaw = await db.find('artworks', {}, { created_at: -1 }, 300);
      const shop = withGridPrices(db.normalize(shopRaw), services).filter(function (a) { return a && a.image; });
      items = shop.filter(function (a) { return a.featured; }).concat(shop.filter(function (a) { return !a.featured; })).map(artworkAsPortfolioItem);
    }
    // Filter chips: art style and occasion (photos are ticked in Admin > Portfolio Photos). A wrong or made-up choice in the address is ignored.
    const styleList = browse.styleChips(items, artTypes);
    const occasionChoices = browse.occasionChips(items, occasionList);
    const style = browse.cleanChoice(req.query.style, styleList);
    const occasion = browse.cleanChoice(req.query.occasion, occasionChoices);
    const filters = {
      style, occasion,
      allHref: browse.hrefFor('', ''),
      styles: styleList.map(n => ({ name: n, on: n === style, href: browse.hrefFor(n === style ? '' : n, occasion) })),
      occasions: occasionChoices.map(o => ({ name: o.name, emoji: o.emoji, on: o.name === occasion, href: browse.hrefFor(style, o.name === occasion ? '' : o.name) })),
      clearStyleHref: browse.hrefFor('', occasion), clearOccasionHref: browse.hrefFor(style, '')
    };
    res.render('our-portfolio', { items: browse.filterItems(items, { style, occasion }), totalAll: items.length, filters });
  }));

  // One Portfolio photo's own page: the big photo, art type, size, the Pricing-grid price and the Order button.
  app.get('/our-portfolio/:id', ah(async (req, res) => {
    const found = db.normalize(await db.findById('portfolio_items', req.params.id));
    if (!found || !found.image_url) return res.status(404).render('404');
    const safeList = async (fn) => { try { const v = await fn(); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
    const [services, rawPool, artTypes, occasionList] = await Promise.all([getAllServices(), db.find('portfolio_items', {}, { created_at: -1 }, 80), safeList(() => db.getArtTypes()), safeList(() => db.getOccasions())]);
    const item = withGridPrices(found, services);
    // Similar work: the photos that share the most ticked occasions, then the same art style, then the newest.
    const pool = db.normalize(rawPool).filter(function (p) { return p && p.image_url; });
    const sim = browse.similar(item, pool, 4);
    const more = withGridPrices(sim.items, services).map(function (p) { return Object.assign({}, p, { href: portfolioItemHref(p.id) }); });
    // Links to the gift pages this photo is ticked for, and to its art style page (only when that page exists).
    const occasionLinks = occasionList.filter(function (o) { return gifts.hasTag(item, o.name); }).map(function (o) { return { name: o.name, emoji: o.emoji, href: '/gifts/' + slugify(o.name) }; });
    const styleHref = item.category && artTypes.some(function (t) { return String(t).trim().toLowerCase() === String(item.category).trim().toLowerCase(); }) ? '/art/' + slugify(item.category) : '';
    res.render('our-portfolio-item', { item, orderHref: portfolioOrderHref(item.category, item.size), more, similarFound: sim.related, occasionLinks, styleHref, courseHint: await courseHintFor(res, item.category) });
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
    res.locals.fromPriceBar = priceGuide.fromPrices({ artTypes: categories, services, sizes: await sizesOf(res) }).overall;   // the phone bottom bar: "From ₹…"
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
    // The page of one piece. An old ready-made original is shown like any other finished piece (withGridPrices): no "Sold", no "Reserved",
    // no reservation details, and nothing to buy: the button is "Create Artwork Like This".
    const pub = withGridPrices(artwork, allServices);
    res.locals.fromPriceBar = priceGuide.styleFrom(matchedService, await sizesOf(res)).from;   // the phone bottom bar: "From ₹…" (this style's cheapest size)
    // What Google may show next to the price: the delivery charge for each country (from Delivery & Extra Charges) and the returns rule.
    let merchant = null;
    try { merchant = { shipping: seoData.shippingDetails(await pricing.getConfig()), returns: seoData.returnPolicy(res.locals.siteUrl) }; } catch (e) { merchant = null; }
    // How long each group of countries usually takes after the parcel ships (typed in Delivery & Extra Charges). Empty when none is typed; never stops the page.
    let deliveryTimes = [];
    try { deliveryTimes = pricing.deliveryTimes(res.locals.pricingCfg); } catch (e) { deliveryTimes = []; }
    res.render('artwork-detail', { merchant, deliveryTimes, artwork: pub, related, isWishlisted, matchedService, artworkReviews, selectedSize: String(req.query.size || '').slice(0, 40), reviewThanks: req.query.thanks === '1', courseHint: await courseHintFor(res, pub.category) });
  }));

  // Retired as a separate page — Services and the Shop/Portfolio catalog were
  // two parallel systems (a hand-managed "services" list vs. the real product
  // catalog), which is why the mega-menu links here felt broken: this page
  // never showed actual, buyable pieces. Shop is now the single catalog.
  // 301 keeps old bookmarks/search-engine links alive.
  app.get('/services', (req, res) => res.redirect(301, '/portfolio'));

  // One page per art style (Graphite, Charcoal, Watercolour, Canvas, Blood ...): its own search title, real photos, the price of each size,
  // and an Order button that already has the style chosen. The list of styles is Admin > Shop Categories & Sizes, so a new style
  // gets its own page by itself. The address is the style name in lower case with dashes, e.g. /art/graphite-pencil-art.
  app.get('/art/:slug', ah(async (req, res) => {
    const want = String(req.params.slug || '').toLowerCase();
    const artTypes = await db.getArtTypes();
    const name = artTypes.find(t => slugify(t) === want);
    if (!name) return res.status(404).render('404');
    const key = String(name).trim().toLowerCase();
    const same = (c) => String(c || '').trim().toLowerCase() === key;

    const [services, sizes, allArtworks, allPhotos, steps, readyNote] = await Promise.all([
      getAllServices(), db.getSizes(), db.find('artworks', {}, { created_at: -1 }), db.find('portfolio_items', {}, { created_at: -1 }), db.getHowItWorks(), readyBy.forPage(db)
    ]);
    // Extras that must never stop the page: if a lookup fails the section is simply left out.
    let faqs = [], occasionList = [];
    try { faqs = styleExtras.faqsForStyle(db.normalize(await db.find('faqs', {}, { created_at: 1 })), name); } catch (e) { faqs = []; }
    try { occasionList = await db.getOccasions(); } catch (e) { occasionList = []; }
    const service = pricing.core.findService(services, name);
    const priced = [];
    (sizes || []).forEach(sz => {
      const n = Math.round(pricing.core.servicePrice(service, sz));   // rounded the way the Prices page and the order form round it
      if (n > 0) priced.push({ size: sz, price: n });
    });
    // "Prices start at": the shared rule (services/price-guide.js, styleFrom): the cheapest priced size, or - for a style that is quoted - its "from" price.
    const startsAt = priceGuide.styleFrom(service, sizes);
    const fromPrice = startsAt.quote ? 0 : startsAt.from;

    // Finished-work photos first (Admin > Portfolio Photos), then Shop artworks of this style. Twelve at most keeps the page short.
    const photos = withGridPrices(db.normalize(allPhotos), services).filter(p => p && p.image_url && same(p.category))
      .map(p => ({ href: portfolioItemHref(p.id), image: p.image_url, title: p.title || p.category, category: p.category, size: p.size, price: p.price }));
    const shopPieces = withGridPrices(db.normalize(allArtworks), services).filter(a => a && a.image && same(a.category));
    const cards = photos.concat(shopPieces.map(a => ({ href: '/portfolio/' + a.id, image: a.image, title: a.title || a.category, category: a.category, size: a.size, price: a.price })));

    // Photos come in rows of 4 on a laptop and 2 on a phone, so show a whole number of rows (never one lonely photo on the last row), 12 at most.
    // With fewer than 4 photos they all show.
    const shown = cards.length < 4 ? cards.length : Math.min(12, cards.length - (cards.length % 4));

    res.render('art-style', {
      style: { name, slug: slugify(name), description: service && service.description ? String(service.description).trim() : '', image: (service && service.image) || (cards[0] && cards[0].image) || '' },
      priced, fromPrice, readyNote, cards: cards.slice(0, shown), totalCards: cards.length,
      // A style that is quoted, not priced (Acrylic, Canvas): its "from" price. The notes the owner wrote for this style (what is included, delivery, clinic timings).
      quoteFrom: startsAt.quote ? startsAt.from : 0, styleNoteLines: noteLinesOf(service && service.style_note),
      others: artTypes.filter(t => t !== name).slice(0, 8).map(t => ({ name: t, slug: slugify(t) })),
      steps: (steps || []).slice(0, 4), orderHref: '/order?art_type=' + encodeURIComponent(name),
      faqs, giftLinks: styleExtras.occasionLinks(occasionList, db.normalize(allPhotos), name, slugify),
      courseHint: await courseHintFor(res, name)
    });
  }));

  // Occasion pages: /gifts/anniversary, /gifts/birthday ... One per card of "Find the Perfect Gift for Every Occasion" (Admin > Homepage Content),
  // so a renamed or new occasion gets its page by itself. Each page shows the real "from" price of every art style, the shop's own photos, and
  // Order buttons that already carry the occasion (the order then remembers it, see services/gifts.js). Gifts are not a separate product: the
  // order is the normal order form with the same price list.
  app.get('/gifts', (req, res) => res.redirect(301, '/#occasions'));
  app.get('/gifts/:slug', ah(async (req, res) => {
    const want = String(req.params.slug || '').toLowerCase();
    const occasions = await db.getOccasions();
    const occ = occasions.find(o => slugify(o.name) === want);
    if (!occ) return res.status(404).render('404');

    const [artTypes, services, sizes, allArtworks, allPhotos] = await Promise.all([
      db.getArtTypes(), getAllServices(), db.getSizes(), db.find('artworks', {}, { created_at: -1 }), db.find('portfolio_items', {}, { created_at: -1 })
    ]);
    const styles = artTypes.map(name => {
      const service = pricing.core.findService(services, name);
      const from = priceGuide.styleFrom(service, sizes).from;   // the same "from" rule as every other page (services/price-guide.js)
      return { name, slug: slugify(name), from, image: (service && service.image) || '' };
    });
    const fromPrice = styles.reduce((m, st) => (st.from > 0 && (!m || st.from < m) ? st.from : m), 0);

    // The shop's own finished work (Admin > Portfolio Photos first, then Shop artworks), in whole rows of 4, 8 at most.
    const photos = withGridPrices(db.normalize(allPhotos), services).filter(p => p && p.image_url)
      .map(p => ({ href: portfolioItemHref(p.id), image: p.image_url, title: p.title || p.category, category: p.category, size: p.size, price: p.price, tagged: gifts.hasTag(p, occ.name) }));
    const pieces = withGridPrices(db.normalize(allArtworks), services).filter(a => a && a.image)
      .map(a => ({ href: '/portfolio/' + a.id, image: a.image, title: a.title || a.category, category: a.category, size: a.size, price: a.price }));
    // Photos ticked for this occasion (Admin > Portfolio Photos) come first. With a whole row of them (4+) the page shows only those; with fewer
    // they lead and the rest of our work fills the row, so the page is never empty.
    const taggedCards = photos.filter(c => c.tagged);
    const cards = taggedCards.concat(photos.filter(c => !c.tagged), pieces);
    const taggedOnly = taggedCards.length >= 4;
    const pool = taggedOnly ? taggedCards : cards;
    const shown = pool.length < 4 ? pool.length : Math.min(8, pool.length - (pool.length % 4));
    // Art styles that have a photo ticked for this occasion are listed first (the rest keep their usual order).
    const featuredTypes = new Set(taggedCards.map(c => String(c.category || '').trim().toLowerCase()));
    styles.sort((a, b) => (featuredTypes.has(a.name.toLowerCase()) ? 0 : 1) - (featuredTypes.has(b.name.toLowerCase()) ? 0 : 1));

    res.render('gift-occasion', {
      occasion: { name: occ.name, emoji: occ.emoji, slug: slugify(occ.name), label: gifts.labelFor(occ.name), line: gifts.pickLine(occ.name, occ.line) },
      styles, fromPrice, cards: pool.slice(0, shown), totalCards: pool.length, taggedOnly,
      others: occasions.filter(o => o.name !== occ.name).map(o => ({ name: o.name, emoji: o.emoji, slug: slugify(o.name) })),
      orderHref: '/order?occasion=' + encodeURIComponent(occ.name)
    });
  }));

  app.get('/about', ah(async (req, res) => {
    let testimonials = db.normalize(await db.find('testimonials', { approved: true }, { created_at: -1 }))
      .map(t => ({ ...t, embed_url: videoEmbedUrl(t.video_url) }));

    const reviewFilter = req.query.type || null; // 'video' | 'photo' | 'text'
    if (reviewFilter === 'video') testimonials = testimonials.filter(t => t.embed_url);
    else if (reviewFilter === 'photo') testimonials = testimonials.filter(t => t.photo_url && !t.embed_url);
    else if (reviewFilter === 'text') testimonials = testimonials.filter(t => !t.embed_url && !t.photo_url);

    const faqs = styleExtras.generalFaqs(db.normalize(await db.find('faqs', {}, { created_at: 1 })));
    const studioPhotos = db.normalize(await db.find('studio_photos', {}, { created_at: 1 }));
    const awards = db.normalize(await db.find('awards', {}, { created_at: 1 }));
    const timeline = db.normalize(await db.find('timeline_milestones', {}, { created_at: 1 }));
    const videos = videoPlaces.forPlace(db.normalize(await db.find('videos', {}, { created_at: -1 })), 'artist')
      .map(v => ({ ...v, embed_url: videoEmbedUrl(v.video_url) })).filter(v => v.embed_url).slice(0, videoPlaces.ARTIST_LIMIT);
    // The "Leave a review" button of a delivered order (Track Order page, review email) carries a signed code for that order
    // (services/review-link.js). A good one shows the form for that order, with the name filled in; a wrong, old or damaged
    // one just shows the normal form. It never gives an error and never says why, so nobody can use it to look up orders.
    let reviewFor = null;
    if (req.query.review !== undefined) {
      try {
        const r = await reviewLink.resolve(req.query.review);
        // the page gets only what it shows (never the whole order)
        if (r) reviewFor = { code: r.code, name: r.name, value: r.value, already: r.already };
      } catch (e) { console.error('[reviews] could not check the review link:', e.message); }
      if (reviewFor) res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    }
    res.render('about', { testimonials, faqs, reviewFilter, studioPhotos, awards, timeline, videos, reviewFor, reviewThanks: req.query.thanks === '1' });
  }));

  // ---- Refer & Earn ----
  // The card (title, reward line, code with Copy, picture, Share Now) and how it works. A visitor who is not logged in sees
  // "Get my code"; a logged-in customer sees their own code and invite link. Amounts come from Admin > Referrals & Wallet and the
  // picture from the same page, so nothing here is typed in by hand.
  app.get('/refer', (req, res) => res.redirect(301, '/refer-and-earn'));

  app.get('/refer-and-earn', ah(async (req, res) => {
    const { rewardAmount, discountPercent } = await referral.getReferralSettings();
    const copy = refer.buildReferCopy({ rewardAmount, discountPercent });
    let customer = null;
    const stats = { invited: 0, rewarded: 0 };
    if (req.session && req.session.customerId) {
      customer = db.normalize(await db.findById('customers', req.session.customerId));
      if (customer) {
        customer = await referral.ensureReferralCode(customer);
        const mine = db.normalize(await db.find('referrals', { referrer_id: customer.id }, { created_at: -1 }));
        stats.invited = mine.length;
        stats.rewarded = mine.filter(r => r.status === 'rewarded').length;
      }
    }
    const share = customer ? refer.buildShare({ code: customer.referral_code, siteUrl: res.locals.siteUrl, siteName: res.locals.settings.site_name, discountPercent }) : null;
    res.render('refer', {
      customer, copy, share, stats,
      picture: refer.pictureOf(res.locals.settings),
      pageTitle: 'Refer & Earn',
      pageDescription: copy.line + ' Share your code and earn rewards at ' + (res.locals.settings.site_name || 'our studio') + '.'
    });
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
    if (isSpamBot(req)) return res.redirect('/about?thanks=1#leave-review'); // silently drop, no tell for bots
    const { name, message, rating, video_url, artwork_id, redirect_to, review } = req.body;
    // A review sent from the "Leave a review" button of a delivered order carries that order's signed code (services/review-link.js).
    // ONLY that signed code can earn the Verified tag for an order; no other field on the form is believed. A wrong or old code is
    // ignored (the review is saved as a normal one). An order that already has its review saves nothing more, and the customer
    // sees the same thank-you.
    let bought = null;
    if (review !== undefined) {
      try { bought = await reviewLink.resolve(review); }
      catch (e) { console.error('[reviews] could not check the review link:', e.message); }
    }
    const again = bought ? '/about?review=' + encodeURIComponent(bought.value) + '&thanks=1#leave-review' : '';
    if (bought && bought.already) return res.redirect(again);
    const photoUrl = await uploadImage(req.file, 'reviews');
    // Only accept a video link if we can actually turn it into an embeddable
    // player — a broken/unsupported link is worse than no video at all.
    const validVideoUrl = videoEmbedUrl(video_url) ? video_url.trim() : null;
    // A review submitted while logged in is tied to a real customer account,
    // so it's fair to mark it verified automatically. Anonymous submissions
    // still need a human to confirm before they earn the badge.
    const isVerifiedCustomer = !!(req.session && req.session.customerId);
    // The stars are 1 to 5 whatever the form says (a made-up number would break the Reviews pages that draw the stars).
    const stars = Math.min(5, Math.max(1, parseInt(rating) || 5));
    const doc = {
      name, message, rating: stars, approved: false,
      photo_url: photoUrl || null,
      video_url: validVideoUrl,
      verified: isVerifiedCustomer || !!bought,
      customer_id: (req.session && req.session.customerId) || null,
      artwork_id: artwork_id || null
    };
    // The order this review is for: shown to the artist when approving it. review_lock is what the database enforces (one review per order).
    if (bought) Object.assign(doc, { order_id: String(bought.order.id), order_code: bought.code, review_lock: String(bought.order.id) });
    try { await db.insertOne('testimonials', doc); }
    catch (e) {
      if (bought && reviewLink.isAlreadyReviewed(e)) return res.redirect(again);   // a double tap on Submit: the first one was saved
      throw e;
    }
    if (process.env.NOTIFY_EMAIL) {
      const s = res.locals.settings;
      const data = { name, message, rating: stars, site_name: s.site_name };
      mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: renderTemplate(s.tmpl_new_review_admin_subject, data), html: renderTemplate(s.tmpl_new_review_admin_body, data).replace(/\n/g, '<br>') });
    }
    if (bought) return res.redirect(again);
    // Back to the page the form was on, but only a same-site path - never off-domain ("//other.site" and "/\\other.site" count as off-domain).
    const back = typeof redirect_to === 'string' && /^\/(?![\/\\])/.test(redirect_to) ? redirect_to : '/about#leave-review';
    const at = back.indexOf('#');
    const path = at >= 0 ? back.slice(0, at) : back, anchor = at >= 0 ? back.slice(at) : '';
    res.redirect(path + (path.includes('?') ? '&' : '?') + 'thanks=1' + anchor);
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
  // The shipping policy: its fixed words, plus how many days delivery takes in each country group when the owner has set them (Admin > Delivery &
  // Extra Charges). A policy page must always open, so a delivery time that cannot be read is only left out.
  app.get('/shipping-policy', ah(async (req, res) => {
    let deliveryTimes = [];
    try { deliveryTimes = pricing.deliveryTimes(await pricing.getConfig()); } catch (e) { deliveryTimes = []; }
    res.render('shipping-policy', { deliveryTimes });
  }));
  app.get('/refund-policy', (req, res) => res.render('refund-policy'));
  app.get('/cancellation-policy', (req, res) => res.render('cancellation-policy'));
  app.get('/terms', (req, res) => res.render('terms'));};
