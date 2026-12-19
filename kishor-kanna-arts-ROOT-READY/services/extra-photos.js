// More reference photos on one order (up to 3 besides the main photo).
//
// Pure (no database, no network). The order form compresses every extra photo in the browser and sends each as a ready-made copy
// (a "data:image/jpeg;base64,..." text), the same way it sends the main photo's backup copy. Nothing is sent as a file, so a file the
// browser can no longer read (some Android phones) can never make the whole order fail.
//
// pick(body.extra_image_data) -> { photos: [text, ...], dropped: n }
//   photos  - the usable copies, in the order sent, at most MAX_EXTRA, the same picture never twice
//   dropped - how many the customer meant to send that cannot be used (not a picture, damaged, a fourth one); the shop is told in the order notes
// A form field that repeats comes as a list, a single one as plain text; both work. Empty boxes and things that are not text are ignored.
'use strict';

const MAX_EXTRA = 3;
const MAX_LENGTH = 20 * 1024 * 1024;   // the same ceiling as the form's field size in services/helpers.js
// A picture of any common kind (not SVG: that is a document, not a photo), written as base64.
const PICTURE = /^data:image\/(?!svg)[a-z0-9.+-]{2,20};base64,[A-Za-z0-9+/]+={0,2}$/i;

function pick(raw) {
  const list = raw === undefined || raw === null ? [] : [].concat(raw);
  const photos = [];
  let dropped = 0;
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;     // an empty box, or something a form cannot send
    const text = item.trim();
    if (text.length > MAX_LENGTH || !PICTURE.test(text)) { dropped += 1; continue; }
    if (photos.includes(text)) continue;                         // the same picture added twice is one picture
    if (photos.length >= MAX_EXTRA) { dropped += 1; continue; }
    photos.push(text);
  }
  return { photos, dropped };
}

// The sentence for the order notes when some of the photos could not be saved, or '' when everything arrived.
function lostNote(saved, lost) {
  const s = Math.max(0, Math.floor(Number(saved) || 0)), l = Math.max(0, Math.floor(Number(lost) || 0));
  if (!l) return '';
  return 'MORE PHOTOS: the customer sent ' + (s + l) + ' extra, only ' + s + ' could be saved. Please ask for the rest';
}

module.exports = { MAX_EXTRA, MAX_LENGTH, pick, lostNote };
