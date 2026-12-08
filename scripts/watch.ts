// Checks Variational's docs and blog against the copies kept in <dataDir>/watch/
// and, when something changed, writes an issue title and body for the workflow.
//
//   node scripts/watch.ts <dataDir> <issueDir>
//
// The first run only stores copies. A page that fails to load keeps its old copy
// and never counts as a change, so an outage cannot open an issue.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { issueBody, issueTitle, normalize, WATCH_SOURCES, type Change } from "../src/lib/watch.ts";

const UA = { "user-agent": "omni-tape/0.1 (+https://github.com/bars26/omni-tape)" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url: string, tries = 3): Promise<string> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.trim().length < 50) throw new Error("empty page");
      return text;
    } catch (e) {
      last = e;
      await sleep(2000 * (i + 1));
    }
  }
  throw last;
}

const [dataDir, issueDir] = process.argv.slice(2);
if (!dataDir || !issueDir) {
  console.error("usage: node scripts/watch.ts <dataDir> <issueDir>");
  process.exit(2);
}
const dir = join(dataDir, "watch");
await mkdir(dir, { recursive: true });

const now = new Date();
const changes: Change[] = [];
const errors: Record<string, string> = {};
for (const source of WATCH_SOURCES) {
  const file = join(dir, `${source.id}.txt`);
  const before = await readFile(file, "utf8").catch(() => null);
  let after: string;
  try {
    after = normalize(source.kind, await fetchText(source.url));
  } catch (e) {
    errors[source.id] = String(e);
    console.warn(`watch: ${source.id} failed: ${e}`);
    continue;
  }
  if (source.kind !== "text" && after.trim() === "") {
    errors[source.id] = source.kind === "blog-index" ? "no post links found (page layout changed?)" : "no page links found (file layout changed?)";
    continue;
  }
  if (before === null) console.log(`watch: ${source.id} stored for the first time`);
  else if (before !== after) changes.push({ source, before, after });
  await writeFile(file, after);
}
await writeFile(join(dir, "state.json"), JSON.stringify({ checked: now.toISOString(), errors }, null, 1) + "\n");

if (changes.length) {
  await mkdir(issueDir, { recursive: true });
  await writeFile(join(issueDir, "title.txt"), issueTitle(changes, now.toISOString().slice(0, 10)));
  await writeFile(join(issueDir, "body.md"), issueBody(changes, now.toISOString().slice(0, 16).replace("T", " ") + " UTC"));
  console.log(`watch: ${changes.length} change(s): ${changes.map((c) => c.source.id).join(", ")}`);
} else console.log("watch: no changes");
