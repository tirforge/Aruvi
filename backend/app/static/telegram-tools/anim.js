/* Scroll animations: progress bar + reveal-on-scroll. Plain script (not the
   GramJS module) so these keep working even if the CDN import ever fails. */
(function () {
  var bar = document.getElementById('scrollProgress');
  function onScroll() {
    var h = document.documentElement;
    var max = h.scrollHeight - h.clientHeight;
    var p = max > 0 ? (h.scrollTop / max) : 0;
    if (bar) bar.style.transform = 'scaleX(' + p + ')';
  }
  document.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  var cards = document.querySelectorAll('.card');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.1 });
    cards.forEach(function (c) { io.observe(c); });
  } else {
    cards.forEach(function (c) { c.classList.add('in'); });
  }
  /* Guidance lives in the tile row at the top of the page — no popups. */
})();
