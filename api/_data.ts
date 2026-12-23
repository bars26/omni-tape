import type { Snapshot } from "../src/lib/types.ts";

const BASE = "https://raw.githubusercontent.com/bars26/omni-tape/data";
export const SITE = "https://omni-tape.vercel.app";

export async function readData<T>(file: string): Promise<T> {
  const res = await fetch(`${BASE}/${file}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** The snapshot and one of its markets; null when no market has that ticker. */
export async function readMarket(tk: string | null) {
  if (!tk) return null;
  const snap = await readData<Snapshot>("latest.json");
  const m = snap.markets.find((x) => x.tk === tk);
  return m ? { snap, m } : null;
}
