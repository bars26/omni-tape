// Words and numbers shown for swap funding on market pages and in the calculator.
// Kept apart from main.ts so the exact text a reader sees can be tested.

import { DASH, money } from "../format.ts";
import type { Side, SwapHold } from "./calc.ts";

export const RATE_MISSING = "Rate not published for this side";

/** "Fri 4 Dec, 22:00 UTC" */
export function payTime(t: number): string {
  const d = new Date(t * 1000);
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}, ${d.toISOString().slice(11, 16)} UTC`;
}

export function untilText(t: number, now = Date.now() / 1000): string {
  const s = t - now;
  if (s <= 0) return "due now";
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 172800) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86400)} days`;
}

/** One payment's own rate, sign kept: -0.000944 -> "-0.0944%", 0 -> "0.00%". */
export function payRate(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return DASH;
  const s = (Math.abs(x) * 100).toPrecision(3);
  return `${x < 0 ? "-" : ""}${s}%`;
}

/** What one payment does to a position, the dollar figure always positive: "pays $1.40", "receives $9.44". */
export function payWords(usd: number | null): string {
  if (usd === null) return RATE_MISSING;
  if (usd === 0) return "pays $0.00";
  return usd > 0 ? `pays <b>${money(usd)}</b>` : `receives <b class="pos">${money(-usd)}</b>`;
}

/** The sentence under the calculator table; it must agree with the table's funding cell. */
export function swapFundLine(h: SwapHold, side: Side, rate: number | null, now = Date.now() / 1000): string {
  const at = h.nextAt === null ? "" : `<b>${payTime(h.nextAt)}</b> (${untilText(h.nextAt, now)})`;
  if (h.status === "unpublished") return `Omni has not published the next payment's rates yet (it does so after each payment), so funding is not included.`;
  if (h.status === "after-hold") return `No funding payment falls inside your hold: the next one is on ${payTime(h.nextAt!)}, after you close, so funding is $0.00.`;
  if (h.status === "no-rate")
    return `Your hold includes the payment on ${at}, but Omni lists no ${side} rate for it: ${RATE_MISSING.toLowerCase()}. Funding and the total are unknown; the open and close costs above still apply.`;
  const what = h.known === 0 ? "you pay $0.00" : h.known! > 0 ? `you pay <b>${money(h.known)}</b>` : `you receive <b class="pos">${money(-h.known!)}</b>`;
  const later =
    h.later > 0
      ? ` It also runs through about ${h.later} more daily close${h.later === 1 ? "" : "s"}; Omni has not published ${h.later === 1 ? "that rate" : "those rates"} yet, so ${h.later === 1 ? "it is" : "they are"} left out and the total covers only the known part.`
      : "";
  return `Your hold includes the payment on ${at}: at the published ${side} rate of ${payRate(rate)}, ${what}.${later}`;
}
