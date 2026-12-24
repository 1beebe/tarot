# Ligaya Beebe — tarot

Source for [tarot.lbeebe.com](https://tarot.lbeebe.com/). Draw three cards from a twelve-card deck to read a short spread, then open any card for the story behind it. A hidden thirteenth card, the Oracle, can appear too.

## Edit

| What | Where |
| --- | --- |
| Page structure, title, share/preview tags | `index.html` |
| Card names, stories, reading text | `src/reading-engine.json` |
| Card list and which art file each card uses | `src/cards.js` |
| Interactions, draw flow, card flight / zoom motion | `src/main.js` |
| Look, layout, animation styling | `src/styles.css` |
| Card art (desktop) | `public/assets/art/card-*.webp` |
| Card art (mobile, screens up to 640px) | `public/assets/art/m/card-*.webp` |
| Link preview image | `public/og-card.png` |
| Response headers (noindex, caching) | `public/_headers` |
| Hosting config (Cloudflare Worker `tarot-table`) | `wrangler.jsonc` |
| Event endpoint (`POST /api/event`) | `worker/index.js` |
| Browser event pings (cookie-free) | `src/telemetry.js` |

If you replace card art but keep the same file names, bump `ART_VERSION` in `src/cards.js` (and the `?v=` on the card-back preload in `index.html`) so returning visitors get the new images.

## Run locally

```bash
npm install
npm run dev      # http://127.0.0.1:4173
npm run build    # writes the finished site to dist/
npm run preview  # serve dist/ locally
```

## Deploy

Every push to `main` builds and deploys to https://tarot.lbeebe.com automatically through the GitHub Actions workflow in `.github/workflows/deploy.yml`. You can watch runs under the repo's **Actions** tab.

To deploy by hand instead:

```bash
npm run build
npx wrangler deploy
```

## Telemetry

Anonymous, cookie-free event counts are stored in the Cloudflare D1 database `tarot-telemetry` (binding `DB`). No IP addresses, cookies, or identifiers are stored. There is no public stats endpoint.

Events: `page_view`, `card_drawn` (slot 1-3, card_id), `reading_completed`, `card_modal_opened` (card_id), `oracle_found`, `redraw`, `outbound_click` (target such as `lbeebe`, `contact`, `oracle_link`, `wanderer_book`, `substack`; card_id when clicked inside a card story). Each row also has the UTC time and day, coarse referrer host, `mobile`/`desktop`, and country code.

Schema: `telemetry/schema.sql`.

Example stats query (the local `CLOUDFLARE_API_TOKEN` cannot read D1, so run it through the Cloudflare connector or the dashboard):

```sql
SELECT event, COUNT(*) AS n FROM events GROUP BY event ORDER BY n DESC;
```
