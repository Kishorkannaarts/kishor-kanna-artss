// Payment screenshots are PRIVATE. They are uploaded with Cloudinary type "authenticated", so the raw URL does not
// work for anyone; only a short-lived signed link, generated for a logged-in admin, can open them.
const cloudinary = require('cloudinary').v2;
const { looksLikeImage } = require('./pure');

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'];

function validateScreenshot(file) {
  if (!file || !file.buffer || !file.buffer.length) return 'Please attach your payment screenshot.';
  if (file.buffer.length > MAX_BYTES) return 'The screenshot is too large. Please upload an image under 5 MB.';
  if (ALLOWED_MIME.indexOf(file.mimetype) === -1 || !looksLikeImage(file.buffer)) return 'The screenshot must be a JPG, PNG or WebP image.';
  return null;
}

// Returns the Cloudinary public_id (NOT a public URL). Throws if Cloudinary is not configured.
async function uploadPaymentScreenshot(file) {
  if (!process.env.CLOUDINARY_CLOUD_NAME) throw new Error('STORAGE_NOT_CONFIGURED');
  const dataURI = `data:${file.mimetype};base64,${file.buffer.toString('base64')}`;
  const r = await cloudinary.uploader.upload(dataURI, {
    folder: 'kishor-kanna-arts/payment-screenshots', type: 'authenticated', resource_type: 'image',
    transformation: [{ width: 3000, height: 3000, crop: 'limit' }, { flags: 'strip_profile' }]
  });
  return r.public_id;
}

// Signed link valid for 10 minutes. Call only from admin-protected routes.
function signedScreenshotUrl(publicId) {
  if (!publicId) return '';
  return cloudinary.url(publicId, { type: 'authenticated', sign_url: true, secure: true, resource_type: 'image',
    expires_at: Math.floor(Date.now() / 1000) + 600 });
}

// Best-effort removal of an uploaded screenshot that was never attached to a payment (e.g. duplicate UTR).
async function deletePaymentScreenshot(publicId) {
  try { if (publicId) await cloudinary.uploader.destroy(publicId, { type: 'authenticated', resource_type: 'image' }); }
  catch (e) { console.error('[pay] could not delete orphan screenshot:', e.message); }
}

module.exports = { deletePaymentScreenshot, validateScreenshot, uploadPaymentScreenshot, signedScreenshotUrl, MAX_BYTES };
