// GET /api/card?tk=BTC-PERP: a 1200 x 630 PNG with one market's latest numbers.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { CARD_W, cardSvg, cleanTicker } from "../src/lib/card.ts";
import type { Sparks } from "../src/lib/spark.ts";
import { readData, readMarket, SITE } from "./_data.ts";

// Both are listed under includeFiles in vercel.json, which puts them next to the function.
const file = (p: string) => readFile(join(process.cwd(), p));
let ready: Promise<Uint8Array[]> | null = null;
const setup = () =>
  (ready ??= (async () => {
    await initWasm(await file("node_modules/@resvg/resvg-wasm/index_bg.wasm"));
    return Promise.all([file("api/_fonts/Inter_400Regular.ttf"), file("api/_fonts/Inter_700Bold.ttf")]);
  })().catch((e) => {
    ready = null;
    throw e;
  }));

export async function GET(req: Request): Promise<Response> {
  const tk = cleanTicker(new URL(req.url, SITE).searchParams.get("tk"));
  try {
    const [hit, sparks, fontBuffers] = await Promise.all([readMarket(tk), readData<Sparks>("sparks.json").catch(() => null), setup()]);
    if (hit) {
      const svg = cardSvg(hit.m, sparks?.m[hit.m.tk] ?? null, hit.snap.t);
      const png = new Resvg(svg, { fitTo: { mode: "width", value: CARD_W }, font: { fontBuffers, defaultFontFamily: "Inter" } }).render().asPng();
      return new Response(new Uint8Array(png), { headers: { "content-type": "image/png", "cache-control": "public, max-age=600, s-maxage=600" } });
    }
  } catch (e) {
    console.error("card", tk, e);
  }
  return Response.redirect(`${SITE}/og.png`, 302); // the site's own picture, rather than a broken one
}
