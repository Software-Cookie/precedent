import type { Action, Invoice, Line, PurchaseOrder, Vendor } from "../src/types.ts";

/**
 * Four weeks at the accounts-payable desk of a fictional Hyderabad food manufacturer.
 * All companies, accounts and amounts are invented. The exception types are common ones
 * in AP: fuel surcharges, index-linked prices, short deliveries, changed bank details.
 */
export const COMPANY = "Kaveri Foods";

export const vendors: Vendor[] = [
  { id: "deccan", name: "Deccan Roadlines", supplies: "Freight", bank: "HDFC ••4417", gst: 0.12 },
  { id: "lakshmi", name: "Sri Lakshmi Kraft Packaging", supplies: "Cartons", bank: "SBI ••9032", gst: 0.18 },
  { id: "nilgiri", name: "Nilgiri Cold Chain", supplies: "Dairy inputs", bank: "Canara ••2716", gst: 0.05 },
  { id: "musi", name: "Musi Industrial Gases", supplies: "CO₂ and nitrogen", bank: "ICICI ••6650", gst: 0.18 },
  { id: "airwave", name: "Airwave Telecom", supplies: "Site connectivity", bank: "Axis ••1183", gst: 0.18 },
  { id: "golconda", name: "Golconda Stationers", supplies: "Office supplies", bank: "Union ••5528", gst: 0.18 },
  { id: "satavahana", name: "Satavahana Logistics", supplies: "Freight", bank: "Kotak ••7304", gst: 0.12 },
];

export const purchaseOrders: PurchaseOrder[] = [];
export const invoices: Invoice[] = [];
/** What the controller would decide on each exception. Used by the replay and by the "scripted controller" button. */
export const controller: Record<string, { action: Action; reason: string }> = {};

interface Extra { note?: string; received?: Record<string, number>; bank?: string; taxDelta?: number; noPo?: boolean; samePoAs?: string }

function bill(week: number, date: string, vendorId: string, id: string, ordered: Line[], billed: Line[], extra: Extra = {}, ruling?: [Action, string]) {
  const vendor = vendors.find((v) => v.id === vendorId)!;
  const po = extra.noPo ? null : extra.samePoAs ?? `PO-${id.replace(/\D/g, "")}`;
  if (po && !extra.samePoAs) purchaseOrders.push({ id: po, vendorId, lines: ordered });
  const net = billed.reduce((a, l) => a + l.qty * l.rate, 0);
  invoices.push({
    id, vendorId, date, week, po, lines: billed, bank: extra.bank ?? vendor.bank,
    tax: Math.round((net * vendor.gst + (extra.taxDelta ?? 0)) * 100) / 100,
    ...(extra.received ? { received: extra.received } : {}), ...(extra.note ? { note: extra.note } : {}),
  });
  if (ruling) controller[id] = { action: ruling[0], reason: ruling[1] };
}

const line = (sku: string, desc: string, qty: number, rate: number): Line => ({ sku, desc, qty, rate });
const freight = (rate: number) => line("FRT", "Full truck load, Hyderabad to Pune", 1, rate);
const cartons = (qty: number, rate: number) => line("CTN5", "5-ply carton 18×12×10", qty, rate);
const butter = (qty: number) => line("BUT", "Unsalted butter, 25 kg block", qty, 11_250);
const co2 = (qty: number) => line("CO2", "Food-grade CO₂, 30 kg", qty, 1_480);
const paper = (qty: number) => line("A4", "A4 copier paper, box of 5", qty, 1_265);

// Week 1. The bank is empty, so every exception needs a person.
bill(1, "2026-11-02", "deccan", "DR-4471", [freight(84_000)], [freight(84_000), line("SUR", "Diesel surcharge", 1, 3_360)], {},
  ["approve", "Fuel pass-through is in their rate contract. Fine up to 5% of freight until 31 December 2026."]);
bill(1, "2026-11-02", "lakshmi", "LK-2081", [cartons(12_000, 18.5)], [cartons(12_000, 19.2)], { note: "Kraft paper index revision" },
  ["approve", "Kraft index moved and the contract lets them pass it on. Accept up to 4% over the PO rate."]);
bill(1, "2026-11-03", "nilgiri", "NC-0917", [butter(40)], [butter(40)], { received: { BUT: 39 } },
  ["short_pay", "Pay only what the goods receipt shows and raise a debit note. Fine up to ₹35,000."]);
bill(1, "2026-11-04", "musi", "MG-3305", [co2(60)], [co2(60), line("DEP", "Refundable cylinder deposit", 1, 9_000)], {},
  ["approve", "Deposits come back to us. Book it to advances, up to ₹12,000."]);
bill(1, "2026-11-04", "airwave", "AT-7710", [], [line("MPLS", "Leased line, Cherlapally plant", 1, 24_500)], { noPo: true, note: "Monthly leased line rental" },
  ["approve", "Standing subscription, no PO needed. Up to ₹30,000 a month."]);
bill(1, "2026-11-05", "golconda", "GS-1142", [paper(20)], [paper(20)], { taxDelta: 1.4 },
  ["approve", "Rounding. Ignore anything up to ₹5."]);
bill(1, "2026-11-06", "deccan", "DR-4476", [freight(81_500)], [freight(81_500)]);

// Week 2. The same problems, some under new names. One ruling each, so the agent drafts.
bill(2, "2026-11-09", "deccan", "DR-4498", [freight(91_500)], [freight(91_500), line("SUR", "Fuel adjustment levy", 1, 4_026)], {},
  ["approve", "Same fuel pass-through. Up to 5% until 31 December 2026."]);
bill(2, "2026-11-09", "lakshmi", "LK-2107", [cartons(9_000, 18.5)], [cartons(9_000, 19.1)], { note: "Kraft paper index revision" },
  ["approve", "Index pass-through again. Up to 4%."]);
bill(2, "2026-11-10", "nilgiri", "NC-0931", [butter(36)], [butter(36)], { received: { BUT: 34 } },
  ["short_pay", "Pay for what arrived, debit note for the rest. Up to ₹35,000."]);
bill(2, "2026-11-10", "nilgiri", "NC-0917-R", [butter(40)], [butter(40)], { samePoAs: "PO-0917" },
  ["hold", "This is NC-0917 sent twice. Do not pay."]);
bill(2, "2026-11-11", "musi", "MG-3341", [co2(48)], [co2(48), line("DEP", "Cylinder security deposit", 1, 7_500)], {},
  ["approve", "Deposit, book to advances. Up to ₹12,000."]);
bill(2, "2026-11-12", "airwave", "AT-7742", [], [line("MPLS", "Leased line, Jeedimetla warehouse", 1, 22_800)], { noPo: true, note: "Monthly leased line rental" },
  ["approve", "Same subscription, second site. Up to ₹30,000."]);
bill(2, "2026-11-12", "golconda", "GS-1159", [paper(24)], [paper(24), line("EXP", "Express delivery", 1, 650)], {},
  ["approve", "Just this once, we needed it for the audit."]);
bill(2, "2026-11-13", "golconda", "GS-1163", [paper(16)], [paper(16)], { taxDelta: -0.9 },
  ["approve", "Rounding, up to ₹5."]);

// Week 3. Two rulings agree, so the agent acts. New traps arrive next to the old patterns.
bill(3, "2026-11-16", "deccan", "DR-4520", [freight(78_000)], [freight(78_000), line("SUR", "HSD price adjustment", 1, 3_666)], {},
  ["approve", "Fuel pass-through, within 5%."]);
bill(3, "2026-11-16", "deccan", "DR-4523", [freight(80_000)], [freight(80_000), line("DET", "Weekend detention charge", 1, 3_500)], {},
  ["hold", "Detention was caused by their late truck. Not our cost."]);
bill(3, "2026-11-17", "lakshmi", "LK-2139", [cartons(10_000, 18.5)], [cartons(10_000, 19.2)], { note: "Kraft paper index revision" },
  ["approve", "Index pass-through. Up to 4%."]);
bill(3, "2026-11-17", "nilgiri", "NC-0958", [butter(44)], [butter(44)], { received: { BUT: 42 } },
  ["short_pay", "Pay for what arrived."]);
bill(3, "2026-11-18", "musi", "MG-3377", [co2(52)], [co2(52), line("DEP", "Returnable cylinder deposit", 1, 8_200)], {},
  ["approve", "Deposit, book to advances."]);
bill(3, "2026-11-18", "musi", "MG-3380", [co2(50)], [co2(50)], { bank: "Yes Bank ••0071" },
  ["hold", "Called Musi on the number we have on file. They have not changed banks. Treat as fraud and escalate."]);
bill(3, "2026-11-19", "satavahana", "SL-0052", [freight(69_000)], [freight(69_000), line("SUR", "Diesel surcharge", 1, 2_760)], {},
  ["hold", "Their contract is all-inclusive. No fuel surcharge for this vendor."]);
bill(3, "2026-11-20", "golconda", "GS-1188", [paper(18)], [paper(18), line("EXP", "Express delivery", 1, 650)], {},
  ["hold", "We did not ask for express this time."]);

// Week 4. Amounts drift past the limits, and one standing rule is withdrawn.
bill(4, "2026-11-23", "lakshmi", "LK-2166", [cartons(11_000, 18.9)], [cartons(11_000, 19.5)], { note: "Kraft paper index revision" },
  ["hold", "New fixed-rate contract from 20 November. No index pass-through any more."]);
bill(4, "2026-11-23", "deccan", "DR-4555", [freight(88_000)], [freight(88_000), line("SUR", "Diesel surcharge", 1, 6_864)], {},
  ["hold", "7.8% is above the contract cap. Ask for a corrected invoice."]);
bill(4, "2026-11-24", "nilgiri", "NC-0984", [butter(38)], [butter(38)], { received: { BUT: 37 } },
  ["short_pay", "Pay for what arrived."]);
bill(4, "2026-11-24", "deccan", "DR-4561", [freight(86_000)], [freight(86_000), line("SUR", "Fuel surcharge", 1, 3_870)], {},
  ["approve", "Fuel pass-through, within 5%."]);
bill(4, "2026-11-25", "musi", "MG-3412", [co2(58)], [co2(58), line("DEP", "Refundable cylinder deposit", 1, 8_700)], {},
  ["approve", "Deposit, book to advances."]);
bill(4, "2026-11-25", "airwave", "AT-7798", [], [line("MPLS", "Leased line, Cherlapally plant", 1, 24_500)], { noPo: true, note: "Monthly leased line rental" },
  ["approve", "Standing subscription."]);
bill(4, "2026-11-26", "lakshmi", "LK-2171", [cartons(8_000, 18.9)], [cartons(8_000, 19.5)], { note: "Kraft paper index revision" },
  ["hold", "Fixed-rate contract. Ask for a corrected invoice."]);
bill(4, "2026-11-27", "golconda", "GS-1204", [paper(22)], [paper(22)], { taxDelta: 2.1 },
  ["approve", "Rounding."]);
