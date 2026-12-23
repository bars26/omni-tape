# Omni Tape

A public history of [Variational Omni](https://omni.variational.io) markets, with each market's funding on other venues side by side.

**Live:** https://omni-tape.vercel.app

Omni publishes one read-only endpoint, `GET /metadata/v2/stats`, with the current state of every market (mark price, 24h volume, long/short open interest, funding, quotes at three sizes). It keeps no history. Omni Tape does:

- A GitHub Actions job ([`collect.yml`](.github/workflows/collect.yml)) takes a snapshot every 15 minutes.
- Each snapshot also records the same market's funding on **Hyperliquid** and **dYdX** (their public APIs) and on **Binance**, **Bybit** and **Lighter** (Lighter's public funding feed, which reports 8-hour rates). Every rate is annualized so they compare directly.
- History is stored as plain CSV on the [`data`](../../tree/data) branch, one file per market: every snapshot for the last 7 days, hourly to 30 days, every 4 hours after that.
- The site is static (Vite + TypeScript, no framework) and reads the `data` branch directly.
- Two small Vercel functions serve shared links: `/s/BTC-PERP` carries that market's title and picture for X and chat apps, then opens its page ([`api/share.ts`](api/share.ts)); `/api/card?tk=BTC-PERP` draws the picture ([`api/card.ts`](api/card.ts), [Inter](https://rsms.me/inter/) under the OFL).
- Page views are counted with Vercel Web Analytics: no cookies, and only the page's name is sent, never what was typed ([`src/lib/visits.ts`](src/lib/visits.ts)).
- Omni sometimes answers with part of its market list. The collector asks again and skips the snapshot if more than 1% of the markets are still missing ([`src/lib/partial.ts`](src/lib/partial.ts)); after two hours it accepts the shorter list.
- Pages: markets (with the last 24 hours' standouts, 7-day price lines, 24 h price/OI change, new listings, platform charts, and a **heatmap** view that saves as an image; compact cards on phones), funding gaps (with how long each gap has held over 24 h), trade cost, a dollar **calculator** (one position, or long one venue and short another, with funding at the current rate and the 24 h average), a **weekly digest**, a **VAR points → airdrop estimate** (FDV slider up to $10B, HYPE and LIT launch/low/peak FDVs as benchmarks, what your points cost in spread, and a shareable link; plain arithmetic in [`src/lib/airdrop.ts`](src/lib/airdrop.ts)), a browser-only **watchlist**, and per-market history with cost by hour of day.

## Data

No key needed:

| File | What |
| --- | --- |
| `https://raw.githubusercontent.com/bars26/omni-tape/data/latest.json` | Newest snapshot: platform totals, every market, every venue's funding, per-source status |
| `https://raw.githubusercontent.com/bars26/omni-tape/data/m/BTC-PERP.csv` | One market's history |
| `https://raw.githubusercontent.com/bars26/omni-tape/data/platform.csv` | Platform volume, TVL, open interest |
| `https://raw.githubusercontent.com/bars26/omni-tape/data/listings.json` | First and last snapshot each market appeared in |
| `https://raw.githubusercontent.com/bars26/omni-tape/data/digest/latest.json` | Rolling 7-day digest (also `digest/<ISO week>.json`, e.g. `2026-W47.json`) |

CSV columns: `t` (unix seconds), `mark`, `vol` (24h, USD), `oiL`/`oiS` (long/short open interest, USD), `fo` (Omni next funding, annualized), `hl`, `dydx`, `binance`, `bybit`, `lighter` (annualized funding), `spread` (bps), `imp100k` (price impact of buying $100K on Omni's quote vs mid, bps, buy side only), `o1k`/`o100k`/`h1k`/`h100k` (one-way cost of a $1K/$100K market order on Omni/Hyperliquid, buy and sell averaged, bps). Swaps, from 2 December 2026: `fo` is the long rate and `fs` the short rate (annualized; + means longs pay / shorts receive), `fil`/`fis` the next payment's own long/short rates (one payment, weekend days already included) and `fat` its time (unix seconds). Older rows leave these columns empty. An empty cell means the source did not report it; nothing is filled with zero.

**Watching Variational's pages.** Once an hour the collect job also runs [`scripts/watch.ts`](scripts/watch.ts): it compares Variational's docs (the $VAR token page, the airdrop terms, points, fees, funding rates and the docs page list) and the blog's post list with the copies in `watch/` on the data branch, and opens a GitHub issue with the diff when one changes, so the VAR page can follow a new registration cutoff or tokenomics update. A page that fails to load never counts as a change.

Notes: small coins listed in multiples (`kPEPE`, `1000PEPE`) are matched by base symbol, since a funding rate does not depend on the multiple. Omni swaps (indices, commodities) are not compared with other venues.

## Run it

```bash
npm install
npm test
npm run collect          # one snapshot into ./local-data
VITE_DATA_BASE=/local-data npm run dev
```

Node 22.18+ (the collector is TypeScript run directly by Node).

Unofficial and not affiliated with Variational. Not trading advice. MIT licensed.
