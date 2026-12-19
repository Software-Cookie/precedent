import { HindsightClient } from "@vectorize-io/hindsight-client";
import type { Decision, Exception, ExceptionKind, Invoice, Precedent, Vendor } from "./types.ts";
import { inr } from "./exceptions.ts";

export interface MemoryCall { op: "retain" | "recall" | "reflect"; summary: string; result: string; ms: number; at: string }

const VERB = { approve: "approved", short_pay: "short-paid", hold: "held" } as const;
const KIND: Record<ExceptionKind, string> = {
  unlisted_charge: "charge not on the purchase order", price_variance: "price above the purchase order",
  short_delivery: "goods received short", no_po: "no purchase order", tax_difference: "GST difference",
  bank_change: "changed bank account", duplicate: "possible duplicate", multiple: "several exceptions at once",
};

export function describe(p: Precedent): string {
  const s = p.scope;
  const limits = [
    s.maxPct !== undefined && `up to ${s.maxPct}%`, s.maxAmount !== undefined && `up to ${inr(s.maxAmount)}`,
    s.validUntil && `until ${s.validUntil}`, s.oneOff && "this one time only",
  ].filter(Boolean).join(", ");
  return `On ${p.ruledOn} the controller ${VERB[p.action]} invoice ${p.invoiceId} from ${p.vendorName}. ` +
    `Exception: ${KIND[p.kind]}, ${p.cause}, ${inr(p.impact)} (${p.pct}%). Reason given: "${p.reason}"` +
    (limits ? ` Limits: ${limits}.` : "") +
    (p.overruledBy ? ` This ruling was later overruled by the decision on ${p.overruledBy} and must not be followed.` : "");
}

/**
 * All of the agent's learned state lives in one Hindsight bank. Nothing about past
 * rulings is kept in this process, so a restarted desk knows exactly what the bank knows.
 */
export class Memory {
  #client: HindsightClient;
  #ready: Promise<unknown> | null = null;
  readonly bank: string;
  readonly calls: MemoryCall[] = [];

  constructor(bank: string, env = process.env) {
    this.bank = bank;
    this.#client = new HindsightClient({
      baseUrl: env.HINDSIGHT_URL ?? "http://localhost:8899",
      ...(env.HINDSIGHT_API_KEY ? { apiKey: env.HINDSIGHT_API_KEY } : {}),
    });
  }

  #open() {
    // "chunks" keeps a ruling word for word. Nobody should be held to a paraphrase.
    this.#ready ??= this.#client.createBank(this.bank, {
      retainExtractionMode: "chunks",
      enableObservations: process.env.HINDSIGHT_OBSERVATIONS === "true",
      observationsMission: "Track how the controller treats each vendor's recurring invoice exceptions, and when that treatment changes.",
      reflectMission: "You brief accounts-payable staff on how invoice exceptions have been ruled on. State limits and expiry dates exactly. Never follow a ruling marked overruled. Say so when there is no ruling.",
    }).catch((err) => { this.#ready = null; throw err; });
    return this.#ready;
  }

  async #timed<T>(op: MemoryCall["op"], summary: string, run: () => Promise<T>, result: (t: T) => string): Promise<T> {
    await this.#open();
    const start = performance.now();
    const log = (r: string) => {
      this.calls.unshift({ op, summary, result: r, ms: Math.round(performance.now() - start), at: new Date().toISOString() });
      this.calls.length = Math.min(this.calls.length, 60);
    };
    try {
      const out = await run();
      log(result(out));
      return out;
    } catch (err) {
      log(`failed: ${(err as Error).message}`);
      throw err;
    }
  }

  /** Store a human ruling. The document id makes a replay an update, not a second vote. */
  async saveRuling(p: Precedent): Promise<void> {
    const text = describe(p);
    await this.#timed("retain", text, () => this.#client.retain(this.bank, text, {
      documentId: p.id,
      timestamp: `${p.ruledOn}T12:00:00Z`,
      context: "controller ruling on an invoice exception",
      tags: ["source:controller", `vendor:${p.vendorId}`, `exception:${p.kind}`],
      entities: [{ text: p.vendorName, type: "ORG" }, { text: p.cause, type: "CONCEPT" }],
      metadata: { precedent: JSON.stringify(p) },
    }), () => (p.overruledBy ? `${p.id} marked overruled` : `${p.id} stored`));
  }

  /** Record what the agent did alone. Tagged apart so recallRulings can never return it. */
  async saveAgentAction(inv: Invoice, vendor: Vendor, ex: Exception, d: Decision): Promise<void> {
    const relied = d.cited.filter((c) => c.applies).map((c) => c.precedent.invoiceId).join(", ");
    const text = `On ${inv.date} the agent ${VERB[d.action!]} invoice ${inv.id} from ${vendor.name} without asking. ` +
      `Exception: ${KIND[ex.kind]}, ${ex.cause}, ${inr(ex.impact)} (${ex.pct}%). It relied on the rulings on ${relied}.`;
    await this.#timed("retain", text, () => this.#client.retain(this.bank, text, {
      documentId: `action-${inv.id}`, timestamp: `${inv.date}T12:00:00Z`, context: "agent action",
      tags: ["source:agent", `vendor:${vendor.id}`], entities: [{ text: vendor.name, type: "ORG" }],
    }), () => `action-${inv.id} stored`);
  }

  async #recall(query: string, tags: string[]): Promise<Precedent[]> {
    const res = await this.#timed("recall", `${query}  [${tags.join(", ")}]`,
      () => this.#client.recall(this.bank, query, {
        types: ["world", "experience"], tags, tagsMatch: "all_strict", budget: "mid", maxTokens: 6000,
      }),
      (r) => {
        const ids = [...new Set(r.results.map((x) => x.document_id))];
        return ids.length ? `${ids.length} ruling(s): ${ids.join(", ")}` : "nothing found";
      });
    const byId = new Map<string, Precedent>();
    for (const r of res.results) {
      try {
        const p = JSON.parse(r.metadata?.precedent ?? "") as Precedent;
        byId.set(p.id, p);
      } catch { /* not a ruling we wrote */ }
    }
    return [...byId.values()].sort((a, b) => b.ruledOn.localeCompare(a.ruledOn));
  }

  /** Rulings on this vendor are binding. Only if there are none do we look at other vendors. */
  async recallRulings(vendor: Vendor, ex: Exception): Promise<{ binding: Precedent[]; persuasive: Precedent[] }> {
    const tags = ["source:controller", `exception:${ex.kind}`];
    const query = `${vendor.name}: ${KIND[ex.kind]}, ${ex.cause}`;
    const binding = await this.#recall(query, [...tags, `vendor:${vendor.id}`]);
    if (binding.length) return { binding, persuasive: [] };
    const others = await this.#recall(query, tags);
    return { binding, persuasive: others.filter((p) => p.vendorId !== vendor.id && !p.overruledBy) };
  }

  async brief(vendor: Vendor): Promise<string> {
    const res = await this.#timed("reflect", `How do we treat invoice exceptions from ${vendor.name}?`,
      () => this.#client.reflect(this.bank,
        `A new accounts-payable clerk is about to process invoices from ${vendor.name}. In at most four short sentences, tell them how its exceptions have been ruled on, with limits and dates, and what has changed.`,
        { tags: [`vendor:${vendor.id}`], tagsMatch: "all_strict", budget: "low" }),
      (r) => `${r.text.length} characters`);
    return res.text;
  }

  async forget(): Promise<void> {
    await this.#open();
    await this.#client.deleteBank(this.bank);
    this.#ready = null;
    this.calls.length = 0;
  }
}
