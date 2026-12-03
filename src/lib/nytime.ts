// New York wall-clock time, DST included, through the browser's own time-zone
// database (Intl, America/New_York). Swap payments and sessions are set in ET,
// so a fixed UTC offset would be an hour off for most of the year.

const TZ = "America/New_York";
const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  weekday: "short",
});
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface NyParts {
  y: number;
  m: number; // 1-12
  d: number;
  wd: number; // 0 = Sunday
  h: number;
  min: number;
}

export function nyParts(t: number): NyParts {
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, wd: WD[p.weekday] ?? 0, h: +p.hour % 24, min: +p.minute };
}

/** Seconds New York is ahead of UTC at `t` (-18000 in winter, -14400 in summer). */
export function nyOffset(t: number): number {
  const p = nyParts(t);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min) / 1000;
  return asUtc - Math.floor(t / 60) * 60;
}

/** Unix seconds of a New York wall-clock time (m is 1-12; d may run past the month end). */
export function nyToUnix(y: number, m: number, d: number, h: number, min: number): number {
  const wall = Date.UTC(y, m - 1, d, h, min) / 1000;
  let t = wall + 5 * 3600;
  for (let i = 0; i < 3; i++) t = wall - nyOffset(t);
  return t;
}

/** "Thu 3 Dec, 17:05 ET" */
export function nyText(t: number): string {
  const d = new Date(t * 1000);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
  const p = nyParts(t);
  return `${day}, ${String(p.h).padStart(2, "0")}:${String(p.min).padStart(2, "0")} ET`;
}
