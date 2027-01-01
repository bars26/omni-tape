// Watches Variational's public docs and blog for changes that matter to this
// site (VAR token, airdrop terms, points, fees, funding) and turns a change
// into an issue body. Pure functions here; scripts/watch.ts does the I/O.

export interface WatchSource {
  /** File name under watch/ in the data branch. */
  id: string;
  title: string;
  url: string;
  /** Page to link in the issue (the human-readable one). */
  page: string;
  /** What to check on this site when it changes. */
  hint: string;
  kind: "text" | "blog-index" | "page-list";
}

const DOCS = "https://docs.variational.io";
const doc = (id: string, title: string, path: string, hint: string): WatchSource => ({ id, title, url: `${DOCS}/${path}.md`, page: `${DOCS}/${path}`, hint, kind: "text" });

export const WATCH_SOURCES: WatchSource[] = [
  doc("var-token", "$VAR token page", "token/usdvar", "Tokenomics split (32/18/20/30), unlocks and the TGE date: OFFICIAL_SPLIT, TGE_DATE and the Assumptions text on #/var."),
  doc(
    "airdrop-terms",
    "VAR Airdrop Terms and Conditions",
    "token/airdrop-terms-and-conditions",
    "Registration deadline, the TGE-wave cutoff, eligibility and restricted regions: REG_DEADLINE, TGE_CUTOFF and the registration box on #/var.",
  ),
  doc("points", "Points", "omni/rewards/points", "Weekly points, the final drop, the published total and boosts: DROPS_END, DEFAULT_TOTAL_POINTS and the Assumptions text on #/var."),
  doc("fees", "Fees", "omni/trading/fees", "Omni's fee model behind the trade-cost numbers and the calculator."),
  doc("olp", "The Omni Liquidity Provider (OLP)", "omni/the-omni-liquidity-provider-olp", "Share of spreads sent to the Omni treasury (20%): the cost note and the buy-and-burn line on #/var."),
  doc("getting-started", "Getting Started with Omni", "omni/getting-started-with-omni", "Deposits, withdrawals and the move to Arc: the Arc notice on the home page (arcNotice)."),
  doc("funding", "Funding Rates", "omni/trading/funding-rates", "Funding intervals and sign convention used by the collector and the calculator."),
  // Compared as the set of pages, so a layout change in the file (GitBook nested it on 2026-12-08) is not reported.
  { id: "docs-pages", title: "Docs page list (llms.txt)", url: `${DOCS}/llms.txt`, page: `${DOCS}/llms.txt`, hint: "A new or removed docs page, or a renamed one, e.g. a claim guide or a tokenomics update.", kind: "page-list" },
  {
    id: "blog-index",
    title: "Variational blog posts",
    url: "https://www.variational.io/blog",
    page: "https://www.variational.io/blog",
    hint: "A blog post was added or removed (+ is new), e.g. TGE date, first registration cutoff or tokenomics details.",
    kind: "blog-index",
  },
];

/** The text we compare: trimmed lines; for the blog the sorted post links; for llms.txt the sorted pages ("url  title"). */
export function normalize(kind: WatchSource["kind"], raw: string): string {
  if (kind === "page-list") {
    const pages = new Map<string, string>();
    for (const m of raw.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+\.md)\)/g)) pages.set(m[2], m[1].trim());
    return [...pages].sort(([a], [b]) => a.localeCompare(b)).map(([u, t]) => `${u}  ${t}`).join("\n") + (pages.size ? "\n" : "");
  }
  if (kind === "blog-index") {
    const posts = new Set([...raw.matchAll(/href="(\/blog\/[a-z0-9-]+)"/gi)].map((m) => `https://www.variational.io${m[1]}`));
    return [...posts].sort().join("\n") + "\n";
  }
  return (
    raw
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")
      .trim() + "\n"
  );
}

export type DiffLine = { op: " " | "+" | "-"; text: string };

/** Line diff by longest common subsequence; fine for docs pages of a few thousand lines. */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a.split("\n");
  const y = b.split("\n");
  // Trim the common head and tail first so the table stays small.
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail);
  const ys = y.slice(head, y.length - tail);
  const n = xs.length;
  const m = ys.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xs[i] === ys[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (xs[i] === ys[j]) (mid.push({ op: " ", text: xs[i] }), i++, j++);
    else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ op: "-", text: xs[i++] });
    else mid.push({ op: "+", text: ys[j++] });
  }
  while (i < n) mid.push({ op: "-", text: xs[i++] });
  while (j < m) mid.push({ op: "+", text: ys[j++] });
  return [...x.slice(0, head).map((t) => ({ op: " " as const, text: t })), ...mid, ...x.slice(x.length - tail).map((t) => ({ op: " " as const, text: t }))];
}

/** Changed lines with up to `ctx` lines of context, gaps marked with "…", capped at `max` lines. */
export function diffExcerpt(d: DiffLine[], ctx = 2, max = 120): { text: string; added: number; removed: number; truncated: boolean } {
  const keep = new Set<number>();
  d.forEach((l, k) => {
    if (l.op !== " ") for (let q = Math.max(0, k - ctx); q <= Math.min(d.length - 1, k + ctx); q++) keep.add(q);
  });
  const out: string[] = [];
  let last = -1;
  for (const k of [...keep].sort((p, q) => p - q)) {
    if (last >= 0 && k > last + 1) out.push("…");
    out.push(`${d[k].op}${d[k].text}`);
    last = k;
  }
  return {
    text: out.slice(0, max).join("\n"),
    added: d.filter((l) => l.op === "+").length,
    removed: d.filter((l) => l.op === "-").length,
    truncated: out.length > max,
  };
}

export interface Change {
  source: WatchSource;
  before: string;
  after: string;
}

export function issueTitle(changes: Change[], date: string): string {
  return `Variational changed: ${changes.map((c) => c.source.title).join(", ")} (${date})`;
}

export function issueBody(changes: Change[], checkedAt: string): string {
  const parts = changes.map(({ source, before, after }) => {
    const ex = diffExcerpt(lineDiff(before, after));
    // A diff that itself contains ``` would end the fence early; use a longer one.
    const fence = ex.text.includes("```") ? "````" : "```";
    return `### [${source.title}](${source.page})
+${ex.added} / −${ex.removed} lines. **Check on Omni Tape:** ${source.hint}

${fence}diff
${ex.text}${ex.truncated ? "\n… (cut; full text in watch/" + source.id + ".txt on the data branch)" : ""}
${fence}`;
  });
  return `The hourly watch found changes in Variational's public pages (checked ${checkedAt}).

${parts.join("\n\n")}

---
If a date moved, update \`TGE_CUTOFF\`, \`DROPS_END\`, \`TGE_DATE\` or \`REG_DEADLINE\` in \`src/lib/airdrop.ts\` and update the registration box. Close this issue once the site matches.`;
}
