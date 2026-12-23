// Asset class of each Omni market. Omni's API has no asset-class field, so the
// class comes from a short, ordered list of rules; each result records which rule
// set it, so any label can be traced back. Contract type (perp/swap) is separate.
//
// Order: Omni's own docs first (swaps instrument reference, TradFi perps underlying
// table, pre-IPO page), then the market's name (fund or company wording), then
// crypto evidence (a crypto venue lists it, or CoinGecko knows the name). Anything
// left is "unclassified" and still shows under All.

export const CLASSIFY_VERSION = 1;

export const CLASSES = ["crypto", "stock", "etf", "index", "commodity", "fx", "preipo", "unclassified"] as const;
export type AssetClass = (typeof CLASSES)[number];
export const TRADFI: AssetClass[] = ["stock", "etf", "index", "commodity", "fx", "preipo"];
export const CLASS_LABEL: Record<AssetClass, string> = {
  crypto: "Crypto",
  stock: "Stocks",
  etf: "ETFs",
  index: "Indices",
  commodity: "Commodities",
  fx: "FX",
  preipo: "Pre-IPO",
  unclassified: "Unclassified",
};

export type ClassSource = "swaps-docs" | "tradfi-docs" | "preipo-docs" | "fx-pair" | "name-fund" | "name-company" | "crypto-venue" | "coingecko" | "none";
export const SOURCE_LABEL: Record<ClassSource, string> = {
  "swaps-docs": "Omni swaps docs (instrument reference)",
  "tradfi-docs": "Omni TradFi perps docs (underlying table)",
  "preipo-docs": "Omni pre-IPO docs",
  "fx-pair": "Swap ticker is a pair of currencies",
  "name-fund": "Market name says fund/ETF",
  "name-company": "Market name is a company",
  "crypto-venue": "Listed on a crypto perp venue",
  coingecko: "Name matches a CoinGecko coin",
  none: "No rule matched",
};

/** docs.variational.io/omni/trading/swaps#instrument-reference */
const SWAP_CLASS: Record<string, AssetClass> = {
  XAU: "commodity", XAG: "commodity", XPT: "commodity", XPD: "commodity",
  USOIL: "commodity", UKOIL: "commodity", COPP: "commodity", COCOA: "commodity",
  GASOL: "commodity", HOIL: "commodity", NTGAS: "commodity",
  US100: "index", US500: "index", US30: "index", US2K: "index", US400: "index",
  TWI: "index", CNA50: "index", USFNG: "index", VXI: "index",
  EURUSD: "fx", DXI: "fx",
};
/** docs.variational.io/omni/trading/tradfi (underlying index table; ANTHROPIC trades as ANT). */
const PERP_DOCS: Record<string, [AssetClass, ClassSource]> = {
  BZ: ["commodity", "tradfi-docs"], CL: ["commodity", "tradfi-docs"], COPPER: ["commodity", "tradfi-docs"], NATGAS: ["commodity", "tradfi-docs"],
  XAU: ["commodity", "tradfi-docs"], XAG: ["commodity", "tradfi-docs"], XPD: ["commodity", "tradfi-docs"], XPT: ["commodity", "tradfi-docs"],
  US500: ["etf", "tradfi-docs"],
  OPENAI: ["preipo", "preipo-docs"], ANT: ["preipo", "preipo-docs"],
};

// Fund wording only: "Trust" or "Fund" alone also name crypto tokens (Trust Wallet, Giggle Fund).
const FUND = /\b(ETF|ETN|ProShares|Direxion|SPDR|iShares|Invesco|VanEck|WisdomTree|GraniteShares)\b|\bTrust, Series\b/;
// Company suffixes; a trailing "." is matched by the lookahead instead of \b.
const COMPANY = /(?:^|[\s,])(Inc|Incorporated|Corporation|Corp|Company|Co|Ltd|Limited|plc|PLC|N\.V|S\.A|S\.p\.A|SE|AG|A\/S|ASA|AB|Holdings?|Group|Oyj|Oy|KGaA|Tbk|Common Stock|Class [A-C])(?=$|[\s.,)])/;

// Companies whose market name carries no suffix.
const COMPANY_NAMES = new Set(["johnson & johnson"]);
const CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "AUD", "NZD", "CAD", "SEK", "NOK", "CNH", "CNY", "HKD", "SGD", "KRW", "INR", "MXN", "BRL", "TRY", "ZAR", "PLN"];
/** EURUSD, GBPUSD, USDJPY: two currency codes. */
const FX_PAIR = new RegExp(`^(${CURRENCIES.join("|")})(?!\\1)(${CURRENCIES.join("|")})$`);

const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * CoinGecko's coin list as the names classify() looks up: each coin's name, the name
 * without punctuation ("o1.exchange" is Omni's "o1 exchange"), and the id when it is
 * also the coin's symbol (ELSA is listed there as "HeyElsa", id and symbol "elsa").
 */
export function coinNames(list: unknown): Set<string> {
  const out = new Set<string>();
  for (const c of list as { id?: unknown; symbol?: unknown; name?: unknown }[]) {
    const name = String(c?.name ?? "").toLowerCase();
    out.add(name);
    out.add(alnum(name));
    const id = String(c?.id ?? "").toLowerCase();
    if (id && id === String(c?.symbol ?? "").toLowerCase()) out.add(id);
  }
  out.delete("");
  return out;
}

export interface ClassInput {
  tk: string;
  base: string;
  type: "perp" | "swap";
  name: string;
  venues: number; // how many crypto venues list it (other-venue funding present)
}

export function classify(m: ClassInput, cgNames?: Set<string>): [AssetClass, ClassSource] {
  if (m.type === "swap") {
    if (SWAP_CLASS[m.base]) return [SWAP_CLASS[m.base], "swaps-docs"];
    return FX_PAIR.test(m.base) ? ["fx", "fx-pair"] : ["unclassified", "none"];
  }
  const doc = PERP_DOCS[m.base];
  if (doc) return doc;
  const name = m.name.trim();
  if (FUND.test(name)) return ["etf", "name-fund"];
  if (COMPANY.test(name) || COMPANY_NAMES.has(name.toLowerCase())) return ["stock", "name-company"];
  if (m.venues > 0) return ["crypto", "crypto-venue"];
  if (cgNames && (cgNames.has(name.toLowerCase()) || cgNames.has(alnum(name)) || cgNames.has(m.base.toLowerCase()))) return ["crypto", "coingecko"];
  return ["unclassified", "none"];
}

export interface ClassCache {
  v: number;
  cgAt: number | null; // last time unclassified markets were retried against CoinGecko
  m: Record<string, [AssetClass, ClassSource]>;
}

export function isTradfi(c: AssetClass | undefined): boolean {
  return c !== undefined && TRADFI.includes(c);
}

const CG_RETRY = 86400; // unclassified markets are retried against CoinGecko at most once a day

/**
 * Classify every market once and keep the result (classes.json on the data branch).
 * Unclassified markets are retried by the rules on every run (a crypto venue may list
 * them later) and against CoinGecko's coin names when a new one appears or once a day.
 */
export async function updateClasses(prev: ClassCache | null, markets: ClassInput[], now: number, loadCg: () => Promise<Set<string>>): Promise<ClassCache> {
  const cache: ClassCache = prev && prev.v === CLASSIFY_VERSION ? { v: prev.v, cgAt: prev.cgAt, m: { ...prev.m } } : { v: CLASSIFY_VERSION, cgAt: null, m: {} };
  const pending: ClassInput[] = [];
  let fresh = false;
  for (const m of markets) {
    const hit = cache.m[m.tk];
    if (hit && hit[0] !== "unclassified") continue;
    if (!hit) fresh = true;
    cache.m[m.tk] = classify(m);
    if (cache.m[m.tk][0] === "unclassified") pending.push(m);
  }
  if (pending.length && (fresh || cache.cgAt === null || now - cache.cgAt >= CG_RETRY)) {
    try {
      const names = await loadCg();
      cache.cgAt = now;
      for (const m of pending) cache.m[m.tk] = classify(m, names);
    } catch {
      /* CoinGecko unavailable: stay unclassified, retry next run */
    }
  }
  return cache;
}
