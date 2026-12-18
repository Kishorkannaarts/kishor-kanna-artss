// Where each video is shown on the website.
//
// Admin > Videos has three tick-boxes for every video:
//   how    = the How It Works page (/how-it-works), a standing grid of videos like the Portfolio page
//   home   = the home page ("Watch the Art Come Alive", the sliding row)
//   artist = the About / Meet the Artist page ("Watch Us Work")
//
// A video saved BEFORE the tick-boxes existed has no `show_on`. It keeps showing on the Home and Artist pages exactly as it did, and it is
// also on the How It Works page until the artist unticks it there, so the new page is never empty on the day it opens.
// A video with every box unticked (`show_on: []`) is hidden everywhere (kept, not deleted).
// It is plain code with no database, so the home page, the About page, the How It Works page and the admin page all read the same answer.
'use strict';

const PLACES = ['how', 'home', 'artist'];
const LABELS = { how: 'How It Works page', home: 'Home page', artist: 'Artist page' };
const HOME_LIMIT = 12;      // the home row shows at most this many
const ARTIST_LIMIT = 6;     // the About page shows at most this many
const HOW_LIMIT = 12;       // the How It Works page shows at most this many

// What a form (or anything else) sent -> the valid places, in a fixed order, each once. Nothing valid gives an empty list.
// A form sends one tick as plain text and several as a list; only the exact words in PLACES count (anything else is ignored).
function clean(input) {
  const list = Array.isArray(input) ? input : [input];
  return PLACES.filter((p) => list.includes(p));
}

// The places one video is shown on. A video without a saved choice (an older one) is on all three. Not a video at all: nowhere.
function placesOf(video) {
  if (!video || typeof video !== 'object') return [];
  return Array.isArray(video.show_on) ? clean(video.show_on) : PLACES.slice();
}

const isShownOn = (video, place) => placesOf(video).includes(place);

// The videos (in the order given) that are shown on `place`, at most `limit` of them (all of them when no limit is given).
function forPlace(videos, place, limit) {
  const list = (Array.isArray(videos) ? videos : []).filter((v) => isShownOn(v, place));
  return limit > 0 ? list.slice(0, limit) : list;
}

// How many videos are on each place (for the admin page).
function counts(videos) {
  const out = {};
  PLACES.forEach((p) => { out[p] = forPlace(videos, p).length; });
  return out;
}

module.exports = { PLACES, LABELS, HOME_LIMIT, ARTIST_LIMIT, HOW_LIMIT, clean, placesOf, isShownOn, forPlace, counts };
