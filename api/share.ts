// GET /s/BTC-PERP (rewritten here by vercel.json): the link people post. Crawlers read
// that market's title and picture; people land on #/m/BTC-PERP.

import { cleanTicker, sharePage } from "../src/lib/card.ts";
import { readMarket, SITE } from "./_data.ts";

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url, SITE);
  const tk = cleanTicker(url.searchParams.get("tk"));
  try {
    const hit = await readMarket(tk);
    if (hit) return new Response(sharePage(SITE, hit.m, hit.snap.t), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=600" } });
  } catch (e) {
    console.error("share", tk, e);
    if (tk) return Response.redirect(`${SITE}/#/m/${encodeURIComponent(tk)}`, 302); // the site can still show it
  }
  return Response.redirect(`${SITE}/`, 302);
}
