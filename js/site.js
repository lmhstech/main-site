// Room 1-240 — shared site behavior
// (nav, scroll reveal, hero video, scroll progress, footer year)

const API_BASE = 'https://main-api.lmhstech.com';
const SETTINGS_API = 'https://settings-api.lmhstech.com';

// The `.js` flag that gates every entry animation in site.css is set by a tiny
// inline script in each page's <head>, not here — it has to land before first
// paint. This line is a belt-and-braces repeat for any page that forgets it;
// adding an existing class is a no-op.
document.documentElement.classList.add('js');

// Respect the OS "reduce motion" setting everywhere below, not just in CSS —
// some of this (the hero video, the scroll listener) isn't reachable from a
// media query.
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

document.addEventListener('DOMContentLoaded', () => {

  // ── Scroll reveal ───────────────────────────────────────────────────────
  // Elements that scroll into view together get a staggered delay so a row of
  // cards cascades instead of all landing on the same frame. The delay is
  // written to a custom property that site.css reads, which keeps the timing
  // curve in the stylesheet where the rest of the motion lives.
  const observer = new IntersectionObserver((entries, obs) => {
    const arriving = entries.filter(e => e.isIntersecting);
    arriving.forEach((entry, i) => {
      entry.target.style.setProperty('--reveal-delay', `${Math.min(i, 6) * 90}ms`);
      entry.target.classList.add('visible');
      // One-shot: nothing here re-hides on scroll-out, so stop watching.
      obs.unobserve(entry.target);
    });
  }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });

  const observeReveals = (root = document) => {
    root.querySelectorAll('.reveal, .reveal-left, .reveal-right, .reveal-scale, .section-header')
      .forEach(el => { if (!el.classList.contains('visible')) observer.observe(el); });
  };
  observeReveals();

  // Pages that inject cards from an API (courses, events, gallery, the home
  // teasers) can call this after rendering instead of hand-rolling their own
  // "is it on screen yet" check.
  window.revealNewContent = observeReveals;

  // ── Nav: solid background once scrolled off the hero ────────────────────
  const navEl = document.querySelector('nav');
  const progressEl = document.querySelector('.scroll-progress');

  const onScroll = () => {
    const y = window.scrollY;
    if (navEl) navEl.classList.toggle('scrolled', y > 40);
    if (progressEl) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      progressEl.style.transform = `scaleX(${max > 0 ? Math.min(y / max, 1) : 0})`;
    }
  };
  // rAF-throttled: the scroll handler touches layout, and running it on every
  // raw scroll event is what makes a page feel sticky on a Chromebook.
  let ticking = false;
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { onScroll(); ticking = false; });
  }, { passive: true });
  onScroll();

  // ── Preloader + hero background video ───────────────────────────────────
  // The curtain stays up until the video has enough buffered to start, so it
  // is already playing the moment the page is revealed rather than fading in
  // a few seconds later.
  //
  // The video now loads unconditionally — no screen-size or save-data opt-out.
  // It is an ~18 MB file, so on a phone over cellular that is a real download;
  // a smaller mobile encode swapped in via <source media="..."> would be the
  // fix if that ever becomes a complaint.
  const heroVideo = document.querySelector('[data-video-src]');
  const preloader = document.getElementById('preloader');
  const fillEl    = document.getElementById('preloaderFill');
  const statusEl  = document.getElementById('preloaderStatus');
  const root      = document.documentElement;

  if (preloader) {
    let done = false;
    let creep = 0;          // floor that keeps the bar moving between events
    let creepTimer = null;
    let pageLoaded = document.readyState === 'complete';

    const setProgress = (pct) => {
      pct = Math.max(0, Math.min(100, pct));
      if (fillEl) fillEl.style.transform = `scaleX(${pct / 100})`;
      if (statusEl) statusEl.textContent = pct >= 100 ? 'READY' : `LOADING ${Math.round(pct)}%`;
    };

    // How close the video is to being playable. We only need the opening
    // seconds buffered, not the whole file — waiting for the full 18 MB would
    // leave the curtain up for far longer than anyone will sit through.
    const videoFraction = () => {
      if (!heroVideo) return 1;
      if (heroVideo.readyState >= 3) return 1;           // HAVE_FUTURE_DATA
      const buf = heroVideo.buffered;
      if (buf && buf.length && heroVideo.duration) {
        const need = Math.min(heroVideo.duration, 6);
        return Math.min(buf.end(buf.length - 1) / need, 1);
      }
      return 0;
    };

    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(creepTimer);
      setProgress(100);
      // Let the bar visibly land on 100 before lifting the curtain.
      setTimeout(() => root.classList.remove('is-loading'), 240);
    };

    const tick = () => {
      if (done) return;
      const pct = (pageLoaded ? 30 : 0) + 70 * videoFraction();
      setProgress(Math.max(pct, creep));
      if (pageLoaded && videoFraction() >= 1) finish();
    };

    creepTimer = setInterval(() => { creep = Math.min(creep + 1.2, 88); tick(); }, 140);
    window.addEventListener('load', () => { pageLoaded = true; tick(); });
    // Backstop inside site.js, in addition to the one in the <head>: never
    // hold the page for more than 9s no matter what the network is doing.
    setTimeout(finish, 9000);

    if (heroVideo) {
      ['progress', 'loadeddata', 'canplay', 'canplaythrough'].forEach(ev =>
        heroVideo.addEventListener(ev, tick));
      heroVideo.addEventListener('loadeddata', () => heroVideo.classList.add('is-ready'), { once: true });
      // If the file 404s or the codec is unsupported, drop the curtain anyway
      // and leave the gradient up rather than revealing an empty black box.
      heroVideo.addEventListener('error', () => {
        heroVideo.classList.remove('is-ready');
        finish();
      }, { once: true });
    }
    tick();
  }

  if (heroVideo) {
    heroVideo.preload = 'auto';
    heroVideo.src = heroVideo.dataset.videoSrc;
    // Under reduce-motion the video still loads and still shows — it just sits
    // on its first frame instead of looping.
    if (!REDUCED_MOTION) {
      // Safari/iOS can still refuse autoplay even when muted; a rejected
      // promise here is not an error worth surfacing.
      const attempt = heroVideo.play();
      if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
    }
  }

  // ── Mobile nav toggle ───────────────────────────────────────────────────
  const toggle = document.getElementById('navToggle');
  const links = document.getElementById('navLinks');
  if (toggle && links) {
    const setOpen = (open) => {
      links.classList.toggle('open', open);
      toggle.textContent = open ? '✕' : '☰';
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      // Stops the page scrolling behind the full-screen drawer.
      document.body.style.overflow = open ? 'hidden' : '';
    };
    toggle.addEventListener('click', () => setOpen(!links.classList.contains('open')));
    links.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));
    // Escape closes it — the drawer covers the whole viewport, so without this
    // a keyboard user has to tab all the way to the toggle to get out.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && links.classList.contains('open')) setOpen(false);
    });
  }

  // ── Active nav link — set via body[data-page] ───────────────────────────
  const page = document.body.dataset.page;
  if (page) {
    const active = document.querySelector(`.nav-links a[data-nav="${page}"]`);
    if (active) active.classList.add('active');
  }

  // ── Footer year ─────────────────────────────────────────────────────────
  document.querySelectorAll('.footer-year').forEach(el => { el.textContent = new Date().getFullYear(); });
});

// Small escape helper for building HTML strings from fetched data
function escHtml(str) {
  if (str === undefined || str === null) return '';
  return String(str)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
