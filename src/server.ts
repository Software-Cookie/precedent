import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { COMPANY, controller, purchaseOrders, vendors } from "../data/scenario.ts";
import { BadRequest, Desk, payable, WEEKS } from "./desk.ts";
import { subtotal, total } from "./exceptions.ts";
import { compileScope } from "./llm.ts";
import { Memory } from "./memory.ts";
import { cleanScope } from "./scope.ts";
import type { Action } from "./types.ts";

const MAX_DESKS = 200;
const desks = new Map<string, Desk>();

function deskFor(id: unknown): Desk {
  if (typeof id !== "string" || !/^[a-z0-9-]{8,40}$/.test(id)) throw new BadRequest("Bad desk id");
  const desk = desks.get(id) ?? new Desk(new Memory(`precedent-${id}`));
  desks.delete(id);
  desks.set(id, desk); // most recently used goes last
  if (desks.size > MAX_DESKS) desks.delete(desks.keys().next().value!);
  return desk;
}

const view = (desk: Desk) => ({
  company: COMPANY, weeks: WEEKS, bank: desk.memory.bank, useMemory: desk.useMemory, stats: desk.stats(), calls: desk.memory.calls,
  cases: [...desk.cases.values()].map((c) => ({
    ...c, subtotal: subtotal(c.invoice), total: total(c.invoice),
    po: purchaseOrders.find((p) => p.id === c.invoice.po) ?? null,
    payable: { approve: payable(c, "approve"), short_pay: payable(c, "short_pay"), hold: 0 },
    example: controller[c.invoice.id] ?? null,
  })),
});

type Body = Record<string, unknown>;
/** Anything that reads and then changes a desk. Each runs alone on that desk's queue. */
const routes: Record<string, (desk: Desk, b: Body) => Promise<void>> = {
  state: async () => {},
  open: (d, b) => d.openWeek(Number(b.week)),
  answer: (d, b) => d.answerWeek(Number(b.week)),
  rule: (d, b) => d.rule(String(b.invoiceId), b.action as Action, String(b.reason ?? ""), b.scope ? cleanScope(b.scope) : undefined),
  memory: async (d, b) => { d.useMemory = b.on === true; d.cases.clear(); },
  restart: async (d) => { d.cases.clear(); },
  forget: async (d) => { await d.memory.forget(); d.cases.clear(); },
};

async function readBody(req: IncomingMessage): Promise<Body> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 20_000) throw new BadRequest("Request too large");
  }
  try {
    const parsed: unknown = JSON.parse(text || "{}");
    if (parsed && typeof parsed === "object") return parsed as Body;
  } catch { /* fall through */ }
  throw new BadRequest("Invalid JSON");
}

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

async function handle(req: IncomingMessage, res: ServerResponse) {
  const send = (status: number, data: unknown) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
  const path = new URL(req.url ?? "/", "http://localhost").pathname;
  try {
    const file = FILES[path];
    if (req.method === "GET" && file) {
      const data = await readFile(new URL(`../public/${file[0]}`, import.meta.url));
      return res.writeHead(200, { "content-type": file[1], "cache-control": "no-cache" }).end(data);
    }
    if (req.method === "GET" && path === "/healthz") return send(200, { ok: true });
    if (req.method !== "POST" || !path.startsWith("/api/")) return send(404, { error: "Not found" });

    const b = await readBody(req), name = path.slice(5), desk = deskFor(b.desk);
    if (name === "limits") return send(200, await compileScope(desk.model, String(b.reason ?? "").slice(0, 600), String(b.date ?? "")));
    if (name === "brief") {
      const vendor = vendors.find((v) => v.id === b.vendorId);
      if (!vendor) throw new BadRequest("No such vendor");
      return send(200, { text: await desk.memory.brief(vendor), calls: desk.memory.calls });
    }
    const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
    if (!route) return send(404, { error: "Not found" });
    await desk.run(() => route(desk, b));
    return send(200, view(desk));
  } catch (err) {
    if (err instanceof BadRequest) return send(400, { error: err.message });
    console.error(err);
    return send(502, { error: "Hindsight did not answer, so nothing was saved. Try again." });
  }
}

const port = Number(process.env.PORT ?? 3000);
createServer(handle).listen(port, () => console.log(`Precedent is on http://localhost:${port}`));
