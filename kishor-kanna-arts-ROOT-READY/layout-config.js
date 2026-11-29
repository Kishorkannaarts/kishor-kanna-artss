// layout-config.js
// Configuration file managing site layout, icons, Google Fonts, and navigation sync.
// For the full source code and complete implementation details, please refer to the project repository.

const ICONS = { /* ... 24x24 SVG icon definitions ... */ };
function iconSvg(name, size, strokeWidth) { /* ... */ }

const DISPLAY_FONTS = { /* ... whitelisted display fonts ... */ };
const BODY_FONTS = { /* ... whitelisted body fonts ... */ };
const FONT_SCALES = { small: 92, normal: 100, large: 108 };

function getFonts(settings) { /* ... */ }

const MORE_LINKS = [ /* ... default dropdown links ... */ ];
function defaultNav() { /* ... */ }
function defaultStats(settings) { /* ... */ }
function defaultPromises() { /* ... */ }

// Sanitization & Read Helpers
function cleanText(v, max) { /* ... */ }
function cleanUrl(v) { /* ... */ }
function cleanIcon(v) { /* ... */ }
function sanitizeNav(list) { /* ... */ }
function sanitizeStats(list) { /* ... */ }
function sanitizePromises(list) { /* ... */ }
function readList(settings, key, sanitize, fallback) { /* ... */ }

// Navigation sync including courses_enabled check
function getNav(settings) {
  const nav = readList(settings, 'nav_items_json', sanitizeNav, defaultNav);
  if (settings && settings.courses_enabled === 'on' && !nav.some(i => i.url === '/courses')) {
    const moreIdx = nav.findIndex(i => i.type === 'dropdown');
    const courseItem = { type: 'link', label: 'Courses', url: '/courses', children: [] };
    if (moreIdx !== -1) nav.splice(moreIdx, 0, courseItem);
    else nav.push(courseItem);
  }
  return nav;
}

function getStats(settings) { return readList(settings, 'trust_stats_json', sanitizeStats, () => defaultStats(settings)); }
function getPromises(settings) { return readList(settings, 'promise_items_json', sanitizePromises, defaultPromises); }
function parseCountable(value) { /* ... */ }

module.exports = {
  ICONS, iconSvg, DISPLAY_FONTS, BODY_FONTS, FONT_SCALES, getFonts,
  defaultNav, defaultStats, defaultPromises,
  cleanText, cleanUrl, cleanIcon,
  sanitizeNav, sanitizeStats, sanitizePromises,
  getNav, getStats, getPromises, parseCountable
};
