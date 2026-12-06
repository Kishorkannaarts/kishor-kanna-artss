// Small button behaviours shared by every admin page.
//
// Why a file instead of onclick="..." on each button: the website's security header (script-src-attr 'none') makes the
// browser IGNORE inline onclick / onsubmit / onchange attributes. Before this file, that meant a Delete button deleted
// straight away (its "Are you sure?" question never appeared) and some Edit buttons did nothing. A page now asks for
// these behaviours with plain data- attributes, and this script (allowed, because it is a file from our own site) does the work:
//
//   <form data-confirm="Delete this photo?">                  asks first; "Cancel" stops the form from being sent
//   <select data-confirm-change="Change to {value}?" data-cur="Received">   asks first, then sends the form
//   <button data-show="edit-5" data-hide="view-5">             shows one table row / box and hides another
//   <button data-remove=".zone-card">                          removes the nearest box matching the selector
(function () {
  // 1. "Are you sure?" before a form is sent. Capture phase = runs before the page's own "Please wait…" handler.
  document.addEventListener('submit', function (e) {
    var form = e.target;
    var msg = form && form.getAttribute ? form.getAttribute('data-confirm') : '';
    if (msg && !window.confirm(msg)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // 2. A drop-down that asks before it changes anything (for example the order status).
  document.addEventListener('change', function (e) {
    var sel = e.target;
    var msg = sel && sel.getAttribute ? sel.getAttribute('data-confirm-change') : '';
    if (!msg) return;
    if (window.confirm(msg.replace('{value}', sel.value))) {
      if (sel.form) sel.form.submit();
    } else {
      sel.value = sel.getAttribute('data-cur') || sel.defaultValue;
    }
  });

  // 3. Show / hide / remove.
  function byIds(list) {
    return String(list || '').split(/\s+/).filter(Boolean).map(function (id) { return document.getElementById(id); }).filter(Boolean);
  }
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-show],[data-hide],[data-remove]') : null;
    if (!el) return;
    byIds(el.getAttribute('data-hide')).forEach(function (n) { n.style.display = 'none'; });
    byIds(el.getAttribute('data-show')).forEach(function (n) { n.style.display = n.tagName === 'TR' ? 'table-row' : 'block'; });
    var sel = el.getAttribute('data-remove');
    if (sel) { var box = el.closest(sel); if (box) box.remove(); }
  });
})();
