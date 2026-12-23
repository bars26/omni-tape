// Page counts through Vercel Web Analytics: no cookies, and only the page's name leaves
// the browser. A VAR or calculator link carries the reader's points and volume after "?",
// so everything there is dropped before a view is counted.

/** "#/var?pts=1200" -> "/var"; "#/m/BTC-PERP" -> "/m/BTC-PERP"; "#/" -> "/markets" */
export function pageName(hash: string): string {
  const p = hash.replace(/^#\/?/, "").split(/[?#]/)[0].replace(/\/+$/, "");
  if (p === "") return "/markets";
  if (/^m\/[A-Za-z0-9._%-]{1,60}$/.test(p) || /^week(\/[0-9]{4}-W[0-9]{2})?$/.test(p)) return `/${p}`;
  return /^(funding|cost|calc|var|watch|sources|about)$/.test(p) ? `/${p}` : "/other";
}
