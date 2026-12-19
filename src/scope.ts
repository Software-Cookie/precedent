import type { Exception, Precedent, Scope } from "./types.ts";
import { inr } from "./exceptions.ts";

/** With no stated limit, a ruling covers amounts up to this multiple of the one ruled on. */
export const HEADROOM = 1.25;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Plain-text reader for limits. Runs alongside the model so a missed limit cannot widen a ruling. */
export function readScope(reason: string): Scope {
  const s: Scope = {};
  const pct = reason.match(/(\d+(?:\.\d+)?)\s*(?:%|percent)/i);
  if (pct) s.maxPct = Number(pct[1]);
  const amt = reason.match(/(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d+)?)/i);
  if (amt) s.maxAmount = Number(amt[1]!.replace(/,/g, ""));
  const day = reason.match(/(?:until|till|through|before|by)\s+(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i);
  const month = day ? MONTHS.indexOf(day[2]!.toLowerCase()) : -1;
  if (day && month >= 0)
    s.validUntil = `${day[3]}-${String(month + 1).padStart(2, "0")}-${day[1]!.padStart(2, "0")}`;
  if (/\bone[- ]?(?:time|off)\b|\bjust (?:this )?once\b|\bonly this (?:time|once|invoice)\b/i.test(reason)) s.oneOff = true;
  return s;
}

/** Merge two readings, keeping the stricter limit wherever they disagree. */
export function strictest(a: Scope, b: Scope): Scope {
  const low = <T extends number | string>(x?: T, y?: T) => (x === undefined ? y : y === undefined ? x : x < y ? x : y);
  const out: Scope = {};
  const maxPct = low(a.maxPct, b.maxPct); if (maxPct !== undefined) out.maxPct = maxPct;
  const maxAmount = low(a.maxAmount, b.maxAmount); if (maxAmount !== undefined) out.maxAmount = maxAmount;
  const validUntil = low(a.validUntil, b.validUntil); if (validUntil !== undefined) out.validUntil = validUntil;
  if (a.oneOff || b.oneOff) out.oneOff = true;
  return out;
}

/** Accept only well-formed limits; anything else from a model or a browser is dropped. */
export function cleanScope(raw: unknown): Scope {
  const r = (raw ?? {}) as Record<string, unknown>;
  const s: Scope = {};
  if (typeof r.maxPct === "number" && r.maxPct > 0 && r.maxPct <= 100) s.maxPct = r.maxPct;
  if (typeof r.maxAmount === "number" && r.maxAmount > 0 && Number.isFinite(r.maxAmount)) s.maxAmount = r.maxAmount;
  if (typeof r.validUntil === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.validUntil) && !Number.isNaN(Date.parse(r.validUntil)))
    s.validUntil = r.validUntil;
  if (r.oneOff === true) s.oneOff = true;
  return s;
}

/** Does this ruling reach this case? Returns the reason either way. */
export function covers(p: Precedent, ex: Exception, date: string): { ok: boolean; why: string } {
  const no = (why: string) => ({ ok: false, why });
  if (p.overruledBy) return no(`Overruled by the decision on ${p.overruledBy}`);
  if (p.scope.oneOff) return no("Ruled as a one-off");
  if (p.scope.validUntil && date > p.scope.validUntil) return no(`Expired on ${p.scope.validUntil}`);
  // A hold has no ceiling. Refusing 7.8% says nothing about 4%, but it does cover 8%.
  if (p.action === "hold") return ex.pct < p.pct ? no(`${ex.pct}% is below the ${p.pct}% it refused`) : { ok: true, why: "Same or larger than what it refused" };
  if (p.scope.maxPct !== undefined && ex.pct > p.scope.maxPct) return no(`${ex.pct}% is over its ${p.scope.maxPct}% limit`);
  if (p.scope.maxAmount !== undefined && ex.impact > p.scope.maxAmount)
    return no(`${inr(ex.impact)} is over its ${inr(p.scope.maxAmount)} limit`);
  if (p.scope.maxPct === undefined && p.scope.maxAmount === undefined && ex.impact > p.impact * HEADROOM)
    return no(`${inr(ex.impact)} is well above the ${inr(p.impact)} it was made on`);
  return { ok: true, why: "Within its limits" };
}
