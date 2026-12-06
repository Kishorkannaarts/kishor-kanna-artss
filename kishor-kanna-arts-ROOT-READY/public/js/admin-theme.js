// Light / dark mode for the admin panel.
// - Loaded in the <head> of every admin page, so the right colours are on BEFORE the page is drawn (no flash).
// - The choice is remembered in this browser. The first time (nothing chosen yet) it follows the phone/computer setting.
// - Any button with the attribute data-theme-toggle switches it.
(function () {
  var KEY = 'kka-admin-theme';
  var root = document.documentElement;
  var media = null;
  try { media = window.matchMedia('(prefers-color-scheme: light)'); } catch (e) { media = null; }

  function saved() {
    try { var t = localStorage.getItem(KEY); return (t === 'light' || t === 'dark') ? t : ''; } catch (e) { return ''; }
  }
  function systemTheme() { return media && media.matches ? 'light' : 'dark'; }
  function current() { return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }

  // Words on the buttons always say what a tap will do.
  function paint() {
    var next = current() === 'dark' ? 'light' : 'dark';
    var label = 'Switch to ' + next + ' mode';
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-label', label);
      buttons[i].setAttribute('title', label);
      var txt = buttons[i].querySelector('.tt-text');
      if (txt) txt.textContent = next === 'light' ? 'Light mode' : 'Dark mode';
    }
  }
  function apply(theme) { root.setAttribute('data-theme', theme); paint(); }

  apply(saved() || systemTheme());
  document.addEventListener('DOMContentLoaded', paint);

  document.addEventListener('click', function (e) {
    var el = e.target;
    var btn = el && el.closest ? el.closest('[data-theme-toggle]') : null;
    if (!btn) return;
    var next = current() === 'dark' ? 'light' : 'dark';
    apply(next);
    try { localStorage.setItem(KEY, next); } catch (err) { /* private window: it still switches, it just is not remembered */ }
  });

  // Another tab of the admin changed it: follow.
  window.addEventListener('storage', function (e) {
    if (e.key === KEY && (e.newValue === 'light' || e.newValue === 'dark')) apply(e.newValue);
  });
  // Nothing chosen yet and the device switches (for example at sunset): follow the device.
  if (media && media.addEventListener) {
    media.addEventListener('change', function () { if (!saved()) apply(systemTheme()); });
  }
})();
