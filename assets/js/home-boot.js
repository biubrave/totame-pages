/* Default to ink before paint. An explicit preview never persists between visits. */
(function () {
  'use strict';
  var root = document.documentElement;
  var light = new URLSearchParams(location.search).get('theme') === 'light';
  root.dataset.theme = light ? 'light' : 'dark';
  root.classList.add('has-js');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta && light) meta.content = '#f6f7f8';

  document.addEventListener('DOMContentLoaded', function () {
    var header = document.querySelector('.site-header');
    if (light) {
      header.querySelector('.site-brand img').src = '/app/assets/brand/TOTAME-Logo-v1.0-transparent-black.png';
    }
    var button = document.querySelector('.site-toggle');
    if (!header || !button) return;
    function setOpen(open) {
      button.setAttribute('aria-expanded', String(open));
      button.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
    }
    function close() { setOpen(false); }
    button.addEventListener('click', function () {
      setOpen(button.getAttribute('aria-expanded') !== 'true');
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
        close();
        button.focus();
      }
    });
    document.addEventListener('click', function (event) {
      if (!button.contains(event.target)) close();
    });
    document.addEventListener('focusin', function (event) {
      if (!header.contains(event.target)) close();
    });
    window.matchMedia('(max-width: 900px)').addEventListener('change', close);
  });
}());
