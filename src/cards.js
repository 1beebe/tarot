import engine from "./reading-engine.json";

const ART_VERSION = "v10";

export const CARD_BACK = "/assets/art/card-back.webp?v=" + ART_VERSION;
export const ENGINE = engine;
export const CARD_OPENED_KEY = engine.postDrawHintStorageKey;
export const READING_COUNT_KEY = "tarotTable.readingCount";

const FACE_FILES = {
  tinkerer: "card-01-tinkerer.webp",
  architect: "card-02-architect.webp",
  "two-selves": "card-03-two-selves.webp",
  swamp: "card-04-swamp.webp",
  wanderer: "card-05-wanderer.webp",
  teacher: "card-06-teacher.webp",
  "night-owl": "card-07-night-owl.webp",
  speedrunner: "card-08-speedrunner.webp",
  cofounder: "card-09-cofounder.webp",
  chronicler: "card-10-chronicler.webp",
  arcade: "card-11-arcade.webp",
  host: "card-12-host.webp",
  oracle: "card-13-oracle.webp"
};

function mobileViewport() {
  return typeof window !== "undefined" && window.innerWidth <= 640;
}

function faceSources(id) {
  const file = FACE_FILES[id];
  const query = "?v=" + ART_VERSION;
  return {
    mobile: "/assets/art/m/" + file + query,
    desktop: "/assets/art/" + file + query
  };
}

function withFace(card) {
  const sources = faceSources(card.id);
  return Object.assign({}, card, {
    face: mobileViewport() ? sources.mobile : sources.desktop,
    faceMobile: sources.mobile,
    faceDesktop: sources.desktop
  });
}

export const ALL_CARDS = engine.cards.map(withFace);
export const CARDS = ALL_CARDS.filter(function(card) { return !card.secret; });
export const ORACLE = ALL_CARDS.find(function(card) { return card.id === "oracle"; });
