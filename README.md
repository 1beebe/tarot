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
