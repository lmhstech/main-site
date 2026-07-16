// Room 1-240 — shared site behavior (nav, reveal-on-scroll, footer year)

const API_BASE = 'https://main-api.lmhstech.com';
const SETTINGS_API = 'https://settings-api.lmhstech.com';

// Mark that JS is actually running. site.css scopes the .reveal fade-in
// animation to .js .reveal — so if this file ever fails to load (404,
// blocked by an extension, CSP issue, etc.), this line never runs, the
// class never gets added, and every .reveal element just falls back to
// its plain fully-visible state instead of being stuck at opacity: 0.
document.documentElement.classList.add('js');

document.addEventListener('DOMContentLoaded', () => {
  // Scroll reveal
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) entry.target.classList.add('visible');
    });
  }, { threshold: 0.1 });
  document.querySelectorAll('.reveal').forEach(el => observer.observe(el));

  // Mobile nav toggle
  const toggle = document.getElementById('navToggle');
  const links = document.getElementById('navLinks');
  if (toggle && links) {
    toggle.addEventListener('click', () => {
      const open = links.classList.toggle('open');
      toggle.textContent = open ? '✕' : '☰';
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    links.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
      links.classList.remove('open');
      toggle.textContent = '☰';
    }));
  }

  // Active nav link — set via body[data-page]
  const page = document.body.dataset.page;
  if (page) {
    const active = document.querySelector(`.nav-links a[data-nav="${page}"]`);
    if (active) active.classList.add('active');
  }

  // Footer year
  document.querySelectorAll('.footer-year').forEach(el => { el.textContent = new Date().getFullYear(); });
});

// Small escape helper for building HTML strings from fetched data
function escHtml(str) {
  if (str === undefined || str === null) return '';
  return String(str)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
