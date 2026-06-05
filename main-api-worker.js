/**
 * LMHS CTE Waitlist Worker  —  main-api.lmhstech.com
 * KV Namespace binding:  WAITLIST
 * Environment variables:
 *   ALLOWED_ORIGIN   = https://lmhstech.com
 *   ADMIN_SECRET     = <long random secret>
 *   TURNSTILE_SECRET = <Cloudflare Turnstile secret key>
 *   SETTINGS_KV      = (bind the SETTINGS KV here too so we can read form config)
 *
 * Note: bind your SETTINGS KV namespace to this worker as "SETTINGS"
 *
 * Data collected: grade, schoolYear, courses (anonymous — no name or email)
 */

const SECURITY_HEADERS = {
  "X-Content-Type-Options":        "nosniff",
  "X-Frame-Options":               "DENY",
  "Referrer-Policy":               "strict-origin-when-cross-origin",
  "Permissions-Policy":            "geolocation=(), microphone=(), camera=()",
  "Strict-Transport-Security":     "max-age=31536000; includeSubDomains; preload",
  "Cache-Control":                 "no-store, no-cache, must-revalidate",
  "Content-Security-Policy":       "default-src 'none'",
};

const DEFAULT_COURSES = new Set([
  "Foundations of Programming",
  "Foundations of Web Design",
  "User Interface Design",
  "Web Scripting Fundamentals",
  "AP Computer Science",
  "Python Programming",
  "Minecraft EDU Python",
  "Codrones Python",
  "AI Projects",
]);
const DEFAULT_GRADES = new Set(["9","10","11","12"]);
const DEFAULT_YEARS  = new Set(["2026-2027","2027-2028","2028-2029","2029-2030"]);

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin":  env.ALLOWED_ORIGIN || "https://lmhstech.com",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age":       "86400",
  };
}

function respond(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(env), ...SECURITY_HEADERS },
  });
}

async function safeCompare(a, b) {
  const enc = new TextEncoder();
  const aKey = await crypto.subtle.importKey("raw", enc.encode(a), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bKey = await crypto.subtle.importKey("raw", enc.encode(b), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const [sigA, sigB] = await Promise.all([
    crypto.subtle.sign("HMAC", aKey, nonce),
    crypto.subtle.sign("HMAC", bKey, nonce),
  ]);
  const da = new Uint8Array(sigA), db = new Uint8Array(sigB);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

function sanitise(str, maxLen = 200) {
  if (typeof str !== "string") return "";
  return str.replace(/<[^>]*>/g, "").replace(/[^\x20-\x7E\u00C0-\u024F]/g, "").trim().slice(0, maxLen);
}

async function verifyTurnstile(token, ip, secret) {
  if (!secret) return true;
  const form = new FormData();
  form.append("secret", secret); form.append("response", token); form.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  return (await res.json()).success === true;
}

async function checkRateLimit(kv, ip, action, limit, windowSecs) {
  const key = `rl:${action}:${ip}`;
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - windowSecs;
  let record;
  try { const raw = await kv.get(key); record = raw ? JSON.parse(raw) : { timestamps: [] }; }
  catch { record = { timestamps: [] }; }
  record.timestamps = record.timestamps.filter(t => t > windowStart);
  if (record.timestamps.length >= limit) return false;
  record.timestamps.push(now);
  await kv.put(key, JSON.stringify(record), { expirationTtl: windowSecs + 10 });
  return true;
}

// Load allowed values from SETTINGS KV (falls back to hardcoded defaults)
async function getAllowedValues(env) {
  try {
    if (env.SETTINGS) {
      const [coursesRaw, gradesRaw, yearsRaw] = await Promise.all([
        env.SETTINGS.get('form:allowed-courses'),
        env.SETTINGS.get('form:allowed-grades'),
        env.SETTINGS.get('form:allowed-years'),
      ]);
      return {
        courses: coursesRaw ? new Set(JSON.parse(coursesRaw)) : DEFAULT_COURSES,
        grades:  gradesRaw  ? new Set(JSON.parse(gradesRaw))  : DEFAULT_GRADES,
        years:   yearsRaw   ? new Set(JSON.parse(yearsRaw))   : DEFAULT_YEARS,
      };
    }
  } catch {}
  return { courses: DEFAULT_COURSES, grades: DEFAULT_GRADES, years: DEFAULT_YEARS };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url    = new URL(request.url);
    const ip     = request.headers.get("CF-Connecting-IP") || "0.0.0.0";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...corsHeaders(env), ...SECURITY_HEADERS } });
    }

    const allowedOrigin = env.ALLOWED_ORIGIN || "https://lmhstech.com";
    if (request.method === "POST" && origin !== allowedOrigin) {
      return respond({ error: "Forbidden" }, 403, env);
    }

    // POST /waitlist — anonymous interest survey (no name/email collected)
    if (request.method === "POST" && url.pathname === "/waitlist") {
      const allowed = await checkRateLimit(env.WAITLIST, ip, "submit", 5, 3600);
      if (!allowed) return respond({ error: "Too many requests. Please try again later." }, 429, env);

      let body;
      try { body = await request.json(); } catch { return respond({ error: "Invalid request." }, 400, env); }

      // Honeypot check — bots that fill the hidden field get a fake success
      if (body.website !== "" && body.website !== undefined && body.website !== null) {
        return respond({ success: true, message: "Response logged!", id: crypto.randomUUID(), position: 1 }, 201, env);
      }

      const turnstileOk = await verifyTurnstile(sanitise(body.turnstileToken || "", 2048), ip, env.TURNSTILE_SECRET);
      if (!turnstileOk) return respond({ error: "Bot verification failed. Please refresh and try again." }, 403, env);

      // Grade and school year are optional but validated if provided
      const grade = sanitise(body.grade || "", 10);
      const year  = sanitise(body.schoolYear || "", 20);

      // Load allowed values dynamically from form config
      const { courses: allowedCourses, grades: allowedGrades, years: allowedYears } = await getAllowedValues(env);

      if (grade && !allowedGrades.has(grade)) return respond({ error: "Invalid grade selection." }, 400, env);
      if (year  && !allowedYears.has(year))   return respond({ error: "Invalid school year selection." }, 400, env);

      const rawCourses = Array.isArray(body.courses) ? body.courses : [];
      const courses = rawCourses.map(c => sanitise(c, 100)).filter(c => allowedCourses.has(c));

      // Custom field responses — sanitised, no strict whitelist
      const customResponses = {};
      if (body.customResponses && typeof body.customResponses === 'object') {
        for (const [k, v] of Object.entries(body.customResponses)) {
          const key = sanitise(k, 40);
          if (!key) continue;
          if (typeof v === 'string') customResponses[key] = sanitise(v, 500);
          else if (Array.isArray(v)) customResponses[key] = v.map(i => sanitise(String(i), 100)).filter(Boolean).slice(0, 20);
          else if (typeof v === 'boolean') customResponses[key] = v;
        }
      }

      const id = crypto.randomUUID();
      const entry = {
        id,
        // name/email intentionally omitted — anonymous survey only (1-240 compliance)
        grade,
        schoolYear: year,
        courses,
        customResponses,
        timestamp: new Date().toISOString(),
        country: request.headers.get("CF-IPCountry") || "unknown",
      };

      await env.WAITLIST.put(`entry:${id}`, JSON.stringify(entry));

      const countStr = await env.WAITLIST.get("meta:count");
      const count = parseInt(countStr || "0") + 1;
      await env.WAITLIST.put("meta:count", String(count));

      return respond({
        success: true,
        message: "Thanks for letting us know — your input helps shape the 2026–2027 classroom!",
        position: count,
      }, 201, env);
    }

    // GET /waitlist/count
    if (request.method === "GET" && url.pathname === "/waitlist/count") {
      const countStr = await env.WAITLIST.get("meta:count");
      return respond({ count: parseInt(countStr || "0") }, 200, env);
    }

    // GET /waitlist/admin
    if (request.method === "GET" && url.pathname === "/waitlist/admin") {
      const secret = request.headers.get("X-Admin-Secret") || "";
      const adminAllowed = await checkRateLimit(env.WAITLIST, ip, "admin", 20, 3600);
      if (!adminAllowed) return respond({ error: "Too many requests." }, 429, env);
      const adminSecret = env.ADMIN_SECRET || "";
      const match = adminSecret.length > 0 && await safeCompare(secret, adminSecret);
      if (!match) {
        await new Promise(r => setTimeout(r, 300 + Math.random() * 200));
        return respond({ error: "Unauthorized" }, 401, env);
      }
      const list = await env.WAITLIST.list({ prefix: "entry:" });
      const entries = await Promise.all(list.keys.map(async (k) => {
        const val = await env.WAITLIST.get(k.name);
        if (!val) return null;
        const e = JSON.parse(val); delete e.ip; return e;
      }));
      const sorted = entries.filter(Boolean).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
      return respond({ total: sorted.length, entries: sorted }, 200, env);
    }

    // DELETE /waitlist/admin/:id
    if (request.method === "DELETE" && url.pathname.startsWith("/waitlist/admin/")) {
      const secret = request.headers.get("X-Admin-Secret") || "";
      const adminSecret = env.ADMIN_SECRET || "";
      const match = adminSecret.length > 0 && await safeCompare(secret, adminSecret);
      if (!match) {
        await new Promise(r => setTimeout(r, 300 + Math.random() * 200));
        return respond({ error: "Unauthorized" }, 401, env);
      }
      const id = url.pathname.split("/").pop();
      if (!id || !/^[0-9a-f-]{36}$/.test(id)) return respond({ error: "Invalid ID" }, 400, env);
      const raw = await env.WAITLIST.get(`entry:${id}`);
      if (!raw) return respond({ error: "Not found" }, 404, env);
      const entry = JSON.parse(raw);
      await env.WAITLIST.delete(`entry:${id}`);
      // Note: no email dedup key to clean up (anonymous submissions don't have one)
      return respond({ success: true, deleted: id }, 200, env);
    }

    // GET /events — reads directly from SETTINGS KV (same data as settings-api)
    if (request.method === "GET" && url.pathname === "/events") {
      try {
        if (env.SETTINGS) {
          const raw = await env.SETTINGS.get('events:list');
          const events = raw ? JSON.parse(raw) : [];
          const now = Date.now();
          const upcoming = events
            .filter(ev => new Date(ev.date).getTime() >= now - 86400000)
            .sort((a, b) => new Date(a.date) - new Date(b.date));
          return respond({ events: upcoming }, 200, env);
        }
      } catch {}
      return respond({ events: [] }, 200, env);
    }

    return respond({ error: "Not found" }, 404, env);
  },
};
