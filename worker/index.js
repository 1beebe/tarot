// Cloudflare Worker entry for tarot.lbeebe.com.
// Static files are served by the Assets binding (./dist). This script only handles
// POST /api/event, a tiny cookie-free, zero-PII event counter stored in D1 (tarot-telemetry).
// Stored per event: timestamp, UTC day, event name, optional card_id / slot / target,
// coarse referrer host, coarse device type, and Cloudflare country code.
// Never stored: IP address, cookies, full URLs, user agent, or any identifier.

const EVENTS = new Set([
  "page_view",
  "card_drawn",
  "reading_completed",
  "card_modal_opened",
  "oracle_found",
  "redraw",
  "outbound_click",
]);

const CARD_IDS = new Set([
  "tinkerer", "architect", "two-selves", "swamp", "wanderer", "teacher",
  "night-owl", "speedrunner", "cofounder", "chronicler", "arcade", "host", "oracle",
]);

const BOT_UA = /bot|crawl|spider|slurp|headless|phantom|lighthouse|pagespeed|preview|facebookexternalhit|embedly|curl|wget|python-requests|python-urllib|go-http-client|node-fetch|axios|okhttp|java\/|libwww|scrapy|monitor|uptime|pingdom|statuscake|ahrefs|semrush|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot|anthropic|applebot|yandex|baiduspider|duckduckbot|bingbot|googlebot/i;

const SCHEMA = `CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  day TEXT NOT NULL,
  event TEXT NOT NULL,
  card_id TEXT,
  slot INTEGER,
  target TEXT,
  referrer_host TEXT,
  device TEXT,
  country TEXT
)`;

let schemaReady = null;

function noContent(extraHeaders) {
  return new Response(null, {
    status: 204,
    headers: Object.assign({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }, extraHeaders || {}),
  });
}

function deviceType(ua) {
  return /Mobi|Android|iPhone|iPad|iPod|Tablet|Silk|Kindle/i.test(ua) ? "mobile" : "desktop";
}

function cleanReferrerHost(value, ownHost) {
  if (typeof value !== "string") return null;
  const r = value.trim().toLowerCase().replace(/^www\./, "");
  if (!r || r === ownHost || r.length > 100) return null;
  return /^(utm:[a-z0-9][a-z0-9._-]{0,75}|[a-z0-9][a-z0-9.-]{0,98}[a-z0-9])$/.test(r) ? r : null;
}

function referrerHost(request, url, body) {
  const ownHost = url.hostname.toLowerCase();
  const fromBody = body ? cleanReferrerHost(body.referrer_host, ownHost) : null;
  if (fromBody) return fromBody;
  const ref = request.headers.get("Referer");
  if (!ref) return null;
  try {
    const host = new URL(ref).hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === ownHost) return null;
    return host.slice(0, 100);
  } catch (_err) {
    return null;
  }
}

function cleanCardId(value) {
  return typeof value === "string" && CARD_IDS.has(value) ? value : null;
}

function cleanSlot(value) {
  const n = Number(value);
  return n === 1 || n === 2 || n === 3 ? n : null;
}

function cleanTarget(value) {
  if (typeof value !== "string") return null;
  const t = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,79}$/.test(t) ? t : null;
}

async function recordEvent(request, env) {
  // Always answer 204 so the page never sees an error; silently drop anything unwanted.
  try {
    if (!env.DB) return noContent();

    const ua = request.headers.get("User-Agent") || "";
    if (!ua || BOT_UA.test(ua)) return noContent();
    if (request.headers.get("Sec-GPC") === "1" || request.headers.get("DNT") === "1") return noContent();

    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return noContent();

    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > 1024) return noContent();
    const text = await request.text();
    if (!text || text.length > 1024) return noContent();

    let body;
    try { body = JSON.parse(text); } catch (_err) { return noContent(); }
    if (!body || typeof body !== "object" || !EVENTS.has(body.event)) return noContent();

    const now = new Date();
    const country = request.cf && typeof request.cf.country === "string" ? request.cf.country.slice(0, 2) : null;

    if (!schemaReady) {
      schemaReady = env.DB.prepare(SCHEMA).run().catch((err) => { schemaReady = null; throw err; });
    }
    await schemaReady;

    await env.DB.prepare(
      "INSERT INTO events (ts, day, event, card_id, slot, target, referrer_host, device, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      now.toISOString(),
      now.toISOString().slice(0, 10),
      body.event,
      cleanCardId(body.card_id),
      cleanSlot(body.slot),
      cleanTarget(body.target),
      referrerHost(request, url, body),
      deviceType(ua),
      country
    ).run();
  } catch (_err) {
    // Telemetry must never break the site.
  }
  return noContent();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/event") {
      if (request.method === "POST") return recordEvent(request, env);
      return new Response(null, { status: 405, headers: { Allow: "POST", "X-Robots-Tag": "noindex" } });
    }
    if (url.pathname.startsWith("/api/")) {
      return new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });
    }
    // Everything else: static assets, exactly as before (public/_headers still applies).
    return env.ASSETS.fetch(request);
  },
};
