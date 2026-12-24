-- D1 database "tarot-telemetry" (id 7fad1cf6-541c-4d02-a3ed-d6104d8bbbca), bound as DB.
-- One row per anonymous event. No IP addresses, cookies, or identifiers are stored.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,            -- ISO 8601 UTC
  day TEXT NOT NULL,           -- YYYY-MM-DD UTC
  event TEXT NOT NULL,         -- page_view | card_drawn | reading_completed | card_modal_opened | oracle_found | redraw | outbound_click
  card_id TEXT,                -- e.g. tinkerer, oracle
  slot INTEGER,                -- 1, 2, or 3 for card_drawn
  target TEXT,                 -- outbound_click label, e.g. lbeebe, contact, oracle_link, wanderer_book
  referrer_host TEXT,          -- coarse referring host, e.g. x.com (null if direct or same site)
  device TEXT,                 -- mobile | desktop
  country TEXT                 -- Cloudflare country code
);
CREATE INDEX IF NOT EXISTS idx_events_day ON events (day);
CREATE INDEX IF NOT EXISTS idx_events_event ON events (event);
