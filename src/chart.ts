// Tiny dependency-free SVG line chart with a hover readout. Drawn at the box's real
// pixel width (and redrawn when that changes), so text and lines are never stretched.

import { FULL_RES_SECONDS, HOURLY_SECONDS } from "./lib/history.ts";

export type Point = [number, number | null]; // [unix seconds, value]

export interface Series {
  label: string;
  color: string; // CSS color or var()
  points: Point[];
  width?: number;
}

export interface ChartOpts {
  title: string;
  series: Series[];
  fmt: (v: number) => string;
  zeroLine?: boolean;
  height?: number;
  focus?: string; // label of the series that matters most: drawn last and full, the others fade
}

const HOUR = 3600;
const DAY = 86400;

/**
 * Longest silence that still counts as a continuous line. The archive thins with age
 * (every snapshot for 7 days, first of each hour to 30 days, first of each 4 hours
 * after that), so the limit has to grow with it: two rows of neighbouring 4-hour
 * buckets can be almost 8 hours apart.
 */
export function maxGap(age: number): number {
  return age > HOURLY_SECONDS - 8 * HOUR ? 9 * HOUR : age > FULL_RES_SECONDS ? 4 * HOUR : 3 * HOUR;
}

/** Split a series into runs with no hole in them; `end` is the newest time on the chart. */
export function segments(points: Point[], end: number): [number, number][][] {
  const out: [number, number][][] = [];
  let run: [number, number][] | null = null;
  for (const [t, v] of points) {
    if (v === null || !Number.isFinite(v)) {
      run = null;
      continue;
    }
    if (!run || t - run[run.length - 1][0] > maxGap(end - run[run.length - 1][0])) out.push((run = []));
    run.push([t, v]);
  }
  return out;
}

/** Round axis values (1, 2, 2.5 or 5 × 10ⁿ apart) inside [lo, hi]: the finest step giving at most want + 1 of them. */
export function niceTicks(lo: number, hi: number, want = 4): number[] {
  if (!(hi > lo)) return [lo];
  const mag = 10 ** Math.floor(Math.log10((hi - lo) / want) - 1);
  for (const k of [5, 10, 20, 25, 50, 100, 200, 250, 500]) {
    const step = k * mag;
    const from = Math.ceil(lo / step - 1e-9);
    const n = Math.floor(hi / step + 1e-9) - from + 1;
    if (n <= want + 1 && n > 0) return Array.from({ length: n }, (_, i) => Number(((from + i) * step).toPrecision(12)) + 0);
  }
  return [lo, hi];
}

/** "$200.00M" -> "$200M", "1.50%" -> "1.5%": axis values are round, so the zeros say nothing. */
export const trimZeros = (s: string) => s.replace(/(\.\d*?)0+(?=\D*$)/, "$1").replace(/\.(?=\D*$)/, "");

const TIME_STEPS = [HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 60 * DAY, 120 * DAY];

/** Axis times on whole UTC hours or days, at most `max` of them. */
export function timeTicks(t0: number, t1: number, max: number): number[] {
  const step = TIME_STEPS.find((s) => (t1 - t0) / s <= Math.max(1, max)) ?? 365 * DAY;
  const out: number[] = [];
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) out.push(t);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14 Nov" at midnight UTC, "18:00" within a day. */
export function timeLabel(t: number): string {
  const d = new Date(t * 1000);
  return t % DAY === 0 ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : d.toISOString().slice(11, 16);
}

// One watcher per chart box, replaced when the box is drawn again with other data.
const watchers = new WeakMap<HTMLElement, ResizeObserver>();
// Lines the reader switched off in the legend; kept while the range changes.
const hiddenLines = new WeakMap<HTMLElement, Set<string>>();

export function renderChart(host: HTMLElement, opts: ChartOpts): void {
  watchers.get(host)?.disconnect();
  watchers.delete(host);
  const hidden = hiddenLines.get(host) ?? new Set<string>();
  hiddenLines.set(host, hidden);
  const shown = opts.series.filter((s) => s.points.some((p) => p[1] !== null));
  const legend = shown
    .map((s) =>
      shown.length > 1
        ? `<button type="button" class="lg" data-line="${s.label}" aria-pressed="${!hidden.has(s.label)}" title="Show or hide ${s.label}"><i style="background:${s.color}"></i>${s.label}</button>`
        : `<span class="lg"><i style="background:${s.color}"></i>${s.label}</span>`,
    )
    .join("");
  const head = `<div class="chart-head"><h3>${opts.title}</h3><div class="legend">${legend}</div></div>`;
  const n = opts.series.reduce((a, s) => a + s.points.filter((p) => p[1] !== null && Number.isFinite(p[1])).length, 0);
  if (n < 2) {
    host.innerHTML = `<div class="chart">${head}<p class="muted empty">Not enough history yet. A snapshot is taken every 15 minutes.</p></div>`;
    return;
  }
  const H = opts.height ?? 200;
  host.innerHTML = `<div class="chart">${head}<div class="chart-box" style="height:${H}px"></div></div>`;
  const box = host.querySelector<HTMLElement>(".chart-box")!;
  let drawn = 0;
  const redraw = (force = false) => {
    const w = Math.round(box.clientWidth);
    if (w < 40 || (w === drawn && !force)) return; // folded away (platform charts on phones) or unchanged
    drawn = w;
    draw(box, { ...opts, series: opts.series.filter((s) => !hidden.has(s.label)) }, w, H);
  };
  redraw();
  host.querySelectorAll<HTMLButtonElement>("[data-line]").forEach((b) => {
    const label = b.dataset.line!;
    b.addEventListener("click", () => {
      if (hidden.has(label)) hidden.delete(label);
      else if (shown.filter((s) => !hidden.has(s.label)).length > 1) hidden.add(label); // the last line stays
      b.setAttribute("aria-pressed", String(!hidden.has(label)));
      redraw(true);
    });
    // Pointing at a name brings its line forward.
    const lift = (on: boolean) => box.querySelectorAll<SVGPathElement>("path[data-l]").forEach((p) => p.classList.toggle("lift", on && p.dataset.l === label));
    b.addEventListener("pointerenter", () => lift(true));
    b.addEventListener("pointerleave", () => lift(false));
    b.addEventListener("focus", () => lift(true));
    b.addEventListener("blur", () => lift(false));
  });
  const ro = new ResizeObserver(() => redraw());
  ro.observe(box);
  watchers.set(host, ro);
}

function draw(box: HTMLElement, opts: ChartOpts, W: number, H: number): void {
  const all = opts.series.flatMap((s) => s.points.filter((p): p is [number, number] => p[1] !== null && Number.isFinite(p[1])));
  if (!all.length) {
    box.innerHTML = `<p class="muted empty">Nothing to draw for this range.</p>`;
    return;
  }
  let t0 = Infinity, t1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [t, v] of all) {
    t0 = Math.min(t0, t);
    t1 = Math.max(t1, t);
    y0 = Math.min(y0, v);
    y1 = Math.max(y1, v);
  }
  if (opts.zeroLine) {
    y0 = Math.min(y0, 0);
    y1 = Math.max(y1, 0);
  }
  if (y0 === y1) {
    const d = Math.abs(y0) * 0.05 || 1;
    y0 -= d;
    y1 += d;
  }
  const small = H < 150;
  const yt = niceTicks(y0, y1, small ? 2 : 4);
  const labels = yt.map((v) => trimZeros(opts.fmt(v)));
  // Left margin fits the longest label (about 6.4 px a character at 11 px).
  const pad = { l: Math.ceil(Math.max(...labels.map((s) => s.length)) * 6.4) + 10, r: 8, t: 8, b: 22 };
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => pad.l + ((t - t0) / span) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);

  const paths = [...opts.series]
    .sort((a, b) => Number(a.label === opts.focus) - Number(b.label === opts.focus)) // the focus line on top
    .map((s) => {
      const d = segments(s.points, t1)
        .map((run) => run.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("") + (run.length === 1 ? "h0" : "")) // a lone point still shows as a dot
        .join("");
      const faded = opts.focus && opts.focus !== s.label && opts.series.some((o) => o.label === opts.focus);
      return d ? `<path d="${d}" data-l="${s.label}" class="${faded ? "faded" : ""}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 1.6}" stroke-linejoin="round" stroke-linecap="round"/>` : "";
    })
    .join("");
  const grid = yt
    .map((v, i) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"/><text x="${pad.l - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${labels[i]}</text>`)
    .join("");
  const zero = opts.zeroLine && y0 < 0 && y1 > 0 ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="zero"/>` : "";
  const xt = timeTicks(t0, t1, (W - pad.l - pad.r) / 70)
    .map((t) => {
      const px = x(t);
      const at = px < pad.l + 16 ? "start" : px > W - pad.r - 16 ? "end" : "middle";
      return `<text x="${px.toFixed(1)}" y="${H - 5}" text-anchor="${at}">${timeLabel(t)}</text>`;
    })
    .join("");

  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${opts.title}">${grid}${zero}${paths}${xt}<line class="cursor" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"/></svg><div class="tip" hidden></div>`;

  const svg = box.querySelector("svg")!;
  const tip = box.querySelector<HTMLDivElement>(".tip")!;
  const cursor = box.querySelector<SVGLineElement>(".cursor")!;
  const times = [...new Set(all.map((p) => p[0]))].sort((a, b) => a - b);
  const byTime = opts.series.map((s) => new Map(s.points));
  const move = (ev: PointerEvent) => {
    const r = svg.getBoundingClientRect();
    const t = t0 + ((ev.clientX - r.left - pad.l) / (W - pad.l - pad.r)) * span;
    let best = times[0];
    for (const tt of times) if (Math.abs(tt - t) < Math.abs(best - t)) best = tt;
    const cx = x(best);
    cursor.setAttribute("x1", cx.toFixed(1));
    cursor.setAttribute("x2", cx.toFixed(1));
    cursor.setAttribute("visibility", "visible");
    const rows = opts.series
      .map((s, i) => {
        const v = byTime[i].get(best);
        return v !== null && v !== undefined ? `<div><i style="background:${s.color}"></i>${s.label}<b>${opts.fmt(v)}</b></div>` : "";
      })
      .join("");
    tip.innerHTML = `<div class="tip-t">${new Date(best * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</div>${rows}`;
    tip.hidden = false;
    tip.style.left = `${Math.max(0, Math.min(cx + 12, W - tip.offsetWidth))}px`;
  };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cursor.setAttribute("visibility", "hidden");
  });
}
