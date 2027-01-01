import { describe, expect, it } from "vitest";
import { diffExcerpt, issueBody, issueTitle, lineDiff, normalize, WATCH_SOURCES } from "../src/lib/watch.ts";

describe("watch", () => {
  it("normalizes line endings and trailing spaces so only real edits count", () => {
    expect(normalize("text", "a  \r\nb\r\n\n")).toBe(normalize("text", "a\nb"));
  });
  it("reads the blog index as a sorted list of post links", () => {
    const html = `<a href="/blog/series-b">x</a><a href="/blog/public-mainnet">y</a><a href="/blog/series-b">z</a><a href="/about">no</a>`;
    expect(normalize("blog-index", html)).toBe("https://www.variational.io/blog/public-mainnet\nhttps://www.variational.io/blog/series-b\n");
  });
  it("diffs lines and shows only the changed part with context", () => {
    const a = ["# Terms", "1", "2", "3", "4", "deadline 27 February 2027", "5", "6", "7", "8"].join("\n");
    const b = a.replace("deadline 27 February 2027", "first cutoff 15 January 2027\ndeadline 27 February 2027");
    const ex = diffExcerpt(lineDiff(a, b));
    expect(ex).toMatchObject({ added: 1, removed: 0, truncated: false });
    expect(ex.text).toBe(["…", " 3", " 4", "+first cutoff 15 January 2027", " deadline 27 February 2027", " 5"].join("\n").replace(/^…\n/, ""));
  });
  it("marks replaced lines as removed and added", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc").filter((l) => l.op !== " ");
    expect(d).toEqual([
      { op: "-", text: "b" },
      { op: "+", text: "B" },
    ]);
  });
  it("cuts long diffs and keeps code fences intact", () => {
    const before = Array.from({ length: 400 }, (_, k) => `line ${k}`).join("\n");
    const after = before.replace(/line (\d+)/g, "row $1");
    expect(diffExcerpt(lineDiff(before, after)).truncated).toBe(true);
    const src = WATCH_SOURCES[0];
    const body = issueBody([{ source: src, before: "a\n", after: "```js\nx\n```\n" }], "2026-12-02 08:00 UTC");
    expect(body).toContain("````diff");
    expect(body).toContain("TGE_CUTOFF");
    expect(issueTitle([{ source: src, before: "", after: "" }], "2026-12-02")).toBe("Variational changed: $VAR token page (2026-12-02)");
  });
  it("watches the pages the VAR page depends on, each with a unique id", () => {
    const ids = WATCH_SOURCES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["var-token", "airdrop-terms", "points", "olp", "getting-started", "blog-index"]));
  });
});

describe("docs page list (llms.txt)", () => {
  const flat = `# Variational Docs

## Variational Docs

- [Points](https://docs.variational.io/omni/rewards/points.md)
- [$VAR](https://docs.variational.io/token/usdvar.md)
`;
  const nested = `# Variational Docs

## Pages

- [Omni](https://docs.variational.io/omni/llms.txt)
  - [Rewards](https://docs.variational.io/omni/rewards.md)
    - [Points](https://docs.variational.io/omni/rewards/points.md)
- [Token](https://docs.variational.io/token/llms.txt)
  - [$VAR](https://docs.variational.io/token/usdvar.md)
`;
  it("the same pages in a new layout compare equal (GitBook nested the list on 2026-12-08)", () => {
    const withRewards = flat.replace("- [Points]", "- [Rewards](https://docs.variational.io/omni/rewards.md)\n- [Points]");
    expect(normalize("page-list", nested)).toBe(normalize("page-list", withRewards));
  });
  it("a new, removed or renamed page is a change", () => {
    const base = normalize("page-list", nested);
    expect(normalize("page-list", nested + "  - [Claim](https://docs.variational.io/token/claim.md)\n")).not.toBe(base);
    expect(normalize("page-list", nested.replace("[$VAR]", "[$VAR token]"))).not.toBe(base);
    expect(normalize("page-list", nested.replace(/.*points\.md\)\n/, ""))).not.toBe(base);
  });
  it("section llms.txt links are not pages, and no links gives an empty text", () => {
    expect(normalize("page-list", nested)).not.toContain("llms.txt");
    expect(normalize("page-list", "# nothing here\n")).toBe("");
  });
});
