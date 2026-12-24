// Tiny, non-blocking event pings to /api/event on this same site.
// No cookies, no identifiers, no third parties. Every call is wrapped so it can
// never throw, delay, or change anything the visitor sees.

const ENDPOINT = "/api/event";
const NO_TRACK_KEY = "tarotTable.noTrack";

function isOptedOut() {
  try {
    const params = new URLSearchParams(window.location.search);
    const flag = params.get("notrack");
    if (flag === "1" || flag === "true") {
      localStorage.setItem(NO_TRACK_KEY, "1");
      params.delete("notrack");
      const qs = params.toString();
      const clean = window.location.pathname + (qs ? "?" + qs : "") + window.location.hash;
      if (window.history && window.history.replaceState) window.history.replaceState(null, "", clean);
      return true;
    }
    if (flag === "0" || flag === "false") {
      localStorage.removeItem(NO_TRACK_KEY);
      params.delete("notrack");
      const qs = params.toString();
      const clean = window.location.pathname + (qs ? "?" + qs : "") + window.location.hash;
      if (window.history && window.history.replaceState) window.history.replaceState(null, "", clean);
      return false;
    }
    return localStorage.getItem(NO_TRACK_KEY) === "1";
  } catch (_err) {
    return false;
  }
}

let cachedReferrer = undefined;
function coarseReferrer() {
  if (cachedReferrer !== undefined) return cachedReferrer;
  cachedReferrer = null;
  try {
    const params = new URLSearchParams(window.location.search);
    const utm = (params.get("utm_source") || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
    if (utm) {
      cachedReferrer = ("utm:" + utm).slice(0, 80);
      return cachedReferrer;
    }
    if (document.referrer) {
      const host = new URL(document.referrer).hostname.toLowerCase().replace(/^www\./, "");
      if (host && host !== window.location.hostname.toLowerCase()) {
        cachedReferrer = host.slice(0, 100);
        return cachedReferrer;
      }
    }
  } catch (_err) {}
  return cachedReferrer;
}

export function track(event, props) {
  try {
    if (isOptedOut()) return;
    const base = { event: event };
    const ref = coarseReferrer();
    if (ref) base.referrer_host = ref;
    const payload = JSON.stringify(Object.assign(base, props || {}));
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        const blob = new Blob([payload], { type: "application/json" });
        if (navigator.sendBeacon(ENDPOINT, blob)) return;
      } catch (_err) {
        // fall through to fetch
      }
    }
    if (typeof fetch === "function") {
      fetch(ENDPOINT, {
        method: "POST",
        body: payload,
        headers: { "Content-Type": "application/json" },
        keepalive: true,
        credentials: "omit",
      }).catch(function () {});
    }
  } catch (_err) {
    // Telemetry must never throw.
  }
}

// Turns an outbound href into a short, coarse target label.
export function outboundTarget(href) {
  try {
    if (!href) return null;
    if (/^mailto:/i.test(href)) return "contact";
    const url = new URL(href, window.location.href);
    if (!/^https?:$/.test(url.protocol)) return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host === window.location.hostname.toLowerCase()) return null;
    const path = url.pathname.replace(/\/+$/, "");
    if (host === "lbeebe.com" && path === "") return "lbeebe";
    if (host === "lbeebe.com" && path.indexOf("/portfolio") === 0) {
      return url.hash ? "portfolio_" + url.hash.slice(1).toLowerCase().replace(/[^a-z0-9_-]/g, "_") : "portfolio";
    }
    if (host === "interviewer.lbeebe.com") return "interviewer";
    if (host === "lbeebe.substack.com") return "substack";
    if (host === "github.com" || host === "1beebe.github.io") return "github";
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "linkedin";
    if (host === "shake.madewithremy.com") return "oracle_link";
    if (host === "muse.jhu.edu") return "wanderer_book";
    return host.slice(0, 80);
  } catch (_err) {
    return null;
  }
}
