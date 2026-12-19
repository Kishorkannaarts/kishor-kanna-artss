// Customer photos are PRIVATE.
//
// What this covers: the photo a customer sends with an order or a price request (and the extra photos), and the photos the shop adds to
// an order (the progress photo, the finished artwork and the packed parcel). Pictures that are MEANT to be public (portfolio, shop,
// reviews, gallery) are not touched and keep working as before.
//
// How it works:
//   1. A private photo is uploaded to Cloudinary with delivery type "authenticated". Its plain address does not work for anybody:
//      pasting it into a browser, or finding it in a page's source, shows nothing.
//   2. What the database keeps is that plain address (it looks like https://res.cloudinary.com/<cloud>/image/authenticated/v123/....jpg),
//      so nothing else in the shop has to change how it stores or compares a photo.
//   3. A page that is allowed to show the photo turns the plain address into a SIGNED address at the moment the page is made
//      (sign() below, used by the cld() and photoUrl() helpers every page has). Only the website, which alone knows the Cloudinary
//      secret, can make that address. The pages that carry them are never kept by the browser (Cache-Control: no-store) and do not tell
//      other websites where they came from (Referrer-Policy: no-referrer).
//   4. A photo that was stored in the old public way (before this change) is left exactly as it is: sign() does nothing to it.
//   5. remove() deletes the picture from Cloudinary (the "delete my photos" request, once the owner approves it).
//
// A signed address works for as long as the picture exists (Cloudinary only lets an address expire on its paid plans), so the safety
// is that the address is only ever put on a page the viewer was allowed to open.
'use strict';

const cloudinary = require('cloudinary').v2;
const { looksLikeImage } = require('./pure');

const FOLDER = 'kishor-kanna-arts/private';
const UPLOAD_TRANSFORM = [{ width: 4000, height: 4000, crop: 'limit' }, { flags: 'strip_profile' }];

// The photo fields of an order that hold ONE picture, and the one that holds a list of them.
const PHOTO_FIELDS = ['reference_image', 'progress_image', 'final_artwork_image', 'packed_photo'];
const LIST_FIELD = 'extra_reference_images';

// A plain private address: https://res.cloudinary.com/<cloud>/image/authenticated/v<version>/<public id>.<format>
// (an address that already carries a signature, "s--xxxxxxxx--", is not one of ours and is never touched)
const PRIVATE_RE = /^https:\/\/res\.cloudinary\.com\/([A-Za-z0-9_-]+)\/image\/authenticated\/(?:v(\d+)\/)?(?!s--)([^?#\s]+?)(?:\.([A-Za-z0-9]{2,5}))?$/;
// An old public address: https://res.cloudinary.com/<cloud>/image/upload/v<version>/<public id>.<format>
const PUBLIC_RE = /^https:\/\/res\.cloudinary\.com\/([A-Za-z0-9_-]+)\/image\/upload\/(?:v(\d+)\/)?([^?#\s]+?)(?:\.([A-Za-z0-9]{2,5}))?$/;
// What a view may ask for besides the picture itself: a size, written as Cloudinary letters ("c_limit,w_1400"). Nothing else gets through
// (no "/", which is how Cloudinary chains one transformation after another).
const SAFE_TRANSFORM = /^[A-Za-z0-9_.,:-]{0,160}$/;

const configured = () => !!process.env.CLOUDINARY_CLOUD_NAME;
const isPrivate = (url) => typeof url === 'string' && PRIVATE_RE.test(url);

// A picture is saved. Returns the address to keep in the database, or null when there is nothing to save
// (no file, or picture storage is not set up). A file that is not a picture throws INVALID_FILE_TYPE, like every other upload.
// If Cloudinary refuses the upload the error goes up to the page, exactly like the public uploads: a photo is never quietly saved in the open instead.
async function upload(src, folder) {
  const r = await cloudinary.uploader.upload(src, { folder: FOLDER + '/' + folder, type: 'authenticated', resource_type: 'image', transformation: UPLOAD_TRANSFORM });
  if (r && r.type && r.type !== 'authenticated') console.error('[photo-vault] Cloudinary kept a customer photo PUBLIC (type "' + r.type + '"). Check the Cloudinary settings.');
  let url = r && r.secure_url;
  // The address Cloudinary sent back is the plain private one. If it ever comes in another shape, it is built from the parts.
  if (r && r.type === 'authenticated' && !isPrivate(url) && r.public_id && r.version && r.format && process.env.CLOUDINARY_CLOUD_NAME) {
    url = 'https://res.cloudinary.com/' + process.env.CLOUDINARY_CLOUD_NAME + '/image/authenticated/v' + r.version + '/' + r.public_id + '.' + r.format;
  }
  return url || null;
}

async function store(file, folder) {
  if (!file) return null;
  if (!looksLikeImage(file.buffer)) throw new Error('INVALID_FILE_TYPE');
  if (!configured()) { console.log('[uploads] Cloudinary not configured - image not saved. See README.'); return null; }
  return upload('data:' + file.mimetype + ';base64,' + file.buffer.toString('base64'), folder);
}

// The order form sends the photo as ready-made base64 (the phone's own file handle can go stale): same as store().
async function storeDataUri(dataUri, folder) {
  if (!dataUri || !String(dataUri).startsWith('data:image/')) return null;
  if (!configured()) { console.log('[uploads] Cloudinary not configured - image not saved. See README.'); return null; }
  return upload(dataUri, folder);
}

// The address a page may show. `transformation` is the size (and quality) to ask Cloudinary for, in Cloudinary letters, or '' for the picture as it was
// uploaded. Anything that is not a plain private address comes back unchanged.
function sign(url, transformation) {
  const m = typeof url === 'string' ? PRIVATE_RE.exec(url) : null;
  if (!m) return url;
  const opts = { type: 'authenticated', resource_type: 'image', sign_url: true, secure: true };
  if (m[2]) opts.version = m[2];
  const t = typeof transformation === 'string' && SAFE_TRANSFORM.test(transformation) ? transformation : '';
  if (t) opts.raw_transformation = t;
  else if (m[4]) opts.format = m[4];
  return cloudinary.url(m[3], opts);
}

// Where a picture lives at Cloudinary (to delete it): { publicId, type } for a private picture or an old public one, otherwise null.
function locate(url) {
  if (typeof url !== 'string') return null;
  let m = PRIVATE_RE.exec(url);
  if (m) return { publicId: m[3], type: 'authenticated' };
  m = PUBLIC_RE.exec(url);
  if (m) return { publicId: m[3], type: 'upload' };
  return null;
}

// Deletes a picture from Cloudinary. true = it is gone (or was never there), false = it could not be deleted (try again later).
async function remove(url) {
  const at = locate(url);
  if (!at) return true;                  // not a Cloudinary picture of ours: nothing to delete
  if (!configured()) return false;
  try {
    const r = await cloudinary.uploader.destroy(at.publicId, { type: at.type, resource_type: 'image', invalidate: true });
    return !r || r.result === 'ok' || r.result === 'not found' || r.result === undefined;
  } catch (e) {
    console.error('[photo-vault] could not delete a picture:', e && e.message);
    return false;
  }
}

// Every picture address an order holds (main photo, extra photos, progress, finished artwork, packed parcel), without empties or repeats.
function photosOf(order) {
  if (!order) return [];
  const list = [];
  PHOTO_FIELDS.forEach((f) => { if (typeof order[f] === 'string' && order[f]) list.push(order[f]); });
  (Array.isArray(order[LIST_FIELD]) ? order[LIST_FIELD] : []).forEach((u) => { if (typeof u === 'string' && u) list.push(u); });
  return Array.from(new Set(list));
}
const hasPhotos = (order) => photosOf(order).length > 0;

// Deletes every picture of an order from Cloudinary and says what to change in the database: only the pictures that really are gone are cleared,
// so a picture that could not be deleted (try again later) is still on the order and still shows.
// Returns { removed: [addresses], failed: [addresses], patch } - `patch` is what to save on the order.
async function removeAll(order) {
  const removed = [], failed = [];
  for (const url of photosOf(order)) { if (await remove(url)) removed.push(url); else failed.push(url); }
  const gone = new Set(removed);
  const patch = {};
  PHOTO_FIELDS.forEach((f) => { if (typeof order[f] === 'string' && gone.has(order[f])) patch[f] = null; });
  if (patch.packed_photo === null) patch.packed_photo_at = null;
  if (Array.isArray(order[LIST_FIELD]) && order[LIST_FIELD].some((u) => gone.has(u))) patch[LIST_FIELD] = order[LIST_FIELD].filter((u) => !gone.has(u));
  return { removed, failed, patch };
}

// Where a "delete my photos" request stands for an order: 'none' (no photo stored), 'can' (photos stored, nobody asked yet),
// 'requested' (the customer asked, the owner has not deleted them yet) or 'done' (deleted).
function deleteState(order) {
  if (!order) return { state: 'none' };
  if (!hasPhotos(order)) return order.photos_deleted_at ? { state: 'done', at: order.photos_deleted_at } : { state: 'none' };
  return order.photo_delete_requested_at ? { state: 'requested', at: order.photo_delete_requested_at } : { state: 'can' };
}

// A copy of an order for somebody who may NOT see its photos yet: no picture, no address of one.
function withoutPhotos(order) {
  if (!order) return order;
  const copy = Object.assign({}, order);
  PHOTO_FIELDS.forEach((f) => { if (f in copy) copy[f] = null; });
  if (LIST_FIELD in copy) copy[LIST_FIELD] = [];
  return copy;
}

// A copy of a Track Order "journey" without the customer's own pictures (the step list stays, the photos on it go). Pictures of the shop's
// own artworks (the piece the customer chose) are not private and stay.
function hideOwnPhotos(journey, order) {
  if (!journey || typeof journey !== 'object') return journey;
  const mine = new Set(photosOf(order));
  const own = (u) => typeof u === 'string' && mine.has(u);
  const copy = Object.assign({}, journey);
  if (copy.strip && typeof copy.strip === 'object') copy.strip = Object.assign({}, copy.strip, { photo: own(copy.strip.photo) ? null : copy.strip.photo });
  if (Array.isArray(copy.steps)) copy.steps = copy.steps.map((s) => (s && s.photo && own(s.photo.url) ? Object.assign({}, s, { photo: null }) : s));
  return copy;
}

// A copy of an order whose pictures can be opened (signed), for an export the customer asks for while logged in.
function withSignedPhotos(order) {
  if (!order) return order;
  const copy = Object.assign({}, order);
  PHOTO_FIELDS.forEach((f) => { if (typeof copy[f] === 'string') copy[f] = sign(copy[f]); });
  if (Array.isArray(copy[LIST_FIELD])) copy[LIST_FIELD] = copy[LIST_FIELD].map((u) => sign(u));
  return copy;
}

module.exports = {
  FOLDER, PHOTO_FIELDS, LIST_FIELD, PRIVATE_RE, PUBLIC_RE,
  configured, isPrivate, store, storeDataUri, sign, locate, remove, removeAll, photosOf, hasPhotos, deleteState, withoutPhotos, hideOwnPhotos, withSignedPhotos
};
