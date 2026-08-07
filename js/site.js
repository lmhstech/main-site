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

  // ── Hero background video ───────────────────────────────────────────────
  // The source is attached here rather than in the markup so we can decline to
  // download it at all. It's an 18 MB file and it is purely decorative, so it
  // is skipped on small screens, on metered/save-data connections, and when
  // reduce-motion is set. The gradient behind it is the fallback in every one
  // of those cases, which is exactly what the page looked like before.
  const heroVideo = document.querySelector('[data-video-src]');
  if (heroVideo) {
    const tooSmall = window.matchMedia('(max-width: 700px)').matches;
    const conn = navigator.connection;
    const saveData = !!(conn && (conn.saveData || /2g/.test(conn.effectiveType || '')));

    if (!REDUCED_MOTION && !tooSmall && !saveData) {
      heroVideo.addEventListener('loadeddata', () => heroVideo.classList.add('is-ready'), { once: true });
      // If the file 404s or the codec isn't supported, leave the gradient up
      // rather than fading in an empty black box.
      heroVideo.addEventListener('error', () => heroVideo.classList.remove('is-ready'), { once: true });
      heroVideo.src = heroVideo.dataset.videoSrc;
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
