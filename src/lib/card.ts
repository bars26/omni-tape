// The picture and the words a shared market link shows on X and in chat apps. Pure
// text in, text out: the functions in api/ fetch the data and turn the SVG into a PNG.

import { apr, bps, DASH, esc, price, usd, when } from "../format.ts";
import { venueMedian } from "./snapshot.ts";
import { sparkPath, type Spark } from "./spark.ts";
import type { MarketRow } from "./types.ts";

export const CARD_W = 1200;
export const CARD_H = 630;
const UP = "#4ecb8f";
const DOWN = "#ff7a6b";
const INK = "#ffffff";
const SOFT = "#b6b9c4";

const signed = (x: number | null | undefined) =>
  x === null || x === undefined ? DASH : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(2)}%`;
const tone = (x: number | null | undefined) => (x === null || x === undefined || x === 0 ? SOFT : x > 0 ? UP : DOWN);

/** Tickers are letters, digits and a few signs; anything else in a link is not a market. */
export function cleanTicker(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  return /^[A-Za-z0-9._-]{1,40}$/.test(s) ? s : null;
}

/** Path of the page that carries a market's own card; the time makes X fetch a fresh picture per snapshot. */
export function sharePath(tk: string, t: number): string {
  return `/s/${encodeURIComponent(tk)}?t=${Math.round(t)}`;
}

/** The figures in words, for the post, the page description and screen readers. */
export function shareText(m: MarketRow): string {
  const mv = m.d24?.mark;
  const head = `${m.tk} on Variational Omni: ${price(m.mark)}${mv === null || mv === undefined ? "" : ` (${signed(mv)} in 24 h)`}, ${usd(m.vol)} 24h volume`;
  if (m.type === "swap") {
    const r = m.sw?.next ?? m.sw?.last;
    return r ? `${head}, funding long ${apr(r.al)} / short ${apr(r.as)} a year.` : `${head}.`;
  }
  const med = venueMedian(m.v);
  return `${head}, funding ${apr(m.fNext)} a year${med === null ? "" : apr(med) === apr(m.fNext) ? ", same as the median elsewhere" : ` vs ${apr(med)} median elsewhere`}.`;
}

/** The bottom left stays empty: X lays the link's title over it. */
export function cardSvg(m: MarketRow, spark: Spark | null, t: number): string {
  const oi = m.oiL === null && m.oiS === null ? null : (m.oiL ?? 0) + (m.oiS ?? 0);
  const med = venueMedian(m.v);
  const r = m.sw?.next ?? m.sw?.last;
  const fund: [string, string, string] =
    m.type === "swap" ? ["Funding, a year", r ? apr(r.al) : DASH, r ? `long · short ${apr(r.as)}` : ""] : ["Funding, a year", apr(m.fNext), med === null ? "" : `others ${apr(med)}`];
  const cost: [string, string, string] = ["$100K order", m.o100k === null ? DASH : `${bps(m.o100k)} bps`, m.h100k ? `Hyperliquid ${bps(m.h100k)} bps` : "one-way cost"];
  const oi24 = m.d24?.oi;
  const cells: [string, string, string][] = [
    ["24h volume", usd(m.vol), ""],
    ["Open interest", usd(oi), oi24 === null || oi24 === undefined ? "" : `${signed(oi24)} in 24 h`],
    fund,
    cost,
  ];
  // The bundled font has Latin letters only, so a name it cannot draw is left out.
  const plain = m.name.replace(/[\u200b-\u200f\ufeff]/g, "").replace(/^Swap on /, "");
  const name = /^[\x20-\x7e\u00a0-\u024f]+$/.test(plain) ? plain : "";
  const tkSize = Math.min(76, 780 / (m.tk.length * 0.72));
  const px = price(m.mark);
  const days = spark ? (spark.d >= 6.5 ? "7 days" : `${Math.max(1, Math.round(spark.d))} d`) : "";
  const line = spark
    ? `<g transform="translate(560 200)"><path d="${sparkPath(spark.y, 580, 190)}" fill="none" stroke="${spark.c >= 0 ? UP : DOWN}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></g>
<text x="1140" y="178" text-anchor="end" font-size="24" fill="${SOFT}">${days} <tspan fill="${tone(spark.c)}" font-weight="700">${signed(spark.c)}</tspan></text>`
    : "";
  const stats = cells
    .map(([k, v, sub], i) => {
      const x = 60 + i * 275;
      return `<text x="${x}" y="462" font-size="22" fill="${SOFT}">${esc(k)}</text><text x="${x}" y="508" font-size="38" font-weight="700" fill="${INK}">${esc(v)}</text><text x="${x}" y="540" font-size="20" fill="${SOFT}">${esc(sub)}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_W} ${CARD_H}" width="${CARD_W}" height="${CARD_H}" font-family="Inter">
<rect width="${CARD_W}" height="${CARD_H}" fill="#0f1014"/><rect width="${CARD_W}" height="8" fill="#6d4aff"/>
<text x="60" y="${(48 + tkSize * 0.8).toFixed(0)}" font-size="${tkSize.toFixed(1)}" font-weight="700" fill="${INK}">${esc(m.tk)}</text>
<text x="60" y="156" font-size="28" fill="${SOFT}">${esc(name.length > 34 ? `${name.slice(0, 33)}…` : name)}</text>
<text x="60" y="286" font-size="${Math.min(72, 470 / (px.length * 0.6)).toFixed(1)}" font-weight="700" fill="${INK}">${esc(px)}</text>
<text x="60" y="340" font-size="38" font-weight="700" fill="${tone(m.d24?.mark)}">${signed(m.d24?.mark)}<tspan font-size="24" font-weight="400" fill="${SOFT}" dx="12">24 h</tspan></text>
${line}
<rect x="60" y="414" width="1080" height="1" fill="#2c2e38"/>
${stats}
<text x="1140" y="74" text-anchor="end" font-size="24" font-weight="700" fill="${INK}">omni-tape.vercel.app</text>
<text x="1140" y="598" text-anchor="end" font-size="20" fill="${SOFT}">${when(t)} · unofficial, not trading advice</text>
</svg>`;
}

/** The page behind /s/<ticker>: tags for the crawler, and a jump to the market for people. */
export function sharePage(origin: string, m: MarketRow, t: number): string {
  const q = `tk=${encodeURIComponent(m.tk)}&t=${Math.round(t)}`;
  const title = `${m.tk} · Omni Tape`;
  const text = shareText(m);
  const to = `/#/m/${encodeURIComponent(m.tk)}`;
  const tag = (k: string, name: string, v: string) => `<meta ${k}="${name}" content="${esc(v)}">`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${tag("name", "description", text)}
${tag("name", "robots", "noindex")}
${tag("property", "og:type", "website")}
${tag("property", "og:title", title)}
${tag("property", "og:description", text)}
${tag("property", "og:url", `${origin}${sharePath(m.tk, t)}`)}
${tag("property", "og:image", `${origin}/api/card?${q}`)}
${tag("property", "og:image:width", String(CARD_W))}
${tag("property", "og:image:height", String(CARD_H))}
${tag("property", "og:image:alt", text)}
${tag("name", "twitter:card", "summary_large_image")}
${tag("name", "twitter:title", title)}
${tag("name", "twitter:description", text)}
${tag("name", "twitter:image", `${origin}/api/card?${q}`)}
<script>location.replace(${JSON.stringify(to).replace(/</g, "\\u003c")})</script>
</head><body><p><a href="${esc(to)}">${esc(m.tk)} on Omni Tape</a></p></body></html>`;
}
