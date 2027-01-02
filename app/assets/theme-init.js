/* Same dark default as the site, including on systems set to light. */
(function () {
  var light = new URLSearchParams(window.location.search).get('theme') === 'light';
  document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta && light) meta.content = '#f6f7f8';
}());
