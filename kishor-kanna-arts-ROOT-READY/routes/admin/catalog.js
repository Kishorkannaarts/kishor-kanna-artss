// Admin: artworks, services, videos, taxonomy
const cloudinaryTransform = require('../../cloudinary-transform');
const db = require('../../db');
const pricing = require('../../services/pricing');
const audit = require('../../services/audit');
const priceList = require('../../services/price-list');   // the owner's own price list, switched on with one button
const priceCheck = require('../../services/price-check');   // Admin > Price check: do all pages show the same price? (only reads)
const videoPlaces = require('../../services/video-places');   // which pages show each video (How It Works / Home / Artist)
const { ah, csrfCheck, extractPrices, getAllServices, withGridPrices, memoryUpload, requireAdmin, uploadImage } = require('../../services/helpers');

module.exports = function registerAdminCatalogRoutes(app) {


  // ---- Artworks ----
  app.get('/admin/artworks', requireAdmin, ah(async (req, res) => {
    res.render('admin/artworks', { artworks: withGridPrices(db.normalize(await db.find('artworks', {}, { created_at: -1 })), await getAllServices(), { keepOriginals: true }) });   // the owner sees the truth (an old original stays marked as one)
  }));

  app.get('/admin/artworks/new', requireAdmin, (req, res) => res.render('admin/artwork-form', { artwork: null, ai: null }));

  app.get('/admin/artworks/:id/edit', requireAdmin, ah(async (req, res) => {
    const artwork = db.normalize(await db.findById('artworks', req.params.id));
    if (!artwork) return res.redirect('/admin/artworks');
    res.render('admin/artwork-form', { artwork, ai: req.query.ai || null });
  }));

  // AI image tools (Cloudinary add-ons) — background removal for artwork
  // photos, and AI upscale for blurry reference photos. Both replace the
  // artwork's live image with the transformed result and keep the very first
  // original around (image_original) so it can be reverted.
  app.post('/admin/artworks/:id/remove-bg', requireAdmin, ah(async (req, res) => {
    const artwork = await db.findById('artworks', req.params.id);
    if (!artwork || !artwork.image) return res.redirect('/admin/artworks');
    try {
      const newUrl = await cloudinaryTransform.removeBackground(artwork.image, 'artworks');
      await db.updateById('artworks', req.params.id, {
        image: newUrl,
        image_original: artwork.image_original || artwork.image
      });
      res.redirect(`/admin/artworks/${req.params.id}/edit?ai=bg_ok`);
    } catch (err) {
      console.error('[cloudinary-transform] background removal failed:', err.message);
      res.redirect(`/admin/artworks/${req.params.id}/edit?ai=bg_error`);
    }
  }));

  app.post('/admin/artworks/:id/upscale', requireAdmin, ah(async (req, res) => {
    const artwork = await db.findById('artworks', req.params.id);
    if (!artwork || !artwork.image) return res.redirect('/admin/artworks');
    try {
      const newUrl = await cloudinaryTransform.upscaleImage(artwork.image, 'artworks');
      await db.updateById('artworks', req.params.id, {
        image: newUrl,
        image_original: artwork.image_original || artwork.image
      });
      res.redirect(`/admin/artworks/${req.params.id}/edit?ai=upscale_ok`);
    } catch (err) {
      console.error('[cloudinary-transform] upscale failed:', err.message);
      res.redirect(`/admin/artworks/${req.params.id}/edit?ai=upscale_error`);
    }
  }));

  app.post('/admin/artworks/:id/revert-image', requireAdmin, ah(async (req, res) => {
    const artwork = await db.findById('artworks', req.params.id);
    if (!artwork || !artwork.image_original) return res.redirect('/admin/artworks');
    await db.updateById('artworks', req.params.id, { image: artwork.image_original });
    res.redirect(`/admin/artworks/${req.params.id}/edit?ai=revert_ok`);
  }));

  // Per-size photos: the form has one optional file input per size (size_image_0, size_image_1, ...).
  const MAX_SIZE_PHOTOS = 12;
  const artworkUpload = memoryUpload.fields([{ name: 'image', maxCount: 1 }, { name: 'before_image', maxCount: 1 }, { name: 'gallery', maxCount: 8 }]
    .concat(Array.from({ length: MAX_SIZE_PHOTOS }, (_, i) => ({ name: 'size_image_' + i, maxCount: 1 }))));
  app.post('/admin/artworks/save', requireAdmin, artworkUpload, csrfCheck, ah(async (req, res) => {
    const { id, title, category, description, story, size, featured, materials, estimated_creation_time } = req.body;
    const artwork_mode = req.body.artwork_mode === 'original' ? 'original' : 'commission';
    // Commission prices live only in Pricing (art type x size). Only one-of-a-kind originals carry their own price.
    const price = artwork_mode === 'original' ? req.body.price : '';
    const sold = !!req.body.sold;
    const imageFile = req.files && req.files.image && req.files.image[0];
    const beforeFile = req.files && req.files.before_image && req.files.before_image[0];
    const uploadedUrl = await uploadImage(imageFile, 'artworks');
    const uploadedBeforeUrl = await uploadImage(beforeFile, 'artworks');
    const featuredVal = !!featured;

    // [P1] Multi-photo gallery. Existing image/before_image stay untouched; gallery_images is additive.
    const KINDS = ['detail', 'texture', 'framed', 'scale', 'other'];
    const kind = KINDS.includes(req.body.gallery_kind) ? req.body.gallery_kind : 'detail';
    const alts = String(req.body.gallery_alts || '').split(/\r?\n/).map(x => x.trim().slice(0, 160));
    const prev = id ? await db.findById('artworks', id) : null;
    let gallery = Array.isArray(prev && prev.gallery_images) ? prev.gallery_images.slice() : [];
    const removeIdx = [].concat(req.body.gallery_remove || []).map(n => parseInt(n, 10));
    gallery = gallery.filter((g, i) => !removeIdx.includes(i)); // removing from the list never deletes the cover or a shared asset
    const newFiles = (req.files && req.files.gallery) || [];
    for (let i = 0; i < newFiles.length && gallery.length < 10; i++) {
      const url = await uploadImage(newFiles[i], 'artworks');
      if (url) gallery.push({ url, alt: alts[i] || `${title} - ${kind} view`, kind, caption: '' });
    }

    // Photo per size: merge new uploads / removals into the artwork's size_images ({ "A1": url, ... })
    const sizeImages = Object.assign({}, (prev && prev.size_images) || {});
    for (let i = 0; i < MAX_SIZE_PHOTOS; i++) {
      const szName = String(req.body['size_image_name_' + i] || '').trim().slice(0, 40);
      if (!szName) continue;
      if (req.body['size_image_remove_' + i]) { delete sizeImages[szName]; continue; }
      const f = req.files && req.files['size_image_' + i] && req.files['size_image_' + i][0];
      const url = await uploadImage(f, 'artworks');
      if (url) sizeImages[szName] = url;
    }

    if (id) {
      const existing = await db.findById('artworks', id);
      const image = uploadedUrl || (existing ? existing.image : null);
      const before_image = uploadedBeforeUrl || (existing ? existing.before_image : null);
      await db.updateById('artworks', id, { title, category, description, story, size, price, image, before_image, featured: featuredVal, materials, estimated_creation_time, artwork_mode, sold, gallery_images: gallery, size_images: sizeImages });
    } else {
      await db.insertOne('artworks', { title, category, description, story, size, price, image: uploadedUrl, before_image: uploadedBeforeUrl || null, featured: featuredVal, materials, estimated_creation_time, artwork_mode, sold, gallery_images: gallery, size_images: sizeImages });
    }
    audit.log(req, id ? 'artwork.update' : 'artwork.create', 'artwork', id || null, { title, price, artwork_mode });
    res.redirect('/admin/artworks');
  }));

  app.post('/admin/artworks/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('artworks', req.params.id);
    audit.log(req, 'artwork.delete', 'artwork', req.params.id);
    res.redirect('/admin/artworks');
  }));

  // ---- Services ----
  app.get('/admin/services', requireAdmin, ah(async (req, res) => {
    const artTypes = await db.getArtTypes();
    const cfg = await pricing.getConfig();
    res.render('admin/services', { services: await getAllServices(), artTypes, saved: req.query.saved === '1', included: !!cfg.frame.included, frameCfg: cfg.frame, noteLines: priceList.noteLines });
  }));

  // One grid for every art type x size. Creates the service for an art type if it
  // doesn't exist yet, so the shop and order form can always find the price.
  app.post('/admin/services/prices', requireAdmin, csrfCheck, ah(async (req, res) => {
    const [artTypes, sizes, services] = await Promise.all([db.getArtTypes(), db.getSizes(), getAllServices()]);
    const key = (v) => String(v || '').trim().toLowerCase();
    for (let i = 0; i < artTypes.length; i++) {
      const title = artTypes[i];
      const prices = {};
      sizes.forEach((sz, j) => {
        const v = String(req.body['pr_' + i + '_' + j] || '').replace(/[^0-9.]/g, '');
        if (v) prices[sz] = v;
      });
      const existing = services.find(sv => key(sv.title) === key(title));
      if (existing && !existing.virtual) {
        for (const sid of (existing.duplicate_ids || [existing.id])) {
          await db.updateById('services', sid, { prices, price_a5: '', price_a4: '', price_a3: '', price_a2: '', price_custom: '' });
        }
      } else if (Object.keys(prices).length) {
        await db.insertOne('services', { title, description: '', image: null, prices });
      }
    }
    res.redirect('/admin/services?saved=1');
  }));

  // The price of 2, 3 and 4 people for each art type and size (the same kind of price as the one in the grid above).
  // Only a number typed in a box is saved; an empty box means that many people cannot be ordered in that size.
  app.post('/admin/services/people-prices', requireAdmin, csrfCheck, ah(async (req, res) => {
    const [artTypes, sizes, services] = await Promise.all([db.getArtTypes(), db.getSizes(), getAllServices()]);
    const key = (v) => String(v || '').trim().toLowerCase();
    for (let i = 0; i < artTypes.length; i++) {
      const table = {};
      sizes.forEach((sz, j) => {
        ['2', '3', '4'].forEach((n) => {
          const v = parseFloat(String(req.body['pp_' + i + '_' + j + '_' + n] || '').replace(/[^0-9.]/g, ''));
          if (isFinite(v) && v > 0) { (table[sz] = table[sz] || {})[n] = Math.round(v); }
        });
      });
      const existing = services.find(sv => key(sv.title) === key(artTypes[i]));
      if (existing) {
        for (const sid of (existing.duplicate_ids || [existing.id])) await db.updateById('services', sid, { people_prices: table });
      } else if (Object.keys(table).length) {
        await db.insertOne('services', { title: artTypes[i], description: '', image: null, prices: {}, people_prices: table });
      }
    }
    audit.log(req, 'services.people_prices', 'services', null, {});
    res.redirect('/admin/services?saved=1');
  }));

  // For each art type: the note customers read about it (what is included, delivery, clinic timings) and the "from" price shown when the style is
  // quoted instead of priced (Acrylic, Canvas).
  app.post('/admin/services/details', requireAdmin, csrfCheck, ah(async (req, res) => {
    const [artTypes, services] = await Promise.all([db.getArtTypes(), getAllServices()]);
    const key = (v) => String(v || '').trim().toLowerCase();
    for (let i = 0; i < artTypes.length; i++) {
      const fromNum = parseFloat(String(req.body['from_' + i] || '').replace(/[^0-9.]/g, ''));
      const fields = { style_note: priceList.cleanNote(req.body['note_' + i]), from_price: isFinite(fromNum) && fromNum > 0 ? Math.round(fromNum) : '' };
      const existing = services.find(sv => key(sv.title) === key(artTypes[i]));
      if (existing) {
        for (const sid of (existing.duplicate_ids || [existing.id])) await db.updateById('services', sid, fields);
      } else if (fields.style_note || fields.from_price) {
        await db.insertOne('services', Object.assign({ title: artTypes[i], description: '', image: null, prices: {} }, fields));
      }
    }
    audit.log(req, 'services.details', 'services', null, {});
    res.redirect('/admin/services?saved=1');
  }));

  // ---- Your own price list: look at it, switch it on with one button, or go back to the old prices ----
  app.get('/admin/price-list', requireAdmin, ah(async (req, res) => {
    const [artTypes, sizes, services, cfg, settings] = await Promise.all([db.getArtTypes(), db.getSizes(), getAllServices(), pricing.getConfig(), db.getAllSettings()]);
    res.render('admin/price-list', {
      plan: priceList.plan({ artTypes, sizes, services, cfg }), state: priceList.status(settings), included: !!cfg.frame.included,
      done: ['applied', 'undone', 'nothing'].indexOf(req.query.done) !== -1 ? req.query.done : ''
    });
  }));

  app.post('/admin/price-list/apply', requireAdmin, csrfCheck, ah(async (req, res) => {
    const [artTypes, sizes] = await Promise.all([db.getArtTypes(), db.getSizes()]);
    const result = await priceList.apply({ db, pricing, getServices: getAllServices, artTypes, sizes });
    audit.log(req, 'pricelist.apply', 'settings', null, result);
    res.redirect('/admin/price-list?done=applied');
  }));

  app.post('/admin/price-list/undo', requireAdmin, csrfCheck, ah(async (req, res) => {
    const ok = await priceList.undo({ db });
    audit.log(req, 'pricelist.undo', 'settings', null, { ok });
    res.redirect('/admin/price-list?done=' + (ok ? 'undone' : 'nothing'));
  }));

  // ---- Price check: does every page show the same price? Only reads; nothing is changed here. ----
  app.get('/admin/price-check', requireAdmin, ah(async (req, res) => {
    const [raw, services, artTypes, sizes, cfg, settings, artworks, cards, faqs, posts, offers, blocks] = await Promise.all([
      db.find('services', {}, { created_at: -1 }), getAllServices(), db.getArtTypes(), db.getSizes(), pricing.getConfig(), db.getAllSettings(),
      db.find('artworks', {}), db.find('category_cards', {}), db.find('faqs', {}), db.find('posts', {}), db.find('offers', {}), db.find('blocks', {})
    ]);
    const rows = (list) => db.normalize(list || []);
    const cardRows = rows(cards);
    res.render('admin/price-check', {
      result: priceCheck.check({
        raw: rows(raw), services, artTypes, sizes, cfg, artworks: rows(artworks), cards: cardRows,
        texts: priceCheck.collectTexts({ faqs: rows(faqs), posts: rows(posts), offers: rows(offers), blocks: rows(blocks), cards: cardRows, services, settings })
      })
    });
  }));

  app.post('/admin/services/save', requireAdmin, memoryUpload.single('image'), csrfCheck, ah(async (req, res) => {
    const { id, title, description } = req.body;
    const prices = extractPrices(req.body);
    const uploadedUrl = await uploadImage(req.file, 'services');
    const key = (v) => String(v || '').trim().toLowerCase();
    // A style that is already in the list is updated, never saved a second time: two copies of one style are how one size can end up with two prices.
    const same = (!id && key(title)) ? (await getAllServices()).find(sv => key(sv.title) === key(title)) : null;
    if (id) {
      const existing = await db.findById('services', id);
      const image = uploadedUrl || (existing ? existing.image : null);
      await db.updateById('services', id, { title, description, image, prices });
    } else if (same) {
      const typed = {};
      Object.keys(prices || {}).forEach(sz => { const v = String(prices[sz] == null ? '' : prices[sz]).replace(/[^0-9.]/g, ''); if (v) typed[sz] = v; });
      const fields = { prices: Object.assign({}, same.prices, typed), price_a5: '', price_a4: '', price_a3: '', price_a2: '', price_custom: '' };   // a size left empty keeps the price it has
      if (description) fields.description = description;
      if (uploadedUrl) fields.image = uploadedUrl;
      for (const sid of (same.duplicate_ids || [same.id])) await db.updateById('services', sid, fields);
    } else {
      await db.insertOne('services', { title, description, image: uploadedUrl, prices });
    }
    res.redirect('/admin/services');
  }));

  app.post('/admin/services/:id/delete', requireAdmin, ah(async (req, res) => {
    const all = await getAllServices();
    const hit = all.find(sv => sv.id === req.params.id || (sv.duplicate_ids || []).includes(req.params.id));
    const ids = hit ? hit.duplicate_ids : [req.params.id];
    for (const sid of ids) await db.deleteById('services', sid);
    res.redirect('/admin/services');
  }));

  // ---- Delivery & Extra Charges: frame, people, custom/express fees, worldwide delivery ----
  app.get('/admin/extra-charges', requireAdmin, ah(async (req, res) => {
    const cfg = await pricing.getConfig();
    const [artTypes, sizes, services] = await Promise.all([db.getArtTypes(), db.getSizes(), getAllServices()]);
    const assigned = new Set();
    cfg.zones.forEach(z => z.countries.forEach(c => assigned.add(c)));
    res.render('admin/extra-charges', {
      cfg, saved: req.query.saved === '1', sizeList: sizes,
      unassignedCount: pricing.COUNTRIES.filter(c => !assigned.has(c)).length,
      unpriced: pricing.unpricedArtTypes(artTypes, sizes, services)
    });
  }));

  app.post('/admin/extra-charges/save', requireAdmin, csrfCheck, ah(async (req, res) => {
    const b = req.body;
    // Zones arrive as parallel arrays: zone_name[], zone_charge[], zone_countries[], zone_min_days[], zone_max_days[] (every card sends all five, so they line up)
    const arr = v => (Array.isArray(v) ? v : (v === undefined ? [] : [v]));
    const names = arr(b.zone_name), charges = arr(b.zone_charge), countries = arr(b.zone_countries), minDays = arr(b.zone_min_days), maxDays = arr(b.zone_max_days);
    const zones = names.map((name, i) => ({ name, charge: charges[i], countries: countries[i], minDays: minDays[i], maxDays: maxDays[i] })).filter(z => String(z.name || '').trim());
    // The frame price for each size has its own box (frame_size_0, frame_size_1 ...), named by the size list on the same page. Whether the prices in the price
    // list include the frame is not a box on this page: only the price-list button changes it, so a normal save here can never change what the prices mean.
    const [sizeList, current] = await Promise.all([db.getSizes(), pricing.getConfig()]);
    const bySize = {};
    sizeList.forEach((sz, i) => { bySize[sz] = b['frame_size_' + i]; });
    await pricing.saveConfig({
      frame: { enabled: b.frame_enabled === '1', price: b.frame_price, prices: bySize, included: current.frame.included },
      subjects: { '1': 1, '2': b.subjects_2, '3': b.subjects_3 },
      customFee: b.custom_fee,
      expressFee: b.express_fee,
      zones,
      rest: { name: b.rest_name, charge: b.rest_charge, minDays: b.rest_min_days, maxDays: b.rest_max_days }
    });
    res.redirect('/admin/extra-charges?saved=1');
  }));

  // ---- Videos ----
  // Each video has three tick-boxes: the pages that show it (the How It Works page, the home page, the Artist page).
  // A video saved before the boxes existed shows everywhere until the boxes are saved for it (services/video-places.js).
  app.get('/admin/videos', requireAdmin, ah(async (req, res) => {
    const videos = db.normalize(await db.find('videos', {}, { created_at: -1 })).map(v => ({ ...v, places: videoPlaces.placesOf(v) }));
    res.render('admin/videos', { videos, counts: videoPlaces.counts(videos), places: videoPlaces.PLACES, labels: videoPlaces.LABELS, saved: req.query.saved === '1', problem: req.query.problem === '1' });
  }));

  app.post('/admin/videos/save', requireAdmin, ah(async (req, res) => {
    const title = String(req.body.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const url = String(req.body.video_url || '').trim();
    if (!title || url.length > 500 || !/^https?:\/\/\S+$/i.test(url)) return res.redirect('/admin/videos?problem=1');   // a title and a full link (not cut short, so never a broken one) are needed
    // The boxes ticked on the form (none ticked = hidden for now). A form that did not send the boxes at all (an old page left open) puts the video on the How It Works page.
    const show_on = req.body.places_sent ? videoPlaces.clean(req.body.show_on) : ['how'];
    await db.insertOne('videos', { title, video_url: url, show_on });
    res.redirect('/admin/videos?saved=1');
  }));

  app.post('/admin/videos/:id/places', requireAdmin, ah(async (req, res) => {
    await db.updateById('videos', req.params.id, { show_on: videoPlaces.clean(req.body.show_on) });
    res.redirect('/admin/videos?saved=1');
  }));

  app.post('/admin/videos/:id/delete', requireAdmin, ah(async (req, res) => {
    await db.deleteById('videos', req.params.id);
    res.redirect('/admin/videos');
  }));

  // ---- Art Types & Sizes (drives Portfolio categories, the Artwork form,
  //      Services pricing, and the Order form) ----
  app.get('/admin/taxonomy', requireAdmin, ah(async (req, res) => {
    const artTypesList = await db.getArtTypes();
    const sizesList = await db.getSizes();
    const categoryCardsList = db.normalize(await db.find('category_cards', {}));
    const categoryCardMap = {};
    categoryCardsList.forEach(function (c) { categoryCardMap[c.art_type] = c; });
    res.render('admin/taxonomy', { artTypesList, sizesList, categoryCardMap });
  }));

  // Homepage "Choose Your Perfect Art Style" cards — one admin-editable record
  // per art type (image, description, button). Lives on the
  // same Taxonomy page since it's keyed off the same art-type list.
  app.post('/admin/taxonomy/category-card/save', requireAdmin, memoryUpload.single('image'), csrfCheck, ah(async (req, res) => {
    const art_type = (req.body.art_type || '').trim();
    if (!art_type) return res.redirect('/admin/taxonomy');
    const description = req.body.description || '';
    const starting_price = '';   // no longer typed: the card's "From" price is the cheapest price in the price list (services/price-guide.js), so it can never disagree with it
    const button_text = req.body.button_text || '';
    const button_link = req.body.button_link || '';
    const uploadedUrl = await uploadImage(req.file, 'category-cards');
    const existing = db.normalize(await db.findOne('category_cards', { art_type }));
    const image = uploadedUrl || (existing ? existing.image : null);
    const data = { art_type, image, description, starting_price, button_text, button_link };
    if (existing) {
      await db.updateById('category_cards', existing.id, data);
    } else {
      await db.insertOne('category_cards', data);
    }
    res.redirect('/admin/taxonomy');
  }));

  app.post('/admin/taxonomy/art-types/add', requireAdmin, ah(async (req, res) => {
    const list = await db.getArtTypes();
    const val = (req.body.name || '').trim();
    if (val && !list.includes(val)) list.push(val);
    await db.saveArtTypes(list);
    res.redirect('/admin/taxonomy');
  }));

  app.post('/admin/taxonomy/art-types/delete', requireAdmin, ah(async (req, res) => {
    const list = (await db.getArtTypes()).filter(v => v !== req.body.value);
    await db.saveArtTypes(list);
    res.redirect('/admin/taxonomy');
  }));

  app.post('/admin/taxonomy/sizes/add', requireAdmin, ah(async (req, res) => {
    const list = await db.getSizes();
    const val = (req.body.name || '').trim();
    if (val && !list.includes(val)) list.push(val);
    await db.saveSizes(list);
    res.redirect('/admin/taxonomy');
  }));

  app.post('/admin/taxonomy/sizes/delete', requireAdmin, ah(async (req, res) => {
    const list = (await db.getSizes()).filter(v => v !== req.body.value);
    await db.saveSizes(list);
    res.redirect('/admin/taxonomy');
  }));};
