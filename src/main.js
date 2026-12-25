import { CARD_BACK, CARDS, ENGINE, ORACLE, CARD_OPENED_KEY, READING_COUNT_KEY } from "./cards.js";
import { track, outboundTarget } from "./telemetry.js";

const SLIDE_MS = 450;
const FLIP_LIFT_MS = 240;
const FLIP_DROP_MS = 130;
const HERO_IN_MS = 820;
const HERO_HOLD_MS = 1600;
const HERO_OUT_MS = 740;
const REST_TILTS = [-2.2, 1.1, 2.4];
const DEAL_STAGGER_MS = 46;
const DEAL_BASE_MS = 70;

let deckOrder = [];
let drawn = [];
let idleTimer = null;
let lastNudgeIdx = -1;
let busy = false;
let dealToken = 0;
let resizeTimer = null;
let heroSkip = null;
let heroHolding = false;
let lockedWidth = 0;
let facesPreloadStarted = false;
const CARD_BACK_WAIT_MS = 350;

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const HAPTIC_CARD_PULL = 40;
const HAPTIC_CARD_REVEAL = [45, 55, 80];
const HAPTIC_TICK = 25;
const HAPTIC_DEDUPE_MS = 150;

let lastHapticAt = 0;
const decodedImages = new Map();

function canVibrate() {
  return typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
}

function iosHapticFallback() {
  try {
    let sw = document.getElementById("ios-haptic-switch");
    if (!sw) {
      sw = document.createElement("input");
      sw.type = "checkbox";
      sw.setAttribute("switch", "");
      sw.id = "ios-haptic-switch";
      sw.className = "ios-haptic-switch";
      sw.setAttribute("aria-hidden", "true");
      sw.tabIndex = -1;
      document.body.appendChild(sw);
    }
    sw.checked = !sw.checked;
  } catch (_err) {
    // iOS fallback must never throw.
  }
}

function haptic(pattern) {
  if (pattern == null) return;
  const now = Date.now();
  if (now - lastHapticAt < HAPTIC_DEDUPE_MS) return;
  lastHapticAt = now;
  try {
    if (canVibrate()) {
      navigator.vibrate(pattern);
      return;
    }
    iosHapticFallback();
  } catch (_err) {
    // Unsupported browsers, including iOS Safari, must never throw.
  }
}

function bindTapHaptic(el, patternOrFn) {
  el.addEventListener("pointerdown", function(e) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    haptic(typeof patternOrFn === "function" ? patternOrFn() : patternOrFn);
  });
}

function decodeImage(src) {
  if (decodedImages.has(src)) return decodedImages.get(src);
  const img = new Image();
  img.src = src;
  const ready = (typeof img.decode === "function" ? img.decode() : Promise.resolve()).catch(function() {});
  decodedImages.set(src, ready);
  return ready;
}

function isMobile() {
  return window.innerWidth <= 640;
}

function nextFrame() {
  return new Promise(function(resolve) {
    requestAnimationFrame(function() { requestAnimationFrame(resolve); });
  });
}

function bezierCoord(t, a, b) {
  return 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
}

function easeWeight(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let guess = t;
  for (let i = 0; i < 6; i++) {
    const x = bezierCoord(guess, 0.22, 0.36) - t;
    const dx = 3 * (1 - guess) * (1 - guess) * 0.22 + 6 * (1 - guess) * guess * (0.36 - 0.22) + 3 * guess * guess * (1 - 0.36);
    if (Math.abs(dx) < 1e-5) break;
    guess = Math.min(1, Math.max(0, guess - x / dx));
  }
  return bezierCoord(guess, 1, 1);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function easeInCubic(t) {
  return t * t * t;
}

(function seedDust() {
  const layer = document.getElementById("starlight-layer");
  const pts = [
    [8,14,1.6,7,0],[16,28,1.2,9,1.2],[24,11,1.8,6,2.5],[38,19,1.1,8,0.8],
    [52,12,1.5,10,3.1],[66,22,1.2,7,1.7],[78,13,1.7,8,2.2],[91,24,1.3,6,0.4],
    [12,72,1.4,9,2.8],[26,82,1.1,7,1.1],[74,80,1.5,8,0.6],[88,70,1.3,10,2.1],
    [45,86,1.2,7,3.4],[61,84,1.4,9,1.5],[5,48,1.5,8,2.0],[95,46,1.6,7,0.9],
    [32,38,1.1,9,2.7],[69,36,1.2,8,1.4],[19,60,1.3,10,0.3],[83,58,1.2,7,3.0]
  ];
  pts.forEach(function(p) {
    const d = document.createElement("span");
    d.className = "dust-dot";
    d.style.left = p[0] + "%";
    d.style.top = p[1] + "%";
    d.style.width = p[2] + "px";
    d.style.height = p[2] + "px";
    d.style.setProperty("--dur", p[3] + "s");
    d.style.setProperty("--del", p[4] + "s");
    layer.appendChild(d);
  });
})();

function readingCount() {
  return parseInt(storageGet(READING_COUNT_KEY) || "0", 10) || 0;
}

function warmOracleFace() {
  if (!ORACLE || readingCount() < 1) return;
  decodeImage(ORACLE.face);
}

function scheduleFacePreload() {
  const start = function() {
    if (facesPreloadStarted) return;
    facesPreloadStarted = true;
    warmOracleFace();
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(start, { timeout: 900 });
  } else {
    setTimeout(start, 480);
  }
}

function waitForCardBack() {
  const imgs = Array.from(document.querySelectorAll(".spray-card img"));
  const decoded = Promise.all([
    decodeImage(CARD_BACK),
    Promise.all(imgs.map(function(img) {
      if (typeof img.decode === "function") return img.decode().catch(function() {});
      if (img.complete) return Promise.resolve();
      return new Promise(function(resolve) {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    }))
  ]);
  const fallback = new Promise(function(resolve) {
    setTimeout(resolve, CARD_BACK_WAIT_MS);
  });
  return Promise.race([decoded, fallback]);
}

function waitForCinzel() {
  if (!document.fonts || typeof document.fonts.load !== "function") return Promise.resolve();
  const loaded = Promise.all([
    document.fonts.load('500 12.5px "Cinzel"'),
    document.fonts.load('700 12px "Cinzel"')
  ]).catch(function() {});
  const fallback = new Promise(function(resolve) {
    setTimeout(resolve, CARD_BACK_WAIT_MS);
  });
  return Promise.race([loaded, fallback]);
}

function pinFanTops() {
  const canvas = document.querySelector(".table-canvas");
  const height = canvas ? canvas.clientHeight : window.innerHeight;
  const mobile = isMobile();
  const root = document.documentElement;
  root.style.setProperty("--fan-top", (height * (mobile ? 0.54 : 0.53)).toFixed(1) + "px");
  root.style.setProperty("--fan-top-picking", (height * (mobile ? 0.76 : 0.78)).toFixed(1) + "px");
  root.style.setProperty("--fan-top-revealed", (height * (mobile ? 1.12 : 1.18)).toFixed(1) + "px");
  lockedWidth = window.innerWidth;
}

function markFontsReady() {
  document.documentElement.classList.remove("fonts-pending");
}

function holdLayoutStill(container) {
  container.classList.add("no-transition");
  document.body.classList.add("no-transition");
}

function releaseLayoutStill(container) {
  requestAnimationFrame(function() {
    requestAnimationFrame(function() {
      container.classList.remove("no-transition");
      document.body.classList.remove("no-transition");
    });
  });
}

function frameSvg(num, title) {
  const longTitle = title === "THE SWAMP NATURALIST";
  const titleSize = longTitle ? "8.5" : "9.84";
  const titleSpacing = longTitle ? "1.36" : "1.97";
  return (
    '<svg class="tarot-frame" viewBox="0 0 220 352" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
      '<text class="tarot-num" x="110" y="25.6" text-anchor="middle" font-family="Cinzel, serif" font-weight="700" font-size="12.74" letter-spacing="1.53" fill="#171412">' + escapeHtml(num) + "</text>" +
      '<line x1="85.84" y1="311" x2="105.52" y2="311" stroke="#171412" stroke-width="0.58"/>' +
      '<rect x="108.27" y="309.27" width="3.47" height="3.47" fill="#171412" transform="rotate(45 110 311)"/>' +
      '<line x1="114.48" y1="311" x2="134.16" y2="311" stroke="#171412" stroke-width="0.58"/>' +
      '<text class="tarot-title" x="110" y="329" text-anchor="middle" font-family="Cinzel, serif" font-weight="700" font-size="' + titleSize + '" letter-spacing="' + titleSpacing + '" fill="#171412">' + escapeHtml(title) + "</text>" +
      '<rect x="5.79" y="5.79" width="208.42" height="340.42" rx="3.47" fill="none" stroke="#171412" stroke-width="0.93"/>' +
    "</svg>"
  );
}

function faceSrcset(card) {
  if (isMobile()) return card.faceMobile + " 480w";
  return card.faceDesktop + " 720w";
}

function cardFaceMarkup(card, lazy) {
  const mobile = isMobile();
  return (
    '<div class="tarot-face">' +
      '<img class="tarot-art" src="' + card.face + '" srcset="' + faceSrcset(card) + '" sizes="' + (mobile ? "84vw" : "280px") + '" width="' + (mobile ? "480" : "720") + '" height="' + (mobile ? "640" : "960") + '" alt="' + escapeHtml(card.name) + '" draggable="false" decoding="async" loading="' + (lazy ? "lazy" : "eager") + '">' +
      frameSvg(card.num, card.name) +
    "</div>"
  );
}

function cardMarkup(card) {
  return (
    '<div class="card-side back"><img src="' + CARD_BACK + '" alt="" draggable="false" decoding="async" width="520" height="832"></div>' +
    '<div class="card-side front">' + cardFaceMarkup(card) + "</div>" +
    '<div class="card-sheen" aria-hidden="true"></div>'
  );
}

function poseFor(idx, total, container) {
  const microRot = [-0.8, 0.9, -0.5, 1.1, -0.7, 0.4, -0.9, 0.8, -0.4, 1.0, -0.6, 0.7];
  const microY = [1.5, -1.5, 1, -1.5, 1.5, -1, 1, -1.5, 1.5, -1, 1.5, -1];
  const cardW = container.querySelector(".spray-card")
    ? container.querySelector(".spray-card").offsetWidth
    : (isMobile() ? Math.min(88, window.innerWidth * 0.232) : 160);
  const cardH = cardW * 1.6;
  const cw = container.clientWidth;

  if (isMobile()) {
    const topCount = Math.ceil(total / 2);
    const row = idx < topCount ? 0 : 1;
    const col = row === 0 ? idx : idx - topCount;
    const rowLen = row === 0 ? topCount : Math.max(1, total - topCount);
    const margin = 10;
    const usable = Math.max(cardW, cw - margin * 2);
    const step = rowLen > 1 ? (usable - cardW) / (rowLen - 1) : 0;
    const x = rowLen === 1 ? (cw - cardW) / 2 : margin + col * step;
    const t = rowLen > 1 ? col / (rowLen - 1) : 0.5;
    const centered = t - 0.5;
    const rot = centered * (row === 0 ? 14 : 12) + microRot[idx % microRot.length];
    const arch = centered * centered * 16;
    const y = row * (cardH * 0.78) + arch + microY[idx % microY.length];
    return { x: x, y: y, rot: rot };
  }

  const t = total > 1 ? idx / (total - 1) : 0.5;
  const centered = t - 0.5;
  const centerX = cw * (0.07 + t * 0.86);
  const x = centerX - cardW / 2;
  const rot = centered * 28 + microRot[idx % microRot.length];
  const y = (centered * centered) * 148 + microY[idx % microY.length];
  return { x: x, y: y, rot: rot };
}

function applyPose(btn, pose, idx) {
  btn.style.setProperty("--x", pose.x.toFixed(1) + "px");
  btn.style.setProperty("--y", pose.y.toFixed(1) + "px");
  btn.style.setProperty("--rot", pose.rot.toFixed(2) + "deg");
  btn.style.setProperty("--exit-i", String(idx));
  btn.style.zIndex = String(10 + idx);
}

function stackOffsets(btn, container) {
  const cardW = btn.offsetWidth;
  const cardH = btn.offsetHeight;
  const poseX = parseFloat(btn.style.getPropertyValue("--x")) || 0;
  const poseY = parseFloat(btn.style.getPropertyValue("--y")) || 0;
  const topPad = isMobile() ? 8 : 20;
  const stackX = (container.clientWidth - cardW) / 2 - poseX;
  const stackY = (container.clientHeight - cardH) / 2 - topPad - poseY;
  btn.style.setProperty("--stack-x", stackX.toFixed(1) + "px");
  btn.style.setProperty("--stack-y", stackY.toFixed(1) + "px");
}

function layoutSpray() {
  const container = document.getElementById("spray-container");
  const cards = Array.from(container.querySelectorAll(".spray-card:not(.drawn)"));
  cards.forEach(function(btn, idx) {
    applyPose(btn, poseFor(idx, cards.length, container), idx);
    stackOffsets(btn, container);
  });
}

function bindPress(btn) {
  const clear = function() { btn.classList.remove("is-pressed"); };
  btn.addEventListener("pointerdown", function(e) {
    if (btn.classList.contains("drawn") || busy) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const card = CARDS.find(function(item) { return item.id === btn.dataset.id; });
    if (card) decodeImage(card.face);
    btn.classList.add("is-pressed");
    if (e.pointerType === "mouse") {
      const rect = btn.getBoundingClientRect();
      const px = (e.clientX - rect.left) / rect.width - 0.5;
      const py = (e.clientY - rect.top) / rect.height - 0.5;
      btn.style.setProperty("--tilt-y", (px * 10).toFixed(2) + "deg");
      btn.style.setProperty("--tilt-x", (-py * 8).toFixed(2) + "deg");
    }
  });
  btn.addEventListener("pointerup", function() {
    requestAnimationFrame(function() {
      if (!btn.classList.contains("drawn")) clear();
    });
  });
  btn.addEventListener("pointercancel", function() {
    clear();
  });
  btn.addEventListener("pointerleave", function(e) {
    if (e.pointerType === "mouse" && !btn.classList.contains("drawn")) clear();
  });
}

function renderSpray(animateDeal) {
  const container = document.getElementById("spray-container");
  container.innerHTML = "";
  const token = ++dealToken;

  deckOrder.forEach(function(card, idx) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "spray-card" + (animateDeal && !reduceMotion ? " is-stacked" : "");
    btn.dataset.id = card.id;
    btn.setAttribute("aria-label", "Draw tarot card " + (idx + 1));
    btn.innerHTML = '<img src="' + CARD_BACK + '" alt="" draggable="false" decoding="async" fetchpriority="high" width="520" height="832">';
    bindTapHaptic(btn, function() {
      if (busy || drawn.length >= 3 || btn.classList.contains("drawn") ||
          drawn.some(function(c) { return c.id === card.id; })) return null;
      return drawn.length >= 2 ? HAPTIC_CARD_REVEAL : HAPTIC_CARD_PULL;
    });
    btn.addEventListener("click", function() {
      pickCard(card, btn);
    });
    bindPress(btn);
    container.appendChild(btn);
  });

  layoutSpray();

  const cards = Array.from(container.querySelectorAll(".spray-card"));
  cards.forEach(function(btn, idx) {
    const stackRot = ((idx % 5) - 2) * 1.4;
    btn.style.setProperty("--stack-rot", stackRot.toFixed(2) + "deg");
  });

  if (!animateDeal || reduceMotion) return;

  requestAnimationFrame(function() {
    cards.forEach(function(btn, idx) {
      setTimeout(function() {
        if (token !== dealToken) return;
        btn.classList.remove("is-stacked");
      }, DEAL_BASE_MS + idx * DEAL_STAGGER_MS);
    });
  });
}

function startIdleNudge() {
  stopIdleNudge();
  idleTimer = setInterval(function() {
    if (drawn.length > 0 || busy) { stopIdleNudge(); return; }
    const cards = Array.from(document.querySelectorAll(".spray-card:not(.drawn):not(.is-stacked)"));
    if (!cards.length) return;
    cards.forEach(function(c) { c.classList.remove("is-nudging"); });
    let nextIdx = Math.floor(Math.random() * cards.length);
    if (nextIdx === lastNudgeIdx) nextIdx = (nextIdx + 3) % cards.length;
    lastNudgeIdx = nextIdx;
    const chosen = cards[nextIdx];
    chosen.classList.add("is-nudging");
    setTimeout(function() { chosen.classList.remove("is-nudging"); }, 1450);
  }, 2700);
}

function stopIdleNudge() {
  if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
  document.querySelectorAll(".spray-card.is-nudging").forEach(function(c) {
    c.classList.remove("is-nudging");
  });
}

function shuffleDeck() {
  deckOrder = CARDS.slice();
  for (let i = deckOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = deckOrder[i];
    deckOrder[i] = deckOrder[j];
    deckOrder[j] = tmp;
  }
}

function resetSlots() {
  for (let i = 0; i < 3; i++) {
    document.getElementById("star-" + i).classList.remove("lit");
    const slot = document.getElementById("slot-" + i);
    slot.classList.remove("has-card", "is-awaiting");
    slot.innerHTML = "";
  }
  document.getElementById("reading-body").innerHTML = "";
  document.getElementById("reading-whisper").hidden = true;
  hideSpreadCue(true);
  hideOraclePeek();
  document.body.classList.remove("has-oracle");
  document.querySelectorAll(".spray-card.is-friction").forEach(function(card) {
    card.classList.remove("is-friction");
  });
}

function shuffleAndReset() {
  stopIdleNudge();
  busy = false;
  heroHolding = false;
  heroSkip = null;
  window.__heroHolding = false;
  setHeroVeil(false);
  document.querySelectorAll(".flight-card").forEach(function(flyer) { flyer.remove(); });
  drawn = [];
  spreadCueDismissed = false;
  document.body.classList.remove("state-picking", "state-revealed");
  document.documentElement.classList.remove("state-revealed");
  document.getElementById("reading-area").setAttribute("aria-hidden", "true");
  window.scrollTo(0, 0);
  shuffleDeck();
  resetSlots();
  renderSpray(true);
  startIdleNudge();
  warmOracleFace();
}

async function bootTable() {
  const container = document.getElementById("spray-container");
  pinFanTops();
  holdLayoutStill(container);
  shuffleDeck();
  resetSlots();
  renderSpray(false);
  layoutSpray();
  decodeImage(CARD_BACK);
  await Promise.all([waitForCardBack(), waitForCinzel()]);
  markFontsReady();
  pinFanTops();
  layoutSpray();
  await nextFrame();
  container.classList.remove("no-transition");
  document.body.classList.remove("no-transition");
  await nextFrame();
  container.classList.add("is-ready");
  window.__tarotReady = true;
  startIdleNudge();
  scheduleFacePreload();
}

function titleCase(str) {
  return str.toLowerCase().replace(/\b\w/g, function(c) { return c.toUpperCase(); });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function storageGet(key) {
  try { return localStorage.getItem(key); } catch (_err) { return null; }
}

function storageSet(key, value) {
  try { localStorage.setItem(key, value); } catch (_err) {}
}

let openedThisVisit = false;

function cardOpened() {
  return openedThisVisit || storageGet(CARD_OPENED_KEY) === "1";
}

function markCardOpened() {
  openedThisVisit = true;
  document.querySelectorAll(".reveal-slot .card-sheen").forEach(el => el.remove());
  storageSet(CARD_OPENED_KEY, "1");
  const whisper = document.getElementById("reading-whisper");
  if (whisper) whisper.hidden = true;
  dismissSpreadCue();
}

let spreadCueDismissed = false;
let spreadCueTimer = null;
let spreadCueHideTimer = null;

function clearSpreadCueTimers() {
  if (spreadCueTimer) {
    clearTimeout(spreadCueTimer);
    spreadCueTimer = null;
  }
  if (spreadCueHideTimer) {
    clearTimeout(spreadCueHideTimer);
    spreadCueHideTimer = null;
  }
}

function hideSpreadCue(immediate) {
  const cue = document.getElementById("spread-cue");
  if (!cue) return;
  clearSpreadCueTimers();
  if (immediate || reduceMotion || cue.hidden) {
    cue.classList.remove("is-visible", "is-leaving");
    cue.hidden = true;
    return;
  }
  cue.classList.remove("is-visible");
  cue.classList.add("is-leaving");
  spreadCueHideTimer = setTimeout(function() {
    cue.hidden = true;
    cue.classList.remove("is-leaving");
    spreadCueHideTimer = null;
  }, 400);
}

function showSpreadCue() {
  const cue = document.getElementById("spread-cue");
  if (!cue || spreadCueDismissed) return;
  clearSpreadCueTimers();
  cue.hidden = false;
  cue.classList.remove("is-leaving", "is-visible");
  if (reduceMotion) {
    cue.classList.add("is-visible");
    return;
  }
  // Fade in with the first warm-gold foil pass (~1.4s after the spread settles).
  spreadCueTimer = setTimeout(function() {
    spreadCueTimer = null;
    if (spreadCueDismissed || cue.hidden) return;
    cue.classList.add("is-visible");
  }, 1400);
}

function dismissSpreadCue() {
  spreadCueDismissed = true;
  hideSpreadCue(false);
}

function bumpReadingCount() {
  const next = (parseInt(storageGet(READING_COUNT_KEY) || "0", 10) || 0) + 1;
  storageSet(READING_COUNT_KEY, String(next));
  return next;
}

function doorAnchorMarkup(link, label) {
  const safeLabel = escapeHtml(label || "");
  if (/^https?:/i.test(link)) {
    return '<a class="door-link" href="' + escapeHtml(link) + '" target="_blank" rel="noopener noreferrer">' + safeLabel + "</a>";
  }
  return '<a class="door-link" href="' + escapeHtml(link) + '">' + safeLabel + "</a>";
}

function doorLinkMarkup(card) {
  const ligaya = card.ligaya || {};
  const link = ligaya.link || "";
  const parts = [];
  if (!link || link === "#shake-placeholder" || ligaya.linkPlaceholder) {
    parts.push('<span class="door-soon">Coming soon</span>');
  } else {
    parts.push(doorAnchorMarkup(link, ligaya.linkLabel || ""));
  }
  if (ligaya.secondaryLink) {
    parts.push(doorAnchorMarkup(ligaya.secondaryLink, ligaya.secondaryLinkLabel || ""));
  }
  return '<div class="door-links">' + parts.join("") + "</div>";
}

function guidebookInsertMarkup(card) {
  const ligaya = card.ligaya || {};
  return (
    '<p class="story-keywords">' + escapeHtml(ligaya.keywords || "") + "</p>" +
    '<p class="story-origin">' + escapeHtml(ligaya.story || "") + "</p>"
  );
}

function doorMarkup(card, doorId) {
  const inline = doorId === "oracle-door";
  return (
    '<div class="card-door" id="' + doorId + '" data-card-id="' + escapeHtml(card.id) + '">' +
      '<button type="button" class="door-toggle" aria-expanded="false"' +
        (inline ? ' aria-controls="' + doorId + '-panel"' : ' aria-haspopup="dialog"') + ">" +
        escapeHtml(ENGINE.labels.cardStory) +
      "</button>" +
      (inline
        ? '<div class="door-panel" id="' + doorId + '-panel" hidden>' +
            guidebookInsertMarkup(card) +
            doorLinkMarkup(card) +
          "</div>"
        : "") +
    "</div>"
  );
}

function bindDoor(root) {
  const toggle = root.querySelector(".door-toggle");
  if (!toggle) return;
  bindTapHaptic(toggle, HAPTIC_TICK);
  toggle.addEventListener("click", function() {
    if (root.id === "oracle-door") {
      const panel = root.querySelector(".door-panel");
      if (!panel) return;
      const open = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", open ? "false" : "true");
      panel.hidden = open;
      root.classList.toggle("is-open", !open);
      if (!open) markCardOpened();
      return;
    }
    openDoor(root.id);
  });
}

function openDoor(doorId) {
  const root = document.getElementById(doorId);
  const cardId = root && root.dataset.cardId;
  const card = cardId === "oracle" ? ORACLE : drawn.find(function(item) { return item.id === cardId; });
  if (card) openStory(card);
}

function quietCardTitle(card) {
  return card.num + " · " + titleCase(card.name);
}

function suitHinge(fromSuit, toSuit) {
  return ENGINE.suitHinges[fromSuit + "-" + toSuit] || "";
}

function readingParagraph(cards) {
  return cards[0].mirror.present + " " + suitHinge(cards[0].suit, cards[1].suit) + cards[1].mirror.heart + " " + cards[2].mirror.future;
}

function synthesizeReading(cards) {
  const doors = cards.map(function(card, idx) {
    const sep = idx ? '<span class="reading-door-sep" aria-hidden="true">·</span>' : "";
    return (
      sep +
      '<button type="button" class="reading-door-link" id="door-' + idx + '" data-card-id="' + escapeHtml(card.id) + '" aria-label="' +
        escapeHtml(quietCardTitle(card) + ". Read the story") + '">' +
        '<span class="reading-door-name">' + escapeHtml(quietCardTitle(card)) + "</span>" +
        '<span class="reading-story-cue">Read the story →</span>' +
      "</button>"
    );
  }).join("");
  document.getElementById("reading-body").innerHTML =
    '<p class="reading-copy">' + escapeHtml(readingParagraph(cards)) + "</p>" +
    '<p class="reading-question">' + escapeHtml(cards[2].mirror.question) + "</p>" +
    '<div class="reading-doors">' + doors + "</div>";
  document.querySelectorAll("#reading-body .reading-door-link").forEach(function(btn) {
    bindTapHaptic(btn, HAPTIC_TICK);
    btn.addEventListener("click", function() {
      openDoor(btn.id);
    });
  });
}

function hideOraclePeek() {
  const peek = document.getElementById("oracle-peek");
  if (!peek) return;
  peek.hidden = true;
  peek.innerHTML = "";
  peek.style.left = "";
  peek.style.top = "";
  if (peek.parentElement) peek.parentElement.style.marginBottom = "";
  document.body.classList.remove("has-oracle");
}

function placeOraclePeek() {
  const peek = document.getElementById("oracle-peek");
  const slot = document.getElementById("slot-2");
  const stage = peek && peek.parentElement;
  if (!peek || peek.hidden || !slot || !stage) return;
  const previousTransition = peek.style.transition;
  peek.style.transition = "none";
  peek.style.transform = "";
  const stageRect = stage.getBoundingClientRect();
  const slotRect = slot.getBoundingClientRect();
  const cardW = slot.offsetWidth || slotRect.width;
  const cardH = slot.offsetHeight || slotRect.height;
  const mobile = window.innerWidth <= 640;
  // Oracle is a full card of the same deck, scaled to card 3, tucked underneath it.
  const w = Math.round(cardW * (mobile ? 0.96 : 0.92));
  const h = Math.round(w * 1.6);
  peek.style.width = w + "px";
  peek.style.height = h + "px";
  // Negative angle: the bottom-right corner swings out to the right and down.
  const deg = mobile ? -13 : -12;
  const a = deg * Math.PI / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // How far the exposed corner sticks out past card 3's bottom-right corner.
  const outX = mobile ? 13 : 26;
  const outY = mobile ? 30 : 42;
  // Card 3 rests tilted (--rest-tilt 2.4deg), so its corner sits slightly lower than the slot box.
  const tilt = 2.4 * Math.PI / 180;
  const cornerX = slotRect.left + slotRect.width / 2 + (cardW / 2) * Math.cos(tilt) - (cardH / 2) * Math.sin(tilt);
  const cornerY = slotRect.top + slotRect.height / 2 + (cardW / 2) * Math.sin(tilt) + (cardH / 2) * Math.cos(tilt);
  // Bottom-right corner of the peek, relative to its centre, after rotation.
  const brX = (w / 2) * cos - (h / 2) * sin;
  const brY = (w / 2) * sin + (h / 2) * cos;
  const cx = cornerX + outX - brX;
  const cy = cornerY + outY - brY;
  peek.style.left = (cx - w / 2 - stageRect.left).toFixed(1) + "px";
  peek.style.top = (cy - h / 2 - stageRect.top).toFixed(1) + "px";
  peek.style.setProperty("--peek-rot", deg + "deg");
  void peek.offsetWidth;
  // Keep the peek's upper-left corner hidden under card 3 so nothing shows in the gap beside card 2,
  // without letting the exposed corner run past the edge of the screen.
  const cardEl = slot.querySelector(".card-3d") || slot;
  const cardRect = cardEl.getBoundingClientRect();
  let placedNow = peek.getBoundingClientRect();
  const hideLeft = (cardRect.left + 4) - placedNow.left;
  const roomRight = (document.documentElement.clientWidth - 6) - placedNow.right;
  const shiftX = Math.max(0, Math.min(hideLeft, roomRight));
  if (shiftX > 0) {
    peek.style.left = (parseFloat(peek.style.left) + shiftX).toFixed(1) + "px";
    void peek.offsetWidth;
  }
  // Keep the reading clear of the exposed corner (and its tap area) on every size.
  const placed = peek.getBoundingClientRect();
  const stageAfter = stage.getBoundingClientRect();
  const clearance = Math.ceil(placed.bottom - stageAfter.bottom + (mobile ? 22 : 18));
  stage.style.marginBottom = Math.max(clearance, 0) + "px";
  peek.style.transition = previousTransition;
}

function showOraclePeek() {
  const peek = document.getElementById("oracle-peek");
  if (!peek || !ORACLE) return;
  peek.hidden = false;
  peek.innerHTML = '<img class="oracle-peek-back" src="' + CARD_BACK + '" alt="" draggable="false" decoding="async" width="520" height="832">';
  document.body.classList.add("has-oracle");
  placeOraclePeek();
}

function oracleInsertMarkup(card) {
  const ligaya = card.ligaya || {};
  return (
    '<div class="card-door oracle-insert" id="oracle-door" data-card-id="oracle">' +
      guidebookInsertMarkup(card) +
      '<div class="story-links">' +
        '<a class="story-link" href="' + escapeHtml(ligaya.link || "") + '" target="_blank" rel="noopener noreferrer">' +
          escapeHtml(ligaya.linkLabel || "") +
        "</a>" +
      "</div>" +
    "</div>"
  );
}

function openOracle() {
  if (!ORACLE || drawn.length < 3) return;
  document.getElementById("oracle-visual").innerHTML = cardFaceMarkup(ORACLE);
  document.getElementById("oracle-found").textContent = ENGINE.labels.oracleFound;
  document.getElementById("oracle-note").textContent = ORACLE.mirror.note;
  document.getElementById("oracle-question").textContent = ORACLE.mirror.question;
  const door = document.getElementById("oracle-door");
  door.outerHTML = oracleInsertMarkup(ORACLE);
  markCardOpened();
  openOverlay("oracle-overlay");
  track("oracle_found", { card_id: "oracle" });
  document.getElementById("oracle-close").focus();
}

function settleReading() {
  const count = bumpReadingCount();
  track("reading_completed");
  synthesizeReading(drawn);
  const whisper = document.getElementById("reading-whisper");
  whisper.hidden = cardOpened();
  document.body.classList.remove("state-picking");
  document.body.classList.add("state-revealed");
  document.documentElement.classList.add("state-revealed");
  document.getElementById("reading-area").setAttribute("aria-hidden", "false");
  if (count >= 2) showOraclePeek();
  else hideOraclePeek();
}

function readCardPose(btn) {
  const rect = btn.getBoundingClientRect();
  const pressed = btn.classList.contains("is-pressed");
  const scale = pressed ? 1.035 : 1;
  const width = btn.offsetWidth * scale;
  const height = btn.offsetHeight * scale;
  const rot = (parseFloat(btn.style.getPropertyValue("--rot")) || 0) * (pressed ? 0.4 : 1);
  return {
    left: rect.left + rect.width / 2 - width / 2,
    top: rect.top + rect.height / 2 - height / 2,
    width: width,
    height: height,
    rot: rot
  };
}

// The flyer rotates and scales around its center (see .flight-card in styles.css),
// so the translation is offset by half the difference between the pose size and the
// flyer's own layout size. Poses describe the visual top-left corner.
function flightTransform(pose, flyer) {
  const scale = pose.width / flyer.offsetWidth;
  const dx = (pose.width - flyer.offsetWidth) / 2;
  const dy = ((pose.width / flyer.offsetWidth) * flyer.offsetHeight - flyer.offsetHeight) / 2;
  return "translate3d(" + (pose.left + dx).toFixed(2) + "px, " + (pose.top + dy).toFixed(2) + "px, 0) rotate(" +
    pose.rot.toFixed(2) + "deg) scale(" + scale.toFixed(4) + ")";
}

function placeFlightCard(fromPose, destW, destH, card) {
  const flyer = document.createElement("div");
  flyer.className = "flight-card";
  flyer.style.width = destW + "px";
  flyer.style.height = destH + "px";
  flyer.innerHTML = '<div class="card-3d is-lifting">' + cardMarkup(card) + "</div>";
  document.body.appendChild(flyer);
  // Set the transform after insertion so offsetWidth/offsetHeight are measurable.
  flyer.style.transform = flightTransform(fromPose, flyer);
  return flyer;
}

function heroTarget() {
  const mobile = window.innerWidth <= 640;
  const maxH = window.innerHeight * (mobile ? 0.66 : 0.55);
  const maxW = window.innerWidth * (mobile ? 0.78 : 0.46);
  let height = maxH;
  let width = height * (220 / 352);
  if (width > maxW) {
    width = maxW;
    height = width * (352 / 220);
  }
  return {
    left: (window.innerWidth - width) / 2,
    top: (window.innerHeight - height) / 2,
    width: width,
    height: height,
    rot: 0
  };
}

function ensureHeroVeil() {
  let veil = document.getElementById("hero-veil");
  if (!veil) {
    veil = document.createElement("div");
    veil.id = "hero-veil";
    veil.className = "hero-veil";
    veil.setAttribute("aria-hidden", "true");
    document.body.appendChild(veil);
  }
  return veil;
}

function setHeroVeil(on) {
  const veil = ensureHeroVeil();
  veil.classList.toggle("is-on", !!on);
  document.body.classList.toggle("state-hero", !!on);
}

function requestHeroSkip() {
  if (heroHolding && typeof heroSkip === "function") heroSkip();
}

function poseFromFlyer(flyer, destW) {
  const rect = flyer.getBoundingClientRect();
  const scale = rect.width / destW;
  return {
    left: rect.left,
    top: rect.top,
    width: destW * scale,
    rot: 0
  };
}

function animatePose(flyer, fromPose, toPose, duration, arc, easeFn) {
  const destW = flyer.offsetWidth;
  const ease = easeFn || easeWeight;
  return new Promise(function(resolve) {
    const started = performance.now();
    function frame(now) {
      const t = Math.min(1, (now - started) / duration);
      const e = ease(t);
      const lift = arc ? Math.sin(Math.PI * e) * arc : 0;
      const pose = {
        left: lerp(fromPose.left, toPose.left, e),
        top: lerp(fromPose.top, toPose.top, e) - lift,
        width: lerp(fromPose.width, toPose.width, e),
        rot: lerp(fromPose.rot, toPose.rot || 0, e)
      };
      flyer.style.transform = flightTransform(pose, flyer);
      flyer._pose = pose;
      if (t < 1) requestAnimationFrame(frame);
      else {
        flyer.style.transform = flightTransform(toPose, flyer);
        flyer._pose = toPose;
        resolve(toPose);
      }
    }
    requestAnimationFrame(frame);
  });
}

function holdHero(flyer, heroPose) {
  const destW = flyer.offsetWidth;
  heroHolding = true;
  window.__heroHolding = true;
  return new Promise(function(resolve) {
    let done = false;
    const started = performance.now();
    function finish() {
      if (done) return;
      done = true;
      heroHolding = false;
      window.__heroHolding = false;
      heroSkip = null;
      resolve(flyer._pose || heroPose);
    }
    heroSkip = finish;
    function frame(now) {
      if (done) return;
      const t = Math.min(1, (now - started) / HERO_HOLD_MS);
      const zoom = 1 + 0.03 * t;
      const floatY = Math.sin(t * Math.PI) * -5;
      const pose = {
        left: heroPose.left - (heroPose.width * (zoom - 1)) / 2,
        top: heroPose.top + floatY - (heroPose.height * (zoom - 1)) / 2,
        width: heroPose.width * zoom,
        rot: 0
      };
      flyer.style.transform = flightTransform(pose, flyer);
      flyer._pose = pose;
      if (t < 1) requestAnimationFrame(frame);
      else finish();
    }
    requestAnimationFrame(frame);
  });
}

function slideOutTarget(fromPose) {
  const towardCenter = fromPose.left + fromPose.width / 2 < window.innerWidth / 2 ? 1 : -1;
  return {
    left: fromPose.left + towardCenter * Math.min(42, window.innerWidth * 0.08),
    top: fromPose.top - Math.min(22, window.innerHeight * 0.02),
    width: fromPose.width,
    rot: fromPose.rot * 0.25
  };
}

function nudgeNeighbors(btnEl) {
  const cards = Array.from(document.querySelectorAll(".spray-card"));
  const idx = cards.indexOf(btnEl);
  const neighbors = [
    { el: cards[idx - 1], x: -3, y: 1, rot: -1.1 },
    { el: cards[idx + 1], x: 3.2, y: 1.2, rot: 1.2 }
  ];
  neighbors.forEach(function(item) {
    if (!item.el || item.el.classList.contains("drawn")) return;
    item.el.style.setProperty("--nudge-x", item.x + "px");
    item.el.style.setProperty("--nudge-y", item.y + "px");
    item.el.style.setProperty("--nudge-rot", item.rot + "deg");
    item.el.classList.add("is-friction");
  });
  window.setTimeout(function() {
    neighbors.forEach(function(item) {
      if (item.el) item.el.classList.remove("is-friction");
    });
  }, 320);
}

function animateTurn(inner, fromDeg, toDeg, duration, easeFn, scaleFrom, scaleTo, zFrom, zTo) {
  return new Promise(function(resolve) {
    const started = performance.now();
    function frame(now) {
      const t = Math.min(1, (now - started) / duration);
      const e = easeFn(t);
      const deg = lerp(fromDeg, toDeg, e);
      const scale = lerp(scaleFrom, scaleTo, e);
      const z = lerp(zFrom, zTo, e);
      inner.style.transform = "rotateY(" + deg.toFixed(2) + "deg) scale(" + scale.toFixed(4) + ") translateZ(" + z.toFixed(2) + "px)";
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    }
    requestAnimationFrame(frame);
  });
}

async function flipPage(inner) {
  inner.classList.add("is-turning", "is-edge-lift");
  inner.style.transformOrigin = "left center";
  inner.style.transition = "none";
  await animateTurn(inner, 0, 90, FLIP_LIFT_MS, easeOutCubic, 1, 1.01, 0, 6);
  inner.classList.remove("is-edge-lift");
  inner.classList.add("is-airborne");
  await animateTurn(inner, 90, 148, FLIP_DROP_MS * 0.55, easeInCubic, 1.01, 1.045, 6, 16);
  await animateTurn(inner, 148, 180, FLIP_DROP_MS * 0.45, easeOutCubic, 1.045, 1, 16, 0);
  inner.classList.remove("is-airborne", "is-turning");
  inner.style.transformOrigin = "";
  inner.style.transform = "";
  inner.classList.add("flipped");
}

async function revealHero(flyer, fromPose, slot, slotIdx) {
  const inner = flyer.querySelector(".card-3d");
  const heroPose = heroTarget();
  const cleared = slideOutTarget(fromPose);
  inner.classList.remove("is-lifting");
  await animatePose(flyer, fromPose, cleared, SLIDE_MS, 0, easeOutCubic);
  layoutSpray();
  await flipPage(inner);
  setHeroVeil(true);
  inner.classList.add("is-sheening");
  await animatePose(flyer, cleared, heroPose, HERO_IN_MS, Math.max(18, window.innerHeight * 0.025));
  const heldPose = await holdHero(flyer, heroPose);
  // On the third card, switch to the revealed layout now so the slot is already in
  // its final position before the flyer measures where to land.
  if (slotIdx === 2) {
    settleReading();
    void slot.closest(".reveal-stage").offsetHeight;
  }
  // Fade the veil as the zoom-out begins, not after the card lands.
  setHeroVeil(false);
  const slotRect = slot.getBoundingClientRect();
  // Land exactly on the slot (no offset) so the swap to the slot card is seamless.
  await animatePose(flyer, heldPose, {
    left: slotRect.left,
    top: slotRect.top,
    width: slotRect.width,
    rot: REST_TILTS[slotIdx] || 0
  }, HERO_OUT_MS, 0);
}

const SPREAD_POSITIONS = ["Present", "Challenge", "Guidance"];

function mountRevealedCard(slot, slotIdx, card) {
  slot.style.setProperty("--rest-tilt", (REST_TILTS[slotIdx] || 0) + "deg");
  slot.innerHTML =
    '<p class="spread-position">' + escapeHtml(SPREAD_POSITIONS[slotIdx] || "") + "</p>" +
    '<div class="card-3d flipped" id="card-3d-' + slotIdx + '" role="button" tabindex="0" aria-label="' +
    escapeHtml(card.name) + '">' +
      cardMarkup(card) +
    "</div>";

  const card3d = document.getElementById("card-3d-" + slotIdx);
  const open = function() {
    openDoor("door-" + slotIdx);
  };
  bindTapHaptic(card3d, HAPTIC_TICK);
  card3d.addEventListener("click", open);
  card3d.addEventListener("keydown", function(e) {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
  });
}

// Reuse the flight highlight, clipped inside each face after the third card lands.
function glintSpread() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const needsHint = !cardOpened();
  document.querySelectorAll(".reveal-slot .card-3d").forEach((card, i) => {
    const sheen = card.querySelector(".card-sheen");
    if (!sheen || !sheen.animate) return;
    card.querySelector(".front").appendChild(sheen);
    const frames = [
      { transform: "translateX(-95%)", opacity: 0 },
      { transform: "translateX(0)", opacity: 0.88 },
      { transform: "translateX(95%)", opacity: 0 }
    ];
    const first = sheen.animate(frames, {
      delay: 1400 + i * 240,
      duration: 900,
      easing: "ease-in-out"
    });
    first.onfinish = () => {
      if (!needsHint || cardOpened() || !sheen.isConnected) {
        sheen.remove();
        return;
      }
      const second = sheen.animate(frames, {
        delay: 3700,
        duration: 950,
        easing: "ease-in-out"
      });
      second.onfinish = () => sheen.remove();
    };
  });
}

async function pickCard(card, btnEl) {
  if (busy) {
    requestHeroSkip();
    return;
  }
  if (drawn.length >= 3) return;
  if (drawn.some(function(c) { return c.id === card.id; })) return;
  if (btnEl.classList.contains("drawn")) return;

  busy = true;
  stopIdleNudge();
  decodeImage(card.face);
  btnEl.classList.remove("is-nudging", "is-stacked");

  const slotIdx = drawn.length;
  const isThird = slotIdx === 2;
  track("card_drawn", { slot: slotIdx + 1, card_id: card.id });
  const fromPose = readCardPose(btnEl);

  drawn.push(card);
  document.getElementById("star-" + slotIdx).classList.add("lit");

  const slot = document.getElementById("slot-" + slotIdx);
  slot.classList.add("has-card", "is-awaiting");
  slot.innerHTML = "";

  nudgeNeighbors(btnEl);
  btnEl.classList.add("drawn");
  btnEl.classList.remove("is-pressed");
  document.body.classList.add("state-picking");
  document.body.classList.remove("state-revealed");

  try {
    if (reduceMotion) {
      layoutSpray();
      slot.classList.remove("is-awaiting");
      mountRevealedCard(slot, slotIdx, card);
    } else {
      const hero = heroTarget();
      const flyer = placeFlightCard(fromPose, hero.width, hero.height, card);
      await revealHero(flyer, fromPose, slot, slotIdx);
      mountRevealedCard(slot, slotIdx, card);
      slot.classList.remove("is-awaiting");
      busy = false;
      // Swap the flyer for the slot card on the same frame.
      flyer.remove();
    }

    if (isThird && !document.body.classList.contains("state-revealed")) {
      settleReading();
    }
    if (isThird) {
      glintSpread();
      showSpreadCue();
    }
  } finally {
    busy = false;
  }
}

function openOverlay(id) {
  const overlay = document.getElementById(id);
  overlay.hidden = false;
  overlay.classList.add("open");
  document.body.style.overflow = "hidden";
}

function closeOverlays() {
  ["story-overlay", "oracle-overlay"].forEach(function(id) {
    const overlay = document.getElementById(id);
    overlay.classList.remove("open");
    overlay.hidden = true;
  });
  document.body.style.overflow = "";
}

function openStory(card) {
  const ligaya = card.ligaya || {};
  const visual = document.getElementById("story-visual");
  visual.innerHTML = cardFaceMarkup(card);
  document.getElementById("story-title").textContent = card.num + " · " + card.name;
  document.getElementById("story-beats").innerHTML = guidebookInsertMarkup(card);
  const linkEl = document.getElementById("story-link");
  const secondaryEl = document.getElementById("story-link-secondary");
  const link = ligaya.link || "";
  if (!link || link === "#shake-placeholder" || ligaya.linkPlaceholder) {
    linkEl.hidden = false;
    linkEl.removeAttribute("href");
    linkEl.removeAttribute("target");
    linkEl.textContent = "Coming soon";
    linkEl.classList.add("is-soon");
  } else {
    linkEl.hidden = false;
    linkEl.classList.remove("is-soon");
    linkEl.href = link;
    linkEl.textContent = ligaya.linkLabel || "";
    if (/^https?:/i.test(link)) {
      linkEl.target = "_blank";
      linkEl.rel = "noopener noreferrer";
    } else {
      linkEl.removeAttribute("target");
      linkEl.removeAttribute("rel");
    }
  }
  if (secondaryEl) {
    if (ligaya.secondaryLink) {
      secondaryEl.hidden = false;
      secondaryEl.href = ligaya.secondaryLink;
      secondaryEl.textContent = ligaya.secondaryLinkLabel || "";
      if (/^https?:/i.test(ligaya.secondaryLink)) {
        secondaryEl.target = "_blank";
        secondaryEl.rel = "noopener noreferrer";
      } else {
        secondaryEl.removeAttribute("target");
        secondaryEl.removeAttribute("rel");
      }
    } else {
      secondaryEl.hidden = true;
      secondaryEl.removeAttribute("href");
      secondaryEl.textContent = "";
    }
  }
  markCardOpened();
  document.getElementById("story-overlay").dataset.cardId = card.id;
  openOverlay("story-overlay");
  track("card_modal_opened", { card_id: card.id });
  document.getElementById("story-close").focus();
}

bindTapHaptic(document.getElementById("btn-draw-again"), HAPTIC_TICK);
document.getElementById("btn-draw-again").addEventListener("click", function() {
  track("redraw");
  shuffleAndReset();
});
document.getElementById("story-close").addEventListener("click", closeOverlays);
document.getElementById("oracle-close").addEventListener("click", closeOverlays);
document.getElementById("story-overlay").addEventListener("click", function(e) {
  if (e.target.id === "story-overlay") closeOverlays();
});
document.getElementById("oracle-overlay").addEventListener("click", function(e) {
  if (e.target.id === "oracle-overlay") closeOverlays();
});
bindTapHaptic(document.getElementById("oracle-peek"), HAPTIC_TICK);
document.getElementById("oracle-peek").addEventListener("click", function(e) {
  e.stopPropagation();
  openOracle();
});
document.addEventListener("keydown", function(e) {
  if (e.key === "Escape") closeOverlays();
});
document.addEventListener("click", function() {
  requestHeroSkip();
});
document.addEventListener("touchend", function() {
  requestHeroSkip();
}, { passive: true });

function onViewportResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(function() {
    const widthChanged = window.innerWidth !== lockedWidth;
    if (!widthChanged && isMobile()) {
      placeOraclePeek();
      return;
    }
    pinFanTops();
    placeOraclePeek();
    if (document.querySelector(".spray-card.is-stacked")) return;
    const container = document.getElementById("spray-container");
    holdLayoutStill(container);
    layoutSpray();
    releaseLayoutStill(container);
  }, 80);
}

window.addEventListener("resize", onViewportResize);
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", onViewportResize);
}

window.__pickSpecificIds = async function(ids) {
  for (const id of ids) {
    const card = deckOrder.find(function(c) { return c.id === id; });
    const btn = document.querySelector('.spray-card[data-id="' + id + '"]');
    if (card && btn) await pickCard(card, btn);
  }
};

// Telemetry: page view once per load, and outbound link clicks (footer, card stories, Oracle).
(function bindTelemetry() {
  try {
    track("page_view");
    const onLinkActivate = function(e) {
      try {
        if (e.type === "auxclick" && e.button !== 1) return;
        const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
        if (!a) return;
        const target = outboundTarget(a.getAttribute("href"));
        if (!target) return;
        const props = { target: target };
        const modal = a.closest("#story-overlay, #oracle-overlay");
        if (modal) {
          if (modal.id === "oracle-overlay") props.card_id = "oracle";
          else {
            const door = document.getElementById("story-visual");
            const cardEl = door && door.querySelector("[data-card-id]");
            const id = modal.dataset.cardId || (cardEl && cardEl.dataset.cardId);
            if (id) props.card_id = id;
          }
        }
        track("outbound_click", props);
      } catch (_err) {}
    };
    document.addEventListener("click", onLinkActivate, true);
    document.addEventListener("auxclick", onLinkActivate, true);
  } catch (_err) {}
})();

window.__tarotReady = false;
window.__getDrawn = function() { return drawn.map(function(c) { return c.id; }); };

bootTable();
