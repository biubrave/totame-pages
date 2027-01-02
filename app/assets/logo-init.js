/* Set only the active theme logo src before first paint so the hidden variant is never downloaded until needed. */
(function () {
  var dark = document.documentElement.getAttribute("data-theme") === "dark";
  var img = document.querySelector(dark ? ".mast .logo-dark" : ".mast .logo-light");
  if (img && img.dataset.src && !img.getAttribute("src")) img.setAttribute("src", img.dataset.src);
}());
