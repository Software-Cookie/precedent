export type ExceptionKind =
  | "unlisted_charge"
  | "price_variance"
  | "short_delivery"
  | "no_po"
  | "tax_difference"
  | "bank_change"
  | "duplicate"
  | "multiple";

export type Action = "approve" | "short_pay" | "hold";

export interface Line { sku: string; desc: string; qty: number; rate: number }

export interface Vendor { id: string; name: string; supplies: string; bank: string; gst: number }

export interface PurchaseOrder { id: string; vendorId: string; lines: Line[] }

export interface Invoice {
  id: string;
  vendorId: string;
  date: string; // YYYY-MM-DD
  week: number;
  po: string | null;
  lines: Line[];
  tax: number;
  bank: string;
  /** Goods-receipt quantities by sku. A missing sku means received in full. */
  received?: Record<string, number>;
  /** Vendor's explanation printed on the invoice, when there is one. */
  note?: string;
}

/** What is wrong with an invoice, measured in rupees so that limits can be enforced. */
export interface Exception {
  kind: ExceptionKind;
  /** The specific cause in the vendor's words, e.g. "Diesel surcharge". */
  cause: string;
  detail: string;
  impact: number;
  pct: number;
}

/** Limits a controller put on a ruling. Enforced in code, never by a model. */
export interface Scope {
  maxPct?: number;
  maxAmount?: number;
  validUntil?: string; // YYYY-MM-DD
  oneOff?: boolean;
}

/** One human ruling, as stored in and recalled from Hindsight. */
export interface Precedent {
  id: string; // Hindsight document id
  invoiceId: string;
  vendorId: string;
  vendorName: string;
  kind: ExceptionKind;
  action: Action;
  cause: string;
  reason: string;
  impact: number;
  pct: number;
  scope: Scope;
  ruledOn: string;
  overruledBy: string | null;
}

export type Level = "clean" | "ask" | "draft" | "auto";

export interface Cited { precedent: Precedent; applies: boolean; why: string }

export interface Decision {
  level: Level;
  action: Action | null;
  why: string;
  cited: Cited[];
  /** Rulings on other vendors. Shown to the person, never enough to act on. */
  persuasive: Precedent[];
}
