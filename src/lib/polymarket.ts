// Polymarket's markets on Variational's token, read by the collector (Polymarket's
// public Gamma API sends no CORS headers) and shown on the VAR page as market prices:
// what traders paid, not a forecast by this site.

export const PM_FDV_SLUG = "variational-fdv-above-one-day-after-launch";
export const PM_LAUNCH_SLUG = "will-variational-launch-a-token-in-2025"; // the event's slug kept its first year; it lists later dates too
export const PM_EVENT_URL = (slug: string) => `https://polymarket.com/event/${slug}`;
export const PM_API = (slug: string) => `https://gamma-api.polymarket.com/events?slug=${slug}`;

export interface Strike {
  fdv: number; // USD
  yes: number; // price of "Yes", 0-1
  vol: number | null; // USD traded in that market
}
export interface LaunchDate {
  q: string;
  yes: number;
  end: string | null; // ISO date the market resolves
}
export interface Polymarket {
  t: number; // when the collector read it (unix seconds)
  fdv: { title: string; url: string; strikes: Strike[]; median: number | null; vol: number | null } | null;
  launch: { title: string; url: string; open: LaunchDate[] } | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

const yesPrice = (m: Raw): number | null => {
  try {
    const p = JSON.parse(m?.outcomePrices ?? "null");
    const y = Number(Array.isArray(p) ? p[0] : NaN);
    return Number.isFinite(y) && y >= 0 && y <= 1 ? y : null;
  } catch {
    return null;
  }
};

/** "$800M" -> 8e8, "$1.5B" -> 1.5e9 */
export function strikeUsd(label: unknown): number | null {
  const m = /^\$?([\d.]+)\s*([MB])$/i.exec(String(label ?? "").trim());
  if (!m) return null;
  const v = Number(m[1]) * (m[2].toUpperCase() === "B" ? 1e9 : 1e6);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function parseFdvEvent(e: Raw): Polymarket["fdv"] {
  if (!e || !Array.isArray(e.markets)) return null;
  const strikes: Strike[] = [];
  for (const m of e.markets) {
    if (m?.closed || m?.active === false) continue;
    const fdv = strikeUsd(m.groupItemTitle);
    const yes = yesPrice(m);
    if (fdv === null || yes === null) continue;
    strikes.push({ fdv, yes, vol: Number.isFinite(Number(m.volumeNum)) ? Number(m.volumeNum) : null });
  }
  strikes.sort((a, b) => a.fdv - b.fdv);
  return { title: String(e.title ?? ""), url: PM_EVENT_URL(String(e.slug ?? PM_FDV_SLUG)), strikes, median: impliedMedian(strikes), vol: Number.isFinite(Number(e.volume)) ? Number(e.volume) : null };
}

/**
 * The FDV at which "above X" trades at 50%: between the two strikes that bracket
 * 50%, interpolated on a log scale of FDV. Null when 50% is not bracketed.
 */
export function impliedMedian(strikes: Strike[]): number | null {
  for (let i = 1; i < strikes.length; i++) {
    const a = strikes[i - 1];
    const b = strikes[i];
    if (a.yes >= 0.5 && b.yes <= 0.5 && a.yes !== b.yes) {
      const w = (a.yes - 0.5) / (a.yes - b.yes);
      return Math.exp(Math.log(a.fdv) + w * (Math.log(b.fdv) - Math.log(a.fdv)));
    }
  }
  return null;
}

export function parseLaunchEvent(e: Raw): Polymarket["launch"] {
  if (!e || !Array.isArray(e.markets)) return null;
  const open: LaunchDate[] = [];
  for (const m of e.markets) {
    if (m?.closed || m?.active === false) continue;
    const yes = yesPrice(m);
    if (yes === null) continue;
    open.push({ q: String(m.question ?? ""), yes, end: typeof m.endDate === "string" ? m.endDate : null });
  }
  open.sort((a, b) => String(a.end).localeCompare(String(b.end)));
  return { title: String(e.title ?? ""), url: PM_EVENT_URL(String(e.slug ?? PM_LAUNCH_SLUG)), open };
}
