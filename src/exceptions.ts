import type { Exception, Invoice, PurchaseOrder, Vendor } from "./types.ts";

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
export const round2 = (n: number) => Math.round(n * 100) / 100;
export const subtotal = (inv: Invoice) => round2(sum(inv.lines.map((l) => l.qty * l.rate)));
export const total = (inv: Invoice) => round2(subtotal(inv) + inv.tax);
export const inr = (n: number) =>
  "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

/** Three-way match: invoice against purchase order, goods receipt and vendor master. */
export function findExceptions(
  inv: Invoice, vendor: Vendor, po: PurchaseOrder | undefined, earlier: Invoice[],
): Exception[] {
  const found: Exception[] = [];
  const base = subtotal(inv);
  const add = (kind: Exception["kind"], cause: string, detail: string, impact: number, of: number) =>
    found.push({ kind, cause, detail, impact: round2(impact), pct: of ? round2((impact / of) * 100) : 100 });

  if (inv.bank !== vendor.bank)
    add("bank_change", "Bank account differs from vendor master",
      `Invoice asks for payment to ${inv.bank}; vendor master has ${vendor.bank}.`, total(inv), total(inv));

  const twin = earlier.find((e) => e.id !== inv.id && e.vendorId === inv.vendorId && e.po === inv.po
    && e.po !== null && subtotal(e) === base && e.lines.length === inv.lines.length);
  if (twin)
    add("duplicate", `Same PO and amount as ${twin.id}`,
      `${twin.id} dated ${twin.date} billed the same PO for the same amount.`, total(inv), total(inv));

  if (!inv.po || !po) {
    add("no_po", inv.note ?? inv.lines[0]?.desc ?? "No purchase order",
      "No purchase order is linked to this invoice.", base, base);
  } else {
    const ordered = new Map(po.lines.map((l) => [l.sku, l]));
    const extras = inv.lines.filter((l) => !ordered.has(l.sku));
    const listed = sum(inv.lines.filter((l) => ordered.has(l.sku)).map((l) => l.qty * l.rate));
    for (const l of extras)
      add("unlisted_charge", l.desc, `"${l.desc}" is not on ${po.id}.`, l.qty * l.rate, listed);

    for (const l of inv.lines) {
      const o = ordered.get(l.sku);
      if (!o) continue;
      if (l.rate > o.rate)
        add("price_variance", inv.note ?? `${l.desc} rate increase`,
          `${l.desc} billed at ${inr(l.rate)}, ordered at ${inr(o.rate)}.`, (l.rate - o.rate) * l.qty, o.rate * l.qty);
      const got = inv.received?.[l.sku] ?? l.qty;
      if (got < l.qty)
        add("short_delivery", `${l.desc} received short`,
          `${l.desc}: billed ${l.qty}, received ${got}.`, (l.qty - got) * l.rate, l.qty * l.rate);
    }
  }

  const tax = round2(base * vendor.gst);
  const diff = round2(Math.abs(inv.tax - tax));
  if (diff > 0.01)
    add("tax_difference", "GST differs from computed value",
      `GST billed ${inr(inv.tax)}, computed ${inr(tax)}.`, diff, tax);

  if (found.length > 1)
    return [{
      kind: "multiple", cause: found.map((f) => f.cause).join(" + "),
      detail: found.map((f) => f.detail).join(" "),
      impact: round2(sum(found.map((f) => f.impact))), pct: Math.max(...found.map((f) => f.pct)),
    }];
  return found;
}
