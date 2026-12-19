// The Academy switch (Admin > Site Settings > "Academy (Courses & Live Classes)").
//
//   ON : everything about the Academy works and shows (menu, home page, courses, workshops, waiting list, website map).
//   OFF: the Academy is closed to the public. Its menu links, home page sections, "learn this style" cards and website-map lines are
//        left out, and its shop-front pages (Courses, Workshops, a course's page, the waiting list) say "page not found". The shop owner
//        keeps every Academy page in Admin (to prepare courses while it is OFF). Nothing a student has ALREADY PAID for is touched:
//        My Courses and the lessons keep working, a payment that is on its way is still recorded (the Razorpay return page and the
//        webhook stay open), and the certificate check page (the QR code printed on a certificate points to it) stays open.
//
// A site that never saved the switch counts as OFF, exactly as the menu and the home page already did. This file is plain code (no
// database, no Express), so the rules can be tested on their own; routes/academy.js plugs it in as the first thing it registers.

// Only the exact word "on" counts. (The old sitemap code asked "is it set?", and the saved word "off" is set, so a switched-off Academy
// still showed up in the website map.)
function isOn(settings) {
  return !!settings && settings.courses_enabled === 'on';
}

// The addresses that are only the Academy's shop-front. Capital letters and a closing slash make no difference (Express treats
// /Courses/ and /courses the same, so this does too).
function isClosedPath(path) {
  const p = String(path || '').toLowerCase().replace(/\/+$/, '') || '/';
  if (p === '/courses' || p === '/workshops') return true;
  if (p.indexOf('/courses/') === 0) {
    // /courses/<course>/enrol/return is where Razorpay sends a student back after paying. It only finishes a payment that was
    // already made, so it stays open whatever the switch says.
    return !/^\/courses\/[^/]+\/enrol\/return$/.test(p);
  }
  return false;   // /learn/..., /account/..., /verify-certificate/..., /admin/... and everything else are never closed here
}

// Express middleware. Runs before the Academy routes: while the switch is OFF a closed address gets the same "page not found" page as
// any other missing address (and a 404 status, so search engines drop it).
function gate(req, res, next) {
  if (isOn(res.locals && res.locals.settings) || !isClosedPath(req.path)) return next();
  res.status(404);
  return res.render('404');
}

module.exports = { isOn, isClosedPath, gate };
