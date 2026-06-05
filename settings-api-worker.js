/**
 * LMHS CTE Settings API Worker  —  settings-api.lmhstech.com
 * KV Namespace bindings:  SETTINGS, WAITLIST
 * Environment variables:
 *   ALLOWED_ORIGIN   = https://main-settings.lmhstech.com
 *   ADMIN_PASSWORD   = your plaintext password (hashed on first login)
 *   SESSION_SECRET   = 64-char random hex
 *   TURNSTILE_SECRET = Cloudflare Turnstile secret
 */

const SESSION_TTL_SECS  = 8 * 60 * 60;
const LOGIN_RATE_WINDOW = 15 * 60;
const LOGIN_RATE_LIMIT  = 5;
const API_RATE_WINDOW   = 60;
const API_RATE_LIMIT    = 60;
const PBKDF2_ITERS      = 100_000;
const PBKDF2_HASH       = 'SHA-256';
const PBKDF2_KEYLEN     = 32;

const EVENT_TYPES = new Set(['general','special','ap','exam','field-trip','info']);

const SECURITY_HEADERS = {
  'X-Content-Type-Options':    'nosniff',
  'X-Frame-Options':           'DENY',
  'Referrer-Policy':           'strict-origin-when-cross-origin',
  'Permissions-Policy':        'geolocation=(), microphone=(), camera=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Cache-Control':             'no-store, no-cache, must-revalidate',
  'Content-Security-Policy':   "default-src 'none'",
};

const DEFAULT_FORM_CONFIG = {
  courses: [
    'Foundations of Programming',
    'Foundations of Web Design',
    'User Interface Design',
    'Web Scripting Fundamentals',
    'AP Computer Science',
    'Python Programming',
    'Minecraft EDU Python',
    'Codrones Python',
    'AI Projects',
  ],
  grades: [
    { value: '9',  label: '9th Grade' },
    { value: '10', label: '10th Grade' },
    { value: '11', label: '11th Grade' },
    { value: '12', label: '12th Grade' },
  ],
  schoolYears: [
    { value: '2026-2027', label: '2026–2027' },
    { value: '2027-2028', label: '2027–2028' },
    { value: '2028-2029', label: '2028–2029' },
    { value: '2029-2030', label: '2029–2030' },
  ],
  customFields: [],
  formTitle: 'Which courses or activities interest you? (select all that apply)',
};

const enc = new TextEncoder();

function corsHeaders(env) {
  const origin = env.ALLOWED_ORIGIN || 'https://main-settings.lmhstech.com';
  return {
    'Access-Control-Allow-Origin':  origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Session-Token',
    'Access-Control-Max-Age':       '86400',
  };
}

// Public CORS — allows lmhstech.com to read form config, events, and homepage images
function publicCorsHeaders() {
  return {
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function respond(data, status, env, pub = false) {
  const headers = pub
    ? { 'Content-Type': 'application/json', ...publicCorsHeaders(), 'Cache-Control': 'public, max-age=60' }
    : { 'Content-Type': 'application/json', ...corsHeaders(env), ...SECURITY_HEADERS };
  return new Response(JSON.stringify(data), { status, headers });
}

async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const [ka, kb] = await Promise.all([
    crypto.subtle.importKey('raw', enc.encode(a), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    crypto.subtle.importKey('raw', enc.encode(b), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
  ]);
  const [sa, sb] = await Promise.all([
    crypto.subtle.sign('HMAC', ka, nonce),
    crypto.subtle.sign('HMAC', kb, nonce),
  ]);
  const da = new Uint8Array(sa), db = new Uint8Array(sb);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

function hex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(str) {
  const arr = new Uint8Array(str.length / 2);
  for (let i = 0; i < arr.length; i++) arr[i] = parseInt(str.slice(i * 2, i * 2 + 2), 16);
  return arr;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: PBKDF2_HASH, salt, iterations: PBKDF2_ITERS },
    keyMat, PBKDF2_KEYLEN * 8
  );
  return hex(salt) + ':' + hex(bits);
}

async function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  if (!saltHex || !hashHex) return false;
  const salt = fromHex(saltHex);
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: PBKDF2_HASH, salt, iterations: PBKDF2_ITERS },
    keyMat, PBKDF2_KEYLEN * 8
  );
  return safeEqual(hex(bits), hashHex);
}

async function generateSessionToken(secret) {
  const rand = hex(crypto.getRandomValues(new Uint8Array(32)));
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(rand));
  return rand + '.' + hex(sig);
}

async function verifySession(token, secret, kv) {
  if (!token || !token.includes('.')) return null;
  const [rand, sigHex] = token.split('.');
  if (!rand || !sigHex || rand.length !== 64) return null;
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const expectedSig = hex(await crypto.subtle.sign('HMAC', key, enc.encode(rand)));
  if (!(await safeEqual(sigHex, expectedSig))) return null;
  const raw = await kv.get(`session:${rand}`);
  if (!raw) return null;
  const session = JSON.parse(raw);
  if (Date.now() > session.expiresAt) { await kv.delete(`session:${rand}`); return null; }
  return { rand, ...session };
}

async function checkRate(kv, key, limit, windowSecs) {
  const now = Math.floor(Date.now() / 1000);
  let rec;
  try { rec = JSON.parse(await kv.get(key) || '{"ts":[]}'); } catch { rec = { ts: [] }; }
  rec.ts = rec.ts.filter(t => t > now - windowSecs);
  if (rec.ts.length >= limit) return false;
  rec.ts.push(now);
  await kv.put(key, JSON.stringify(rec), { expirationTtl: windowSecs + 10 });
  return true;
}

function sanitise(str, maxLen = 200) {
  if (typeof str !== 'string') return '';
  return str.replace(/<[^>]*>/g, '').replace(/[^\x20-\x7E\u00C0-\u024F]/g, '').trim().slice(0, maxLen);
}

async function verifyTurnstile(token, ip, secret) {
  if (!secret) return true;
  const form = new FormData();
  form.append('secret', secret); form.append('response', token); form.append('remoteip', ip);
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  return (await r.json()).success === true;
}

async function getFormConfig(kv) {
  const raw = await kv.get('form:config');
  return raw ? JSON.parse(raw) : DEFAULT_FORM_CONFIG;
}

// ─── Route handlers ───────────────────────────────────────────────────────────

async function handleLogin(request, env, ip) {
  const loginOk = await checkRate(env.SETTINGS, `rl:login:${ip}`, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW);
  if (!loginOk) {
    await new Promise(r => setTimeout(r, 500 + Math.random() * 500));
    return respond({ error: 'Too many login attempts. Try again in 15 minutes.' }, 429, env);
  }
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const tsOk = await verifyTurnstile(sanitise(body.turnstileToken || '', 2048), ip, env.TURNSTILE_SECRET);
  if (!tsOk) return respond({ error: 'Bot verification failed. Refresh and try again.' }, 403, env);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password || password.length > 256) {
    await new Promise(r => setTimeout(r, 400 + Math.random() * 300));
    return respond({ error: 'Invalid credentials.' }, 401, env);
  }
  const storedHash = await env.SETTINGS.get('admin:password');
  if (!storedHash) {
    const envPass = env.ADMIN_PASSWORD || '';
    if (!envPass || !(await safeEqual(password, envPass))) {
      await new Promise(r => setTimeout(r, 400 + Math.random() * 300));
      return respond({ error: 'Invalid credentials.' }, 401, env);
    }
    const hashed = await hashPassword(envPass);
    await env.SETTINGS.put('admin:password', hashed);
  } else {
    const valid = await verifyPassword(password, storedHash);
    if (!valid) {
      await new Promise(r => setTimeout(r, 400 + Math.random() * 300));
      return respond({ error: 'Invalid credentials.' }, 401, env);
    }
  }
  const secret = env.SESSION_SECRET || 'fallback-not-secure-change-me';
  const token = await generateSessionToken(secret);
  const rand = token.split('.')[0];
  await env.SETTINGS.put(`session:${rand}`, JSON.stringify({
    createdAt: Date.now(),
    expiresAt: Date.now() + SESSION_TTL_SECS * 1000,
    ip,
  }), { expirationTtl: SESSION_TTL_SECS + 60 });
  return respond({ success: true, token, expiresIn: SESSION_TTL_SECS }, 200, env);
}

async function handleLogout(request, env, session) {
  if (session) await env.SETTINGS.delete(`session:${session.rand}`);
  return respond({ success: true }, 200, env);
}

async function handleMe(session, env) {
  if (!session) return respond({ error: 'Unauthorized' }, 401, env);
  return respond({ authenticated: true, expiresAt: session.expiresAt }, 200, env);
}

async function handleListSubmissions(env) {
  const list = await env.WAITLIST.list({ prefix: 'entry:' });
  const entries = (await Promise.all(
    list.keys.map(async k => {
      const v = await env.WAITLIST.get(k.name);
      if (!v) return null;
      const e = JSON.parse(v); delete e.ip; return e;
    })
  )).filter(Boolean).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  return respond({ total: entries.length, entries }, 200, env);
}

async function handleDeleteSubmission(id, env) {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return respond({ error: 'Invalid ID.' }, 400, env);
  const raw = await env.WAITLIST.get(`entry:${id}`);
  if (!raw) return respond({ error: 'Not found.' }, 404, env);
  const entry = JSON.parse(raw);
  await env.WAITLIST.delete(`entry:${id}`);
  await env.WAITLIST.delete(`email:${entry.email}`);
  // Decrement meta:count — never go below 0
  const countStr = await env.WAITLIST.get('meta:count');
  const count = Math.max(0, parseInt(countStr || '0') - 1);
  await env.WAITLIST.put('meta:count', String(count));
  return respond({ success: true, deleted: id }, 200, env);
}

async function handlePublicEvents(env) {
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  const now = Date.now();
  const upcoming = events
    .filter(ev => new Date(ev.date).getTime() >= now - 86400000)
    .sort((a, b) => new Date(a.date) - new Date(b.date));
  return respond({ events: upcoming }, 200, env, true);
}

async function handlePublicEventBySlug(slug, env) {
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  const ev = events.find(e => e.slug === slug);
  if (!ev) return respond({ error: 'Event not found.' }, 404, env, true);
  return respond({ event: ev }, 200, env, true);
}

async function handleAllEvents(env) {
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  events.sort((a, b) => new Date(a.date) - new Date(b.date));
  return respond({ events }, 200, env);
}

async function handleCreateEvent(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const title = sanitise(body.title || '', 120);
  const date  = sanitise(body.date || '', 10);
  const time  = sanitise(body.time || '', 20);
  const location    = sanitise(body.location || '', 150);
  const description = sanitise(body.description || '', 500);
  const tag  = sanitise(body.tag || '', 40);
  const type = sanitise(body.type || 'general', 20);
  const slug = sanitise((body.slug || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''), 120);
  if (!title) return respond({ error: 'Title is required.' }, 400, env);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return respond({ error: 'Valid date required.' }, 400, env);
  if (!EVENT_TYPES.has(type)) return respond({ error: 'Invalid event type.' }, 400, env);
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  // Ensure slug uniqueness
  const finalSlug = slug || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
  const slugExists = events.some(e => e.slug === finalSlug);
  if (slugExists) return respond({ error: 'A slug with that name already exists. Please choose a different URL slug.' }, 409, env);
  const newEvent = { id: crypto.randomUUID(), title, date, time, location, description, tag, type, slug: finalSlug, createdAt: new Date().toISOString() };
  events.push(newEvent);
  await env.SETTINGS.put('events:list', JSON.stringify(events));
  return respond({ success: true, event: newEvent }, 201, env);
}

async function handleUpdateEvent(id, request, env) {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return respond({ error: 'Invalid ID.' }, 400, env);
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  const idx = events.findIndex(e => e.id === id);
  if (idx === -1) return respond({ error: 'Event not found.' }, 404, env);
  const ev = events[idx];
  if (body.title       !== undefined) ev.title       = sanitise(body.title, 120);
  if (body.date        !== undefined) ev.date        = sanitise(body.date, 10);
  if (body.time        !== undefined) ev.time        = sanitise(body.time, 20);
  if (body.location    !== undefined) ev.location    = sanitise(body.location, 150);
  if (body.description !== undefined) ev.description = sanitise(body.description, 500);
  if (body.tag         !== undefined) ev.tag         = sanitise(body.tag, 40);
  if (body.type        !== undefined && EVENT_TYPES.has(body.type)) ev.type = body.type;
  if (body.slug        !== undefined) {
    const newSlug = sanitise(body.slug.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, ''), 120);
    const slugTaken = events.some((e, i) => e.slug === newSlug && i !== idx);
    if (slugTaken) return respond({ error: 'That slug is already used by another event.' }, 409, env);
    if (newSlug) ev.slug = newSlug;
  }
  ev.updatedAt = new Date().toISOString();
  events[idx] = ev;
  await env.SETTINGS.put('events:list', JSON.stringify(events));
  return respond({ success: true, event: ev }, 200, env);
}

async function handleDeleteEvent(id, env) {
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) return respond({ error: 'Invalid ID.' }, 400, env);
  const raw = await env.SETTINGS.get('events:list');
  const events = raw ? JSON.parse(raw) : [];
  const idx = events.findIndex(e => e.id === id);
  if (idx === -1) return respond({ error: 'Event not found.' }, 404, env);
  const [deleted] = events.splice(idx, 1);
  await env.SETTINGS.put('events:list', JSON.stringify(events));
  return respond({ success: true, deleted: deleted.id }, 200, env);
}

async function handleStats(env) {
  const list = await env.WAITLIST.list({ prefix: 'entry:' });
  const countStr = await env.WAITLIST.get('meta:count');
  const eventsRaw = await env.SETTINGS.get('events:list');
  const events = eventsRaw ? JSON.parse(eventsRaw) : [];
  const entries = (await Promise.all(
    list.keys.map(async k => { const v = await env.WAITLIST.get(k.name); return v ? JSON.parse(v) : null; })
  )).filter(Boolean);
  const byCourse = {}, byGrade = {}, byYear = {};
  for (const e of entries) {
    (e.courses || []).forEach(c => { byCourse[c] = (byCourse[c] || 0) + 1; });
    if (e.grade)      byGrade[e.grade]     = (byGrade[e.grade]     || 0) + 1;
    if (e.schoolYear) byYear[e.schoolYear] = (byYear[e.schoolYear] || 0) + 1;
  }
  const now = Date.now();
  return respond({
    totalSubmissions: parseInt(countStr || '0'),
    actualEntries: entries.length,
    byCourse, byGrade, byYear,
    totalEvents: events.length,
    upcomingEvents: events.filter(ev => new Date(ev.date).getTime() >= now - 86400000).length,
    recentSignups: entries.filter(e => now - new Date(e.timestamp).getTime() < 7 * 86400000).length,
  }, 200, env);
}

async function handleChangePassword(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const { currentPassword, newPassword } = body;
  if (!currentPassword || !newPassword || newPassword.length < 12 || newPassword.length > 256) {
    return respond({ error: 'New password must be 12–256 characters.' }, 400, env);
  }
  const stored = await env.SETTINGS.get('admin:password');
  if (!stored) return respond({ error: 'No password set.' }, 400, env);
  if (!(await verifyPassword(currentPassword, stored))) {
    await new Promise(r => setTimeout(r, 400 + Math.random() * 300));
    return respond({ error: 'Current password incorrect.' }, 401, env);
  }
  await env.SETTINGS.put('admin:password', await hashPassword(newPassword));
  return respond({ success: true }, 200, env);
}

// ── Form config handlers ──────────────────────────────────────────────────────

async function handleGetFormConfig(env, pub = false) {
  const config = await getFormConfig(env.SETTINGS);
  return respond({ config }, 200, env, pub);
}

async function handleSaveFormConfig(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const { config } = body;
  if (!config) return respond({ error: 'No config provided.' }, 400, env);

  // Validate and sanitise
  const courses = Array.isArray(config.courses)
    ? config.courses.map(c => sanitise(c, 100)).filter(Boolean).slice(0, 50)
    : DEFAULT_FORM_CONFIG.courses;

  const grades = Array.isArray(config.grades)
    ? config.grades
        .filter(g => g && typeof g.value === 'string' && typeof g.label === 'string')
        .map(g => ({ value: sanitise(g.value, 10), label: sanitise(g.label, 50) }))
        .slice(0, 20)
    : DEFAULT_FORM_CONFIG.grades;

  const schoolYears = Array.isArray(config.schoolYears)
    ? config.schoolYears
        .filter(y => y && typeof y.value === 'string' && typeof y.label === 'string')
        .map(y => ({ value: sanitise(y.value, 20), label: sanitise(y.label, 50) }))
        .slice(0, 20)
    : DEFAULT_FORM_CONFIG.schoolYears;

  // Custom fields: type = 'text' | 'select' | 'checkbox'
  const customFields = Array.isArray(config.customFields)
    ? config.customFields
        .filter(f => f && ['text','select','checkbox'].includes(f.type))
        .map(f => ({
          id:          sanitise(f.id || crypto.randomUUID(), 40),
          type:        f.type,
          label:       sanitise(f.label || '', 100),
          placeholder: sanitise(f.placeholder || '', 100),
          required:    Boolean(f.required),
          options:     Array.isArray(f.options)
            ? f.options.map(o => sanitise(o, 100)).filter(Boolean).slice(0, 50)
            : [],
        }))
        .slice(0, 20)
    : [];

  const formTitle = sanitise(config.formTitle || DEFAULT_FORM_CONFIG.formTitle, 200);

  const sanitised = { courses, grades, schoolYears, customFields, formTitle };
  await env.SETTINGS.put('form:config', JSON.stringify(sanitised));

  // Also update the main worker's allowed values by storing them separately
  await env.SETTINGS.put('form:allowed-courses', JSON.stringify(courses));
  await env.SETTINGS.put('form:allowed-grades', JSON.stringify(grades.map(g => g.value)));
  await env.SETTINGS.put('form:allowed-years', JSON.stringify(schoolYears.map(y => y.value)));

  return respond({ success: true, config: sanitised }, 200, env);
}

// ── Homepage Image handlers ───────────────────────────────────────────────────
// Images are stored as URL references only — actual files are hosted externally
// (e.g. Cloudflare Images, R2 public bucket, or any CDN URL).
// Each entry: { id, url, caption, order }

async function handleGetHomepageImages(env, pub = false) {
  const raw = await env.SETTINGS.get('homepage:images');
  const images = raw ? JSON.parse(raw) : [];
  return respond({ images }, 200, env, pub);
}

async function handleSaveHomepageImages(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const { images } = body;
  if (!Array.isArray(images)) return respond({ error: 'images must be an array.' }, 400, env);

  const sanitised = images
    .filter(img => img && typeof img.url === 'string' && img.url.trim())
    .map((img, i) => {
      // Only allow https URLs to prevent javascript: or data: injection
      const url = img.url.trim();
      if (!/^https:\/\/.{4,}/.test(url)) return null;
      return {
        id:      sanitise(img.id || crypto.randomUUID(), 40),
        url:     url.slice(0, 500),
        caption: sanitise(img.caption || '', 150),
        order:   typeof img.order === 'number' ? img.order : i,
      };
    })
    .filter(Boolean)
    .slice(0, 20); // max 20 images

  // Sort by order field
  sanitised.sort((a, b) => a.order - b.order);

  await env.SETTINGS.put('homepage:images', JSON.stringify(sanitised));
  return respond({ success: true, images: sanitised, count: sanitised.length }, 200, env);
}

// ── Activities handlers ───────────────────────────────────────────────────────

async function handleGetActivities(env, pub = false) {
  const raw = await env.SETTINGS.get('homepage:activities');
  const activities = raw ? JSON.parse(raw) : [];
  return respond({ activities }, 200, env, pub);
}

async function handleSaveActivities(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const { activities } = body;
  if (!Array.isArray(activities)) return respond({ error: 'activities must be an array.' }, 400, env);

  const sanitised = activities
    .filter(a => a && typeof a.title === 'string')
    .map((a, i) => ({
      id:          sanitise(a.id || crypto.randomUUID(), 40),
      num:         sanitise(a.num || String(i + 1).padStart(2, '0'), 4),
      emoji:       sanitise(a.emoji || '⚡', 8),
      title:       sanitise(a.title || '', 100),
      description: sanitise(a.description || '', 600),
      bullets: Array.isArray(a.bullets)
        ? a.bullets.map(b => sanitise(b, 120)).filter(Boolean).slice(0, 12)
        : [],
    }))
    .slice(0, 20);

  await env.SETTINGS.put('homepage:activities', JSON.stringify(sanitised));
  return respond({ success: true, activities: sanitised }, 200, env);
}

// ── Room Updates handlers ─────────────────────────────────────────────────────

async function handleGetRoomUpdates(env, pub = false) {
  const raw = await env.SETTINGS.get('homepage:room-updates');
  const roomUpdates = raw ? JSON.parse(raw) : null;
  return respond({ roomUpdates }, 200, env, pub);
}

async function handleSaveRoomUpdates(request, env) {
  let body;
  try { body = await request.json(); } catch { return respond({ error: 'Invalid request.' }, 400, env); }
  const { roomUpdates } = body;
  if (!roomUpdates || typeof roomUpdates !== 'object') return respond({ error: 'roomUpdates object required.' }, 400, env);

  const sanitised = {
    badge: sanitise(roomUpdates.badge || '', 80),
    title: sanitise(roomUpdates.title || '', 120),
    intro: sanitise(roomUpdates.intro || '', 600),
    sections: Array.isArray(roomUpdates.sections)
      ? roomUpdates.sections
          .filter(s => s && typeof s.heading === 'string')
          .map(s => ({
            emoji:   sanitise(s.emoji || '⚡', 8),
            heading: sanitise(s.heading || '', 80),
            body:    sanitise(s.body || '', 600),
          }))
          .slice(0, 20)
      : [],
    pills: Array.isArray(roomUpdates.pills)
      ? roomUpdates.pills.map(p => sanitise(p, 40)).filter(Boolean).slice(0, 16)
      : [],
  };

  await env.SETTINGS.put('homepage:room-updates', JSON.stringify(sanitised));
  return respond({ success: true, roomUpdates: sanitised }, 200, env);
}


// ─── Main fetch handler ───────────────────────────────────────────────────────
export default {
  async fetch(request, env) {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method;
    const ip     = request.headers.get('CF-Connecting-IP') || '0.0.0.0';

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || 'https://main-settings.lmhstech.com',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Session-Token',
        'Access-Control-Max-Age': '86400',
      }});
    }

    // Public endpoints — no auth, wide CORS so main site can read them
    if (method === 'GET' && path === '/events')                      return handlePublicEvents(env);
    if (method === 'GET' && path.startsWith('/events/slug/'))         return handlePublicEventBySlug(path.replace('/events/slug/', ''), env);
    if (method === 'GET' && path === '/form-config')                  return handleGetFormConfig(env, true);
    if (method === 'GET' && path === '/homepage-images')              return handleGetHomepageImages(env, true);

    // Auth login (no session required yet)
    if (method === 'POST' && path === '/auth/login')  return handleLogin(request, env, ip);

    // Origin check for all non-GET mutating requests
    const origin  = request.headers.get('Origin') || '';
    const allowed = env.ALLOWED_ORIGIN || 'https://main-settings.lmhstech.com';
    if (method !== 'GET' && origin !== allowed) {
      return respond({ error: 'Forbidden' }, 403, env);
    }

    // Session verification
    const tokenHeader = request.headers.get('X-Session-Token') || '';
    const secret      = env.SESSION_SECRET || 'fallback-not-secure-change-me';
    const session     = await verifySession(tokenHeader, secret, env.SETTINGS);

    if (method === 'POST' && path === '/auth/logout') return handleLogout(request, env, session);
    if (method === 'GET'  && path === '/auth/me')     return handleMe(session, env);

    if (!session) {
      await new Promise(r => setTimeout(r, 200 + Math.random() * 100));
      return respond({ error: 'Unauthorized' }, 401, env);
    }

    const apiOk = await checkRate(env.SETTINGS, `rl:api:${ip}`, API_RATE_LIMIT, API_RATE_WINDOW);
    if (!apiOk) return respond({ error: 'Rate limit exceeded.' }, 429, env);

    // Authenticated routes
    if (method === 'GET'    && path === '/submissions')              return handleListSubmissions(env);
    if (method === 'DELETE' && path.startsWith('/submissions/'))     return handleDeleteSubmission(path.split('/').pop(), env);
    if (method === 'GET'    && path === '/events/all')               return handleAllEvents(env);
    if (method === 'POST'   && path === '/events')                   return handleCreateEvent(request, env);
    if (method === 'PUT'    && path.startsWith('/events/'))          return handleUpdateEvent(path.split('/').pop(), request, env);
    if (method === 'DELETE' && path.startsWith('/events/'))          return handleDeleteEvent(path.split('/').pop(), env);
    if (method === 'GET'    && path === '/stats')                    return handleStats(env);
    if (method === 'POST'   && path === '/auth/change-password')     return handleChangePassword(request, env);
    if (method === 'GET'    && path === '/form-config/admin')        return handleGetFormConfig(env, false);
    if (method === 'PUT'    && path === '/form-config')              return handleSaveFormConfig(request, env);
    if (method === 'GET'    && path === '/homepage-images/admin')    return handleGetHomepageImages(env, false);
    if (method === 'PUT'    && path === '/homepage-images')          return handleSaveHomepageImages(request, env);
    if (method === 'GET'    && path === '/activities')               return handleGetActivities(env, true);
    if (method === 'GET'    && path === '/activities/admin')         return handleGetActivities(env, false);
    if (method === 'PUT'    && path === '/activities')               return handleSaveActivities(request, env);
    if (method === 'GET'    && path === '/room-updates')             return handleGetRoomUpdates(env, true);
    if (method === 'GET'    && path === '/room-updates/admin')       return handleGetRoomUpdates(env, false);
    if (method === 'PUT'    && path === '/room-updates')             return handleSaveRoomUpdates(request, env);

    return respond({ error: 'Not found.' }, 404, env);
  },
};
