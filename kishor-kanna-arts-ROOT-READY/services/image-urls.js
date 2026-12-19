// The two helpers every page has for showing a picture (server.js hands them to every view as cld() and photoUrl()).
//
//   cld(url, resize)      the address for an <img>: Cloudinary's automatic format and quality, plus an optional resize ("c_limit,w_800").
//                         A customer's private photo gets a SIGNED address made just now (services/photo-vault.js); a picture that is not on
//                         Cloudinary (for example a placeholder) comes back unchanged, so it can wrap every <img src>.
//   photoUrl(url, resize) the address for a LINK that opens a photo itself (the admin pages, "open the full-size photo"): the picture as it was
//                         uploaded, or in the size asked for. A photo that is not private comes back unchanged.
'use strict';

const photoVault = require('./photo-vault');

function cld(url, resize) {
  if (photoVault.isPrivate(url)) return photoVault.sign(url, resize ? `f_auto,q_auto,${resize}` : 'f_auto,q_auto');
  if (!url || url.indexOf('res.cloudinary.com') === -1 || url.indexOf('/upload/') === -1) return url;
  const transform = resize ? `f_auto,q_auto,${resize}` : 'f_auto,q_auto';
  return url.replace('/upload/', `/upload/${transform}/`);
}

function photoUrl(url, resize) {
  return photoVault.isPrivate(url) ? photoVault.sign(url, resize || '') : url;
}

module.exports = { cld, photoUrl };
