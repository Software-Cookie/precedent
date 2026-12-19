import { cleanScope, readScope, strictest } from "./scope.ts";
import type { Precedent, Scope } from "./types.ts";

/** Returns parsed JSON, or null after a retry. Callers treat null as "could not tell". */
export type AskJson = (system: string, user: string) => Promise<Record<string, unknown> | null>;

export function chatModel(env = process.env): AskJson {
  const base = env.LLM_BASE_URL, model = env.LLM_MODEL;
  if (!base || !model) return async () => null;
  const answered = new Map<string, Record<string, unknown>>(); // temperature is 0, so a repeated question has a known answer
  return async (system, user) => {
    const key = `${system}\n${user}`, known = answered.get(key);
    if (known) return known;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(env.LLM_API_KEY ? { authorization: `Bearer ${env.LLM_API_KEY}` } : {}) },
          body: JSON.stringify({
            model, temperature: 0, response_format: { type: "json_object" },
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
          }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!res.ok) throw new Error(`model returned ${res.status}`);
        const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const parsed: unknown = JSON.parse(body.choices?.[0]?.message?.content ?? "");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          if (answered.size > 500) answered.clear();
          answered.set(key, parsed as Record<string, unknown>);
          return parsed as Record<string, unknown>;
        }
      } catch (err) {
        console.warn(`llm attempt ${attempt + 1}: ${(err as Error).message}`);
      }
    }
    return null;
  };
}

/**
 * Turn a controller's sentence into limits, once, while they are there to correct it.
 * Every number the model returns must appear in the sentence, and the stricter reading wins.
 */
export async function compileScope(ask: AskJson, reason: string, date: string): Promise<Scope> {
  const plain = readScope(reason);
  const raw = await ask(
    `You read one accounts-payable ruling and list the limits it states. Reply with JSON:
{"maxPct": number|null, "maxAmount": number|null, "validUntil": "YYYY-MM-DD"|null, "oneOff": boolean}
Use null when the ruling does not state a limit. Never infer one. oneOff is true only if it says the decision must not be repeated.
The ruling was made on ${date}.`, reason);
  if (!raw) return plain;
  const model = cleanScope(raw);
  const numbers = (reason.replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (model.maxPct !== undefined && !numbers.includes(model.maxPct)) delete model.maxPct;
  if (model.maxAmount !== undefined && !numbers.includes(model.maxAmount)) delete model.maxAmount;
  if (model.validUntil && (model.validUntil <= date || !/\d|month|year|quarter|week/i.test(reason))) delete model.validUntil;
  // Small models call ordinary rulings one-off, and then nothing is ever learned from them.
  if (model.oneOff && !/\bonce\b|\bthis time\b|an exception|never again|not again|(?:do not|don't) repeat/i.test(reason)) delete model.oneOff;
  return strictest(plain, model);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Which precedents are about the same underlying cause? The model can only remove precedents here.
 * If it cannot answer, nothing but an exact match survives.
 */
export async function sameCause(ask: AskJson, cause: string, precedents: Precedent[]): Promise<Map<string, boolean>> {
  const out = new Map(precedents.map((p) => [p.id, norm(p.cause) === norm(cause)]));
  const open = [...new Set(precedents.filter((p) => !out.get(p.id)).map((p) => p.cause))];
  if (!open.length) return out;
  const raw = await ask(
    `You compare reasons for invoice charges in Indian accounts payable. For each numbered earlier charge, say whether it is the same kind of charge as the new one, under a different name.
Example: "Fuel levy" and "Diesel surcharge" are the same, both pass on fuel cost. HSD means high-speed diesel. "Waiting time" and "Diesel surcharge" are different.
Reply with JSON: {"same": [numbers of the earlier charges that are the same kind]}. Use an empty list if none are.`,
    `New charge: "${cause}"\nEarlier charges:\n${open.map((c, i) => `${i + 1}. "${c}"`).join("\n")}`);
  const same = new Set((Array.isArray(raw?.same) ? raw.same : []).map(Number).map((n) => open[n - 1]));
  for (const p of precedents) if (same.has(p.cause)) out.set(p.id, true);
  return out;
}
