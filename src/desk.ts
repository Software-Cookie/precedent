import { controller, invoices, purchaseOrders, vendors } from "../data/scenario.ts";
import { decide } from "./decide.ts";
import { findExceptions, round2, subtotal, total } from "./exceptions.ts";
import { chatModel, compileScope, type AskJson } from "./llm.ts";
import type { Memory } from "./memory.ts";
import type { Action, Decision, Exception, Invoice, Precedent, Scope, Vendor } from "./types.ts";

export interface Ruling { action: Action; reason: string; scope: Scope }
export interface Case {
  invoice: Invoice; vendor: Vendor; exception: Exception | null; decision: Decision;
  ruling: Ruling | null; overturned: boolean;
}
export class BadRequest extends Error {}

export const WEEKS = [...new Set(invoices.map((i) => i.week))].sort();
const vendorOf = (inv: Invoice) => vendors.find((v) => v.id === inv.vendorId)!;
const asking = (why: string): Decision => ({ level: "ask", action: null, why, cited: [], persuasive: [] });

/** Amount that leaves the bank for a given action. */
export function payable(c: Case, action: Action): number {
  if (action === "hold") return 0;
  if (action === "approve" || !c.exception) return total(c.invoice);
  return round2((subtotal(c.invoice) - c.exception.impact) * (1 + c.vendor.gst));
}

/** One person's desk: the invoices opened so far, and a handle on the memory bank. */
export class Desk {
  readonly memory: Memory;
  readonly model: AskJson;
  readonly cases = new Map<string, Case>();
  useMemory = true;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(memory: Memory, model: AskJson = chatModel()) { this.memory = memory; this.model = model; }

  /** Rulings change later decisions, so every mutation on a desk runs in order. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(job);
    this.#queue = next.catch(() => {});
    return next;
  }

  async #consider(inv: Invoice): Promise<void> {
    const vendor = vendorOf(inv);
    const earlier = invoices.slice(0, invoices.indexOf(inv));
    const exception = findExceptions(inv, vendor, purchaseOrders.find((p) => p.id === inv.po), earlier)[0] ?? null;
    let decision: Decision;
    if (!exception)
      decision = { ...asking("Matches the order, the receipt and the vendor master."), level: "clean", action: "approve" };
    else if (!this.useMemory)
      decision = asking("Memory is off, so every exception looks new.");
    else {
      try {
        decision = await decide(exception, inv.date, await this.memory.recallRulings(vendor, exception), this.model);
        if (decision.level === "auto") await this.memory.saveAgentAction(inv, vendor, exception, decision);
      } catch (err) {
        console.error(`memory unavailable: ${(err as Error).message}`);
        decision = asking("I could not reach my memory, so I am not deciding this one.");
      }
    }
    this.cases.set(inv.id, { invoice: inv, vendor, exception, decision, ruling: null, overturned: false });
  }

  async openWeek(week: number): Promise<void> {
    if (!WEEKS.includes(week)) throw new BadRequest("No such week");
    for (const inv of invoices) if (inv.week === week && !this.cases.has(inv.id)) await this.#consider(inv);
  }

  async rule(invoiceId: string, action: Action, rawReason: string, scope?: Scope): Promise<void> {
    const c = this.cases.get(invoiceId);
    if (!c?.exception) throw new BadRequest("There is no exception to rule on");
    if (c.ruling) throw new BadRequest("This invoice already has a ruling");
    if (!["approve", "short_pay", "hold"].includes(action)) throw new BadRequest("Unknown action");
    if (action === "short_pay" && c.exception.kind !== "short_delivery") throw new BadRequest("Short pay only fits a short delivery");
    const reason = rawReason.trim().slice(0, 600);
    if (!reason) throw new BadRequest("Give a reason. It is what the agent learns from.");

    const limits = { ...(scope ?? (await compileScope(this.model, reason, c.invoice.date))) };
    if (action === "hold") { delete limits.maxPct; delete limits.maxAmount; } // numbers in a refusal are not permission
    const against = c.decision.cited.filter((x) => x.applies && x.precedent.action !== action).map((x) => x.precedent);
    if (this.useMemory) {
      const { id, vendorId, date } = c.invoice;
      const { kind, cause, impact, pct } = c.exception;
      const ruling: Precedent = {
        id: `ruling-${id}`, invoiceId: id, vendorId, vendorName: c.vendor.name, kind, action, cause, reason,
        impact, pct, scope: limits, ruledOn: date, overruledBy: null,
      };
      // Retire the old rulings first: if this fails halfway, the agent asks more, not less.
      for (const p of against) await this.memory.saveRuling({ ...p, overruledBy: id });
      await this.memory.saveRuling(ruling);
    }
    c.overturned = c.decision.level === "auto" && c.decision.action !== action;
    c.ruling = { action, reason, scope: limits };
    if (this.useMemory) await this.#revisit(c, new Set(against.map((p) => p.id)));
  }

  /** A new ruling reopens this week's unsettled cases, and any the agent settled on a ruling just overruled. */
  async #revisit(ruled: Case, overruled: Set<string>): Promise<void> {
    for (const c of [...this.cases.values()]) {
      if (c.ruling || c.invoice.week !== ruled.invoice.week || c.vendor.id !== ruled.vendor.id) continue;
      if (c.exception?.kind !== ruled.exception!.kind) continue;
      const waiting = c.decision.level === "ask" || c.decision.level === "draft";
      if (waiting || c.decision.cited.some((x) => x.applies && overruled.has(x.precedent.id))) await this.#consider(c.invoice);
    }
  }

  /** Answer everything still waiting the way the scripted controller would, and correct wrong calls. */
  async answerWeek(week: number): Promise<void> {
    for (const inv of invoices.filter((i) => i.week === week)) {
      const c = this.cases.get(inv.id), answer = controller[inv.id];
      if (!c?.exception || c.ruling || !answer) continue;
      if (c.decision.level === "auto" && c.decision.action === answer.action) continue;
      await this.rule(inv.id, answer.action, answer.reason);
    }
  }

  stats() {
    return WEEKS.map((week) => {
      const cs = [...this.cases.values()].filter((c) => c.invoice.week === week && c.exception);
      const count = (level: string) => cs.filter((c) => c.decision.level === level).length;
      return {
        week, exceptions: cs.length, asked: count("ask"), drafted: count("draft"),
        alone: count("auto"), overturned: cs.filter((c) => c.overturned).length,
      };
    });
  }
}
