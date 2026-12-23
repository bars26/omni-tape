// Takes one snapshot of Variational Omni plus other venues' funding and writes it
// into a data directory (the checked-out `data` branch in CI).
//
//   node scripts/collect.ts <dataDir>
//
// Node >= 22.18 runs this TypeScript directly (type stripping).

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DYDX_URL, dydxVolume, HL_URL, hlCoinNames, hlVolume, LIGHTER_DETAILS_URL, LIGHTER_URL, lighterVolume, normalizeSymbol, parseDydx, parseHyperliquid, parseLighterAggregate, type FundingMap, type VenueVolumes } from "../src/lib/venues.ts";
import { bookCost, midOf, parseHlBook, TAKER_FEE } from "../src/lib/cost.ts";
import { buildSnapshot } from "../src/lib/snapshot.ts";
import { sparkOf, type Sparks } from "../src/lib/spark.ts";
import { isPartial, missingMarkets } from "../src/lib/partial.ts";
import { OMNI_STATS_URL, parseOmniStats } from "../src/lib/omni.ts";
import { appendAndCompact, MARKET_COLS, marketFile, marketToCsvRow, parseCsv, persistence, PLATFORM_COLS, platformToCsvRow } from "../src/lib/history.ts";
import type { Snapshot, Venue } from "../src/lib/types.ts";
import { buildDigest, change, DAY, newListings, updateListings, type Listings } from "../src/lib/summary.ts";
import type { HistRow } from "../src/lib/history.ts";
import { coinNames, updateClasses, type ClassCache } from "../src/lib/classify.ts";
import { parseFdvEvent, parseLaunchEvent, PM_API, PM_FDV_SLUG, PM_LAUNCH_SLUG, type Polymarket } from "../src/lib/polymarket.ts";

const COINGECKO_LIST = "https://api.coingecko.com/api/v3/coins/list"; // public, no key

const UA = { "user-agent": "omni-tape/0.1 (+https://github.com/bars26/omni-tape)" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url: string, init: RequestInit = {}, tries = 4): Promise<unknown> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 429 || res.status >= 500) {
        // Omni answers a busy service with 429 + retry_after_seconds.
        const body = await res.json().catch(() => ({}) as Record<string, unknown>);
        const wait = Number((body as Record<string, unknown>).retry_after_seconds ?? res.headers.get("retry-after") ?? 2);
        last = new Error(`HTTP ${res.status} from ${new URL(url).host}`);
        await sleep(Math.min(30, Math.max(1, wait)) * 1000 + i * 2000);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
      return await res.json();
    } catch (e) {
      last = e;
      await sleep(2000 * (i + 1));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

async function venue<T>(p: Promise<T>): Promise<T | Error> {
  try {
    return await p;
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

function hlPost(body: unknown): Promise<unknown> {
  return fetchJson(HL_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/**
 * Fill Hyperliquid $1K/$100K costs for every Omni perp Hyperliquid also lists.
 * l2Book weighs 2 against a 1200/min per-IP budget, so ~180 books is ~30% of it.
 */
async function hlCosts(markets: Snapshot["markets"], names: Map<string, string>): Promise<{ ok: number; fail: number }> {
  const todo = markets.filter((m) => m.type === "perp" && names.has(normalizeSymbol(m.base)));
  let ok = 0;
  let fail = 0;
  const worker = async () => {
    for (let m = todo.shift(); m; m = todo.shift()) {
      try {
        const coin = names.get(normalizeSymbol(m.base));
        const full = parseHlBook(await hlPost({ type: "l2Book", coin }));
        m.h1k = bookCost(full.bids, full.asks, 1_000, TAKER_FEE.hl);
        m.h100k = bookCost(full.bids, full.asks, 100_000, TAKER_FEE.hl);
        // The full-precision book is only 20 levels deep. When that cannot fill $100K,
        // ask for coarser levels: their prices are rounded away from mid, so the cost
        // read from them is an upper bound, never an understatement.
        for (const nSigFigs of [5, 4, 3]) {
          if (m.h100k !== null) break;
          const agg = parseHlBook(await hlPost({ type: "l2Book", coin, nSigFigs }));
          m.h100k = bookCost(agg.bids, agg.asks, 100_000, TAKER_FEE.hl, midOf(full.bids, full.asks) ?? undefined);
        }
        ok++;
      } catch {
        fail++;
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return { ok, fail };
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function write(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function main() {
  const dir = process.argv[2];
  if (!dir) throw new Error("usage: node scripts/collect.ts <dataDir>");
  const t = Math.floor(Date.now() / 1000);

  // A partial answer from Omni is asked for again; if it stays partial the snapshot is
  // skipped and the last full one stays up (see partial.ts for when it is believed).
  const before = JSON.parse((await readText(join(dir, "latest.json"))) || "null") as Snapshot | null;
  const omniStats = async (): Promise<unknown> => {
    for (let i = 0; ; i++) {
      const raw = await fetchJson(OMNI_STATS_URL, {}, 8);
      const got = parseOmniStats(raw).markets;
      if (!isPartial(before, got, t)) return raw;
      const gone = missingMarkets(before!.markets, got);
      console.warn(`partial Omni answer: ${got.length} markets, ${gone.length} missing (${gone.slice(0, 8).join(", ")}${gone.length > 8 ? ", …" : ""})`);
      if (i >= 2) return null;
      await sleep(20_000);
    }
  };

  const [omniRaw, hlRaw, dydxRaw, agg] = await Promise.all([
    omniStats(),
    venue(hlPost({ type: "metaAndAssetCtxs" })),
    venue(fetchJson(DYDX_URL)),
    venue(fetchJson(LIGHTER_URL).then(parseLighterAggregate)),
  ]);

  if (omniRaw === null) {
    console.warn("snapshot skipped: Omni's market list stayed partial");
    return;
  }

  const hl = hlRaw instanceof Error ? hlRaw : await venue(Promise.resolve().then(() => parseHyperliquid(hlRaw)));
  const dydx = dydxRaw instanceof Error ? dydxRaw : await venue(Promise.resolve().then(() => parseDydx(dydxRaw)));
  const venues: Partial<Record<Venue, FundingMap | Error>> = { hl, dydx };
  for (const v of ["binance", "bybit", "lighter"] as const) {
    venues[v] = agg instanceof Error ? agg : (agg[v] ?? new Error(`no ${v} rows in Lighter aggregate`));
  }

  const snap = buildSnapshot({ t, omniRaw, venues });
  const books = hlRaw instanceof Error ? { ok: 0, fail: 0 } : await hlCosts(snap.markets, hlCoinNames(hlRaw));

  const histories = new Map<string, HistRow[]>();
  for (const m of snap.markets) {
    const path = join(dir, marketFile(m.tk));
    const csv = appendAndCompact(await readText(path), MARKET_COLS, marketToCsvRow(t, m), t);
    await write(path, csv);
    const rows = parseCsv(csv);
    histories.set(m.tk, rows);
    const p = persistence(rows, t);
    if (p) m.p24 = p;
    const d = change(rows, t, DAY);
    if (d) m.d24 = d;
  }
  const pPath = join(dir, "platform.csv");
  const platformCsv = appendAndCompact(await readText(pPath), PLATFORM_COLS, platformToCsvRow(t, snap.platform), t);
  await write(pPath, platformCsv);

  const metaPath = join(dir, "meta.json");
  const prev = JSON.parse((await readText(metaPath)) || "{}");

  // Listing dates: backfilled from each market's first history row the first time.
  const lPath = join(dir, "listings.json");
  const prevListings = JSON.parse((await readText(lPath)) || "null") as Listings | null;
  const listings = updateListings(prevListings, prev.first ?? t, snap.markets, t, (tk) => histories.get(tk)?.[0]?.t ?? null);
  if (!prevListings) {
    // First run with listings: markets that already disappeared still have a history file.
    const files = await readdir(join(dir, "m")).catch(() => [] as string[]);
    for (const f of files) {
      const tk = f.replace(/\.csv$/, "");
      if (!f.endsWith(".csv") || listings.markets[tk]) continue;
      const rows = parseCsv(await readText(join(dir, "m", f)));
      if (rows.length) listings.markets[tk] = { name: tk, first: rows[0].t!, last: rows[rows.length - 1].t! };
    }
  }
  await write(lPath, JSON.stringify(listings));
  for (const n of newListings(listings, t)) {
    const m = snap.markets.find((x) => x.tk === n.tk);
    if (m) m.listed = n.first;
  }

  // Asset classes: Omni publishes none, so the rules in classify.ts set them once per market.
  const cPath = join(dir, "classes.json");
  const classes = await updateClasses(
    JSON.parse((await readText(cPath)) || "null") as ClassCache | null,
    snap.markets.map((m) => ({ tk: m.tk, base: m.base, type: m.type, name: m.name, venues: Object.keys(m.v).length })),
    t,
    async () => coinNames(await fetchJson(COINGECKO_LIST, {}, 2)),
  );
  for (const m of snap.markets) [m.cls, m.cs] = classes.m[m.tk] ?? ["unclassified", "none"];
  await write(cPath, JSON.stringify(classes));

  // 24 h perp volume on Omni and the on-chain venues, for the weekly market-share line.
  // Lighter's market list is ~0.4 MB, so it is read at most once an hour.
  const vPath = join(dir, "volumes.json");
  let volumes = JSON.parse((await readText(vPath)) || "null") as VenueVolumes | null;
  if (!volumes || t - volumes.t >= 3600) {
    const lt = await venue(fetchJson(LIGHTER_DETAILS_URL, {}, 2));
    volumes = {
      t,
      vol: {
        omni: snap.platform.vol24,
        hl: hlRaw instanceof Error ? null : hlVolume(hlRaw),
        lighter: lt instanceof Error ? null : lighterVolume(lt),
        dydx: dydxRaw instanceof Error ? null : dydxVolume(dydxRaw),
      },
    };
    await write(vPath, JSON.stringify(volumes));
  }

  // Polymarket's VAR markets for the VAR page; a failed read keeps the last good file.
  const [pmFdv, pmLaunch] = await Promise.all([venue(fetchJson(PM_API(PM_FDV_SLUG), {}, 2)), venue(fetchJson(PM_API(PM_LAUNCH_SLUG), {}, 2))]);
  const first = (x: unknown) => (Array.isArray(x) ? x[0] : null);
  const pm: Polymarket = {
    t,
    fdv: pmFdv instanceof Error ? null : parseFdvEvent(first(pmFdv)),
    launch: pmLaunch instanceof Error ? null : parseLaunchEvent(first(pmLaunch)),
  };
  if (pm.fdv || pm.launch) await write(join(dir, "polymarket.json"), JSON.stringify(pm));

  // Seven-day price lines for the markets table, all in one small file.
  const sparks: Sparks = { t, m: {} };
  for (const m of snap.markets) {
    const s = sparkOf(histories.get(m.tk) ?? [], t);
    if (s) sparks.m[m.tk] = s;
  }
  await write(join(dir, "sparks.json"), JSON.stringify(sparks));

  // Written after the history so each market carries its 24 h summaries.
  await write(join(dir, "latest.json"), JSON.stringify(snap));

  // Rolling 7-day digest; the file for each ISO week ends up holding that week's last run.
  const digest = buildDigest({ now: t, markets: snap.markets, history: (tk) => histories.get(tk) ?? [], platformRows: parseCsv(platformCsv), listings, volumes });
  const digestJson = JSON.stringify(digest);
  await write(join(dir, "digest", "latest.json"), digestJson);
  await write(join(dir, "digest", `${digest.week}.json`), digestJson);
  await write(metaPath, JSON.stringify({ first: prev.first ?? t, last: t, snapshots: (prev.snapshots ?? 0) + 1 }, null, 1) + "\n");

  const summary = Object.entries(snap.sources).map(([k, s]) => `${k}=${s.ok ? s.count : "FAIL(" + s.error + ")"}`).join(" ");
  console.log(`snapshot ${new Date(t * 1000).toISOString()} markets=${snap.markets.length} ${summary} hlBooks=${books.ok}/${books.ok + books.fail} new7d=${digest.newListings.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
