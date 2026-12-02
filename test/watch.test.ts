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
    expect(ids).toEqual(expect.arrayContaining(["var-token", "airdrop-terms", "points", "blog-index"]));
  });
});
