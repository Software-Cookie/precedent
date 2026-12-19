import assert from "node:assert/strict";
import { test } from "node:test";
import { controller, invoices, purchaseOrders, vendors } from "../data/scenario.ts";
import { decide } from "../src/decide.ts";
import { Desk } from "../src/desk.ts";
import { findExceptions } from "../src/exceptions.ts";
import { compileScope, type AskJson } from "../src/llm.ts";
import type { Memory } from "../src/memory.ts";
import { covers, readScope, strictest } from "../src/scope.ts";
import type { Exception, Precedent, Vendor } from "../src/types.ts";

const noModel: AskJson = async () => null;
const says = (reply: Record<string, unknown>): AskJson => async () => reply;

const ex = (o: Partial<Exception> = {}): Exception => ({ kind: "unlisted_charge", cause: "Diesel surcharge", detail: "", impact: 3_000, pct: 4, ...o });
const ruling = (n: number, o: Partial<Precedent> = {}): Precedent => ({
  id: `ruling-${n}`, invoiceId: `INV-${n}`, vendorId: "deccan", vendorName: "Deccan Roadlines", kind: "unlisted_charge", action: "approve",
  cause: "Diesel surcharge", reason: "ok", impact: 3_000, pct: 4, scope: { maxPct: 5 }, ruledOn: "2026-11-02", overruledBy: null, ...o,
});
const on = (binding: Precedent[], e = ex(), model = noModel, persuasive: Precedent[] = []) => decide(e, "2026-11-16", { binding, persuasive }, model);

test("autonomy is earned: none asks, one drafts, two acts", async () => {
  assert.equal((await on([])).level, "ask");
  assert.equal((await on([ruling(1)])).level, "draft");
  const d = await on([ruling(1), ruling(2)]);
  assert.equal(d.level, "auto");
  assert.equal(d.action, "approve");
});

test("limits, expiry, one-offs and overruled rulings do not count", async () => {
  assert.equal((await on([ruling(1), ruling(2)], ex({ pct: 7.8 }))).level, "ask");
  assert.equal((await on([ruling(1), ruling(2, { scope: { maxPct: 5, validUntil: "2026-11-15" } })])).level, "draft");
  assert.equal((await on([ruling(1, { scope: { oneOff: true } }), ruling(2, { scope: { oneOff: true } })])).level, "ask");
  assert.equal((await on([ruling(1, { overruledBy: "X" }), ruling(2, { overruledBy: "X" })])).level, "ask");
});

test("a ruling with no stated limit does not stretch to a much larger amount", () => {
  assert.equal(covers(ruling(1, { scope: {} }), ex({ impact: 3_700 }), "2026-11-16").ok, true);
  assert.equal(covers(ruling(1, { scope: {} }), ex({ impact: 4_000 }), "2026-11-16").ok, false);
});

test("disagreeing rulings, other vendors, large sums and fraud patterns never clear alone", async () => {
  assert.equal((await on([ruling(1), ruling(2, { action: "hold" })])).level, "ask");
  assert.equal((await on([], ex(), noModel, [ruling(1), ruling(2)])).level, "ask");
  assert.equal((await on([ruling(1), ruling(2)], ex({ impact: 60_000 }))).level, "draft");
  for (const kind of ["bank_change", "duplicate", "multiple"] as const)
    assert.equal((await on([ruling(1, { kind }), ruling(2, { kind }), ruling(3, { kind })], ex({ kind }))).level, "ask");
});

test("a silent model means asking, a model answer can only match listed rulings", async () => {
  const other = ex({ cause: "Fuel adjustment levy" });
  assert.equal((await on([ruling(1), ruling(2)], other, noModel)).level, "ask");
  assert.equal((await on([ruling(1), ruling(2)], other, says({ same: [1] }))).level, "auto");
  assert.equal((await on([ruling(1), ruling(2)], other, says({ same: [99, "x"] }))).level, "ask");
});

test("limits are read from plain words, and the stricter reading wins", async () => {
  assert.deepEqual(readScope("Fine up to 5% until 31 December 2026."), { maxPct: 5, validUntil: "2026-12-31" });
  assert.deepEqual(readScope("Up to ₹12,000."), { maxAmount: 12_000 });
  assert.deepEqual(readScope("Just this once."), { oneOff: true });
  assert.deepEqual(strictest({ maxPct: 5 }, { maxPct: 4, oneOff: true }), { maxPct: 4, oneOff: true });
  const invented = await compileScope(says({ maxPct: 40, maxAmount: 9_999 }), "Fine, up to 5%.", "2026-11-02");
  assert.deepEqual(invented, { maxPct: 5 });
});

test("ordinary wording is not mistaken for a one-off", async () => {
  assert.deepEqual(await compileScope(says({ oneOff: true }), "Index pass-through again. Up to 4%.", "2026-11-09"), { maxPct: 4 });
  assert.deepEqual(await compileScope(says({ oneOff: true }), "Pay only what the receipt shows.", "2026-11-09"), {});
});

test("a hold reaches cases as large as the one refused, not smaller ones", async () => {
  const hold = ruling(3, { action: "hold", pct: 7.8, scope: {} });
  assert.equal(covers(hold, ex({ pct: 4.5 }), "2026-11-24").ok, false);
  assert.equal(covers(hold, ex({ pct: 8.1 }), "2026-11-24").ok, true);
  assert.equal((await on([hold, ruling(1), ruling(2)], ex({ pct: 4.5 }))).level, "auto");
});

test("the scenario raises an exception for exactly the invoices the controller rules on", () => {
  for (const [i, inv] of invoices.entries()) {
    const found = findExceptions(inv, vendors.find((v) => v.id === inv.vendorId)!, purchaseOrders.find((p) => p.id === inv.po), invoices.slice(0, i));
    assert.equal(found.length, controller[inv.id] ? 1 : 0, inv.id);
    if (found[0]) assert.notEqual(found[0].kind, "multiple", inv.id);
  }
});

/** In-memory stand-in with the same contract as the Hindsight-backed Memory. */
function fakeMemory(fail = false) {
  const docs = new Map<string, Precedent>();
  return {
    docs, calls: [],
    saveRuling: async (p: Precedent) => { docs.set(p.id, p); },
    saveAgentAction: async () => {},
    recallRulings: async (v: Vendor, e: Exception) => {
      if (fail) throw new Error("down");
      const all = [...docs.values()].filter((p) => p.kind === e.kind);
      const binding = all.filter((p) => p.vendorId === v.id);
      return { binding, persuasive: binding.length ? [] : all };
    },
  };
}
const deskWith = (m: ReturnType<typeof fakeMemory>) => new Desk(m as unknown as Memory, noModel);

test("overturning the agent retires the rulings it used and reopens what it settled on them", async () => {
  const m = fakeMemory(), desk = deskWith(m);
  for (const w of [1, 2, 3]) { await desk.openWeek(w); await desk.answerWeek(w); }
  await desk.openWeek(4);
  assert.equal(desk.cases.get("LK-2166")!.decision.level, "auto");
  assert.equal(desk.cases.get("LK-2171")!.decision.level, "auto");
  await desk.rule("LK-2166", "hold", "New fixed-rate contract.");
  assert.equal(desk.cases.get("LK-2166")!.overturned, true);
  assert.equal(m.docs.get("ruling-LK-2081")!.overruledBy, "LK-2166");
  const later = desk.cases.get("LK-2171")!.decision;
  assert.equal(later.level, "draft");
  assert.equal(later.action, "hold");
});

test("replaying an invoice updates its ruling instead of adding a vote", async () => {
  const m = fakeMemory(), desk = deskWith(m);
  await desk.openWeek(1); await desk.answerWeek(1);
  const before = m.docs.size;
  desk.cases.clear();
  await desk.openWeek(1); await desk.answerWeek(1);
  assert.equal(m.docs.size, before);
});

test("when memory is down the agent asks", async () => {
  const desk = deskWith(fakeMemory(true));
  await desk.openWeek(1);
  for (const c of desk.cases.values()) assert.ok(c.decision.level === "ask" || c.decision.level === "clean");
});
