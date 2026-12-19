import type { AskJson } from "./llm.ts";
import { sameCause } from "./llm.ts";
import { covers } from "./scope.ts";
import { inr } from "./exceptions.ts";
import type { Cited, Decision, Exception, ExceptionKind, Precedent } from "./types.ts";

/** Fraud patterns and tangled invoices go to a person however many precedents exist. */
export const NEVER_ALONE: Partial<Record<ExceptionKind, string>> = {
  bank_change: "Changed bank details always need a person.",
  duplicate: "Possible duplicates always need a person.",
  multiple: "More than one exception on an invoice always needs a person.",
};
/** Agreeing rulings needed before the agent acts without asking. */
export const RULINGS_TO_ACT = 2;
/** Largest amount in question the agent may settle alone, whatever the precedents say. */
export const MAX_ALONE = 50_000;

const ask = (why: string, cited: Cited[] = [], persuasive: Precedent[] = []): Decision =>
  ({ level: "ask", action: null, why, cited, persuasive });

/**
 * Memory supplies rulings, the model may strike out ones about a different cause,
 * and this function decides. The model can shrink the set of precedents, never add to it.
 */
export async function decide(
  ex: Exception, date: string,
  recalled: { binding: Precedent[]; persuasive: Precedent[] }, model: AskJson,
): Promise<Decision> {
  const { binding, persuasive } = recalled;
  const never = NEVER_ALONE[ex.kind];
  if (never) return ask(never, binding.map((precedent) => ({ precedent, applies: false, why: "Background only" })));

  if (!binding.length) {
    const similar = await sameCause(model, ex.cause, persuasive);
    const shown = persuasive.filter((p) => similar.get(p.id)).slice(0, 2);
    return ask(shown.length
      ? `No ruling for this vendor yet. ${shown[0]!.vendorName} had a similar case, which is not enough to act on.`
      : "No ruling on anything like this yet.", [], shown);
  }

  const same = await sameCause(model, ex.cause, binding);
  const cited: Cited[] = binding.map((precedent) => {
    if (!same.get(precedent.id)) return { precedent, applies: false, why: `About "${precedent.cause}", a different cause` };
    const c = covers(precedent, ex, date);
    return { precedent, applies: c.ok, why: c.why };
  });

  const live = cited.filter((c) => c.applies);
  if (!live.length) {
    const nearest = cited.find((c) => same.get(c.precedent.id)) ?? cited[0]!;
    return ask(`Earlier rulings do not reach this case. ${nearest.why}.`, cited);
  }
  if (new Set(live.map((c) => c.precedent.action)).size > 1) return ask("Earlier rulings disagree with each other.", cited);

  const action = live[0]!.precedent.action;
  if (live.length < RULINGS_TO_ACT)
    return { level: "draft", action, cited, persuasive: [], why: `One ruling covers this, on ${live[0]!.precedent.invoiceId}. One more and I can handle it alone.` };
  if (ex.impact > MAX_ALONE)
    return { level: "draft", action, cited, persuasive: [], why: `Precedents agree, but ${inr(ex.impact)} is over the ${inr(MAX_ALONE)} I may settle alone.` };
  return { level: "auto", action, cited, persuasive: [], why: `${live.length} rulings cover this and agree: ${live.map((c) => c.precedent.invoiceId).join(", ")}.` };
}
