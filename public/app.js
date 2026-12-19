const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const inr = (n) => "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const day = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

const DONE = { approve: "Approved", short_pay: "Short-paid", hold: "Held" };
const VERB = { approve: "Approve", short_pay: "Short-pay", hold: "Hold" };
const KIND = {
  unlisted_charge: "Charge not on the order", price_variance: "Price above the order", short_delivery: "Received short", no_po: "No purchase order",
  tax_difference: "GST difference", bank_change: "Bank account changed", duplicate: "Possible duplicate", multiple: "Several exceptions",
};

let desk;
try { desk = localStorage.getItem("desk"); } catch { /* storage blocked: the desk lasts for this page */ }
if (!desk) {
  desk = crypto.randomUUID();
  try { localStorage.setItem("desk", desk); } catch { /* as above */ }
}

let state = null, week = 1, open = null, busy = false, seen = new Set();

async function call(name, data = {}) {
  const res = await fetch(`/api/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ desk, ...data }) });
  const out = await res.json().catch(() => ({ error: "The server did not answer." }));
  if (!res.ok) throw new Error(out.error);
  return out;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("on"), 4500);
}

/** Run a server action, then redraw. Buttons stay disabled until it lands. */
async function act(name, data, label) {
  if (busy) return false;
  busy = true;
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  if (label) toast(label);
  try {
    state = await call(name, data);
    if (label) $("toast").classList.remove("on");
    return true;
  } catch (err) {
    toast(err.message);
    return false;
  } finally {
    busy = false;
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    draw();
  }
}

const inWeek = (w) => state.cases.filter((c) => c.invoice.week === w);
const waiting = (c) => c.exception && !c.ruling && c.decision.level !== "auto";
const mark = (c) => (c.overturned ? "wrong" : c.decision.level);

function tag(c) {
  if (c.overturned) return ["wrong", "Overturned"];
  if (c.ruling) return ["done", `${DONE[c.ruling.action]} by you`];
  return { clean: ["clean", "Matched"], ask: ["ask", "Asks you"], draft: ["draft", "Drafted"], auto: ["auto", `${DONE[c.decision.action]} alone`] }[c.decision.level];
}

function headline() {
  const done = state.stats.filter((s) => s.exceptions);
  if (!done.length) return state.useMemory ? "The agent starts knowing nothing. It can only learn from how you rule." : "Memory is off. The agent will ask about every exception, every week.";
  const last = done.at(-1);
  if (!state.useMemory) return `Memory off: week ${last.week} still needed a person for ${last.asked} of ${last.exceptions} exceptions.`;
  if (done.length === 1) return `Week ${last.week}: a person was needed for ${last.exceptions - last.alone} of ${last.exceptions} exceptions.`;
  return `Week ${done[0].week}: ${done[0].alone} of ${done[0].exceptions} exceptions settled alone. Week ${last.week}: ${last.alone} of ${last.exceptions}${last.overturned ? `, ${last.overturned} overturned` : ""}.`;
}

function drawWeeks() {
  $("headline").textContent = headline();
  $("weeks").innerHTML = state.stats.map((s) => {
    const cs = inWeek(s.week).filter((c) => c.exception);
    const order = { ask: 0, draft: 1, wrong: 2, auto: 3 };
    const bar = cs.map(mark).sort((a, b) => order[a] - order[b]).map((m) => `<i class="${m}"></i>`).join("") || "<i></i>".repeat(7);
    const text = cs.length ? `${s.asked} asked, ${s.drafted} drafted, ${s.alone} alone` : "Not opened";
    return `<button class="week" data-week="${s.week}" aria-current="${s.week === week}"><strong>Week ${s.week}<span>${["2 Nov", "9 Nov", "16 Nov", "23 Nov"][s.week - 1]}</span></strong><span class="bar">${bar}</span><small>${text}</small></button>`;
  }).join("");
}

function drawQueue() {
  const cs = inWeek(week), left = cs.filter(waiting).length;
  const top = !cs.length
    ? `<button class="main go" data-do="open">Open week ${week}</button>`
    : left ? `<button class="go" data-do="answer">Let scripted controller answer ${left}</button>`
    : week < state.weeks.length ? `<button class="main go" data-do="next">Open week ${week + 1}</button>` : "";
  $("queue").innerHTML = top + cs.map((c) => {
    const [t, label] = tag(c);
    return `<button class="item" data-open="${esc(c.invoice.id)}" aria-current="${c.invoice.id === open}"><b>${esc(c.vendor.name)}</b><span class="tag t-${t}">${label}</span><span>${c.exception ? KIND[c.exception.kind] : "No exception"}</span><span class="num">${inr(c.total)}</span></button>`;
  }).join("");
}

const limitText = (s, action) => [s.maxPct && `up to ${s.maxPct}%`, s.maxAmount && `up to ${inr(s.maxAmount)}`, s.validUntil && `until ${day(s.validUntil)}`, s.oneOff && "one time only"].filter(Boolean).join(", ") || (action === "hold" ? "this size or larger" : "none stated, so only amounts close to this one");

const ruleRow = (p, why, ok) => `<div class="rule ${ok ? "" : "no"} ${p.overruledBy ? "dead" : ""}"><span><b>${esc(p.invoiceId)}</b> ${DONE[p.action].toLowerCase()} ${day(p.ruledOn)}</span><span class="why">${esc(why)}</span><q>${esc(p.reason)}</q><small>${esc(p.vendorName)}, ${esc(p.cause)}, ${inr(p.impact)} (${p.pct}%). Reach: ${limitText(p.scope, p.action)}.</small></div>`;

function lines(c) {
  const ordered = new Map((c.po?.lines ?? []).map((l) => [l.sku, l]));
  const rows = c.invoice.lines.map((l) => {
    const o = ordered.get(l.sku), got = c.invoice.received?.[l.sku];
    const off = c.exception && (!o || l.rate > o.rate || (got !== undefined && got < l.qty));
    return `<tr class="${off ? "off" : ""}"><td>${esc(l.desc)}</td><td class="r num">${l.qty.toLocaleString("en-IN")}</td><td class="r num">${got ?? (c.po ? (o ? l.qty.toLocaleString("en-IN") : "–") : "–")}</td><td class="r num">${o ? inr(o.rate) : "–"}</td><td class="r num">${inr(l.rate)}</td><td class="r num">${inr(l.qty * l.rate)}</td></tr>`;
  }).join("");
  const taxOff = c.exception?.kind === "tax_difference";
  return `<table><thead><tr><th>Line</th><th class="r">Billed</th><th class="r">Received</th><th class="r">Order rate</th><th class="r">Billed rate</th><th class="r">Amount</th></tr></thead><tbody>${rows}<tr class="${taxOff ? "off" : ""}"><td colspan="5">GST</td><td class="r num">${inr(c.invoice.tax)}</td></tr></tbody><tfoot><tr><td colspan="5">Total</td><td class="r num">${inr(c.total)}</td></tr></tfoot></table>`;
}

function rulingForm(c) {
  const d = c.decision, auto = d.level === "auto", suggested = d.action;
  const actions = ["approve", ...(c.exception.kind === "short_delivery" ? ["short_pay"] : []), "hold"].filter((a) => !(auto && a === suggested));
  const prior = d.cited.find((x) => x.applies)?.precedent;
  const s = suggested && !auto && prior ? prior.scope : {};
  const value = suggested && !auto && prior ? prior.reason : "";
  return `<form id="ruling" data-touched="">
    <label class="f">${auto ? "Wrong call? Say why" : "Your reason"}<textarea name="reason" required maxlength="600" placeholder="Say it the way you would to a new colleague. Limits and dates count.">${esc(value)}</textarea></label>
    <div class="limits">
      <label>Up to %<input type="text" inputmode="decimal" name="maxPct" value="${s.maxPct ?? ""}"></label>
      <label>Up to ₹<input type="text" inputmode="decimal" name="maxAmount" value="${s.maxAmount ?? ""}"></label>
      <label>Valid until<input type="date" name="validUntil" value="${s.validUntil ?? ""}"></label>
      <label class="once"><input type="checkbox" name="oneOff" ${s.oneOff ? "checked" : ""}>One time only</label>
      ${c.example ? `<button type="button" class="quiet" data-do="example">Use example reason</button>` : ""}
    </div>
    <div class="acts">${actions.map((a) => `<button type="submit" value="${a}" class="${a === (suggested ?? "") && !auto ? "main" : ""}">${a === suggested && !auto ? "Confirm: " : ""}${VERB[a]}${a === "hold" ? "" : ` and pay <span class="num">${inr(c.payable[a])}</span>`}</button>`).join("")}</div>
  </form>`;
}

function drawCase() {
  const c = state.cases.find((x) => x.invoice.id === open);
  if (!c) {
    $("case").innerHTML = `<div class="empty"><h1>${inWeek(week).length ? "Pick an invoice" : `Week ${week} is waiting`}</h1><p>${inWeek(week).length ? "Start with one that asks you." : "Open the week. The agent checks each invoice against its order, goods receipt and bank details, then looks for past rulings in Hindsight."}</p></div>`;
    return;
  }
  const d = c.decision, level = mark(c);
  const stamp = { clean: "Matched", ask: "Needs you", draft: "Drafted", auto: "Settled alone", wrong: "Overturned" }[level];
  const said = {
    clean: "Approved, nothing to question", ask: "I need your ruling", draft: `I would ${VERB[d.action ?? "hold"].toLowerCase()} this. Confirm?`,
    auto: `${DONE[d.action ?? "hold"]} without asking`, wrong: "You overturned me. I have retired the rulings I relied on.",
  }[level];
  const ruled = c.ruling ? `<h2>Your ruling, now in memory</h2><div class="rule"><span><b>${DONE[c.ruling.action]}</b></span><span></span><q>${esc(c.ruling.reason)}</q><small>Reach: ${limitText(c.ruling.scope, c.ruling.action)}.</small></div>` : "";
  const cited = d.cited.length ? `<h2>Precedents recalled</h2>${d.cited.map((x) => (c.overturned && x.applies ? ruleRow({ ...x.precedent, overruledBy: c.invoice.id }, "Retired by this ruling", false) : ruleRow(x.precedent, x.why, x.applies))).join("")}` : "";
  const pers = d.persuasive.length ? `<h2>From other vendors, for your information</h2>${d.persuasive.map((p) => ruleRow(p, "Different vendor", false)).join("")}` : "";
  $("case").innerHTML = `
    <header><div><h1>${esc(c.vendor.name)}</h1><p class="sub"><span class="num">${esc(c.invoice.id)}</span>, ${day(c.invoice.date)}. ${esc(c.vendor.supplies)}. ${c.invoice.po ? `Order <span class="num">${esc(c.invoice.po)}</span>` : "No order"}. Pay to ${esc(c.invoice.bank)}</p></div><span class="stamp s-${level === "clean" ? "auto" : level}">${stamp}</span></header>
    ${lines(c)}
    ${c.exception ? `<p class="issue"><b>${KIND[c.exception.kind]}.</b> ${esc(c.exception.detail)} <span class="num">${inr(c.exception.impact)}, ${c.exception.pct}%.</span>${c.invoice.note ? ` Vendor's note: ${esc(c.invoice.note)}.` : ""}</p>` : ""}
    <div class="verdict ${level}"><b>${said}</b>${level === "wrong" ? "" : esc(d.why)}</div>
    ${ruled}${cited}${pers}${c.exception && !c.ruling ? rulingForm(c) : ""}
    <h2>Vendor brief</h2><p class="brief" id="brief"><button data-do="brief">Ask Hindsight to reflect on ${esc(c.vendor.name)}</button></p>`;
}

function drawCalls() {
  $("bank").textContent = state.useMemory ? state.bank : "Switched off";
  $("calls").innerHTML = state.calls.map((m) => {
    const fresh = seen.size && !seen.has(m.at + m.summary);
    return `<li class="${fresh ? "new" : ""}"><div><span class="${m.op}">${m.op}</span><span>${m.ms} ms</span></div><p title="${esc(m.summary)}">${esc(m.summary)}</p><p>${esc(m.result)}</p></li>`;
  }).join("") || "<li>No calls yet. They appear here as they happen.</li>";
  seen = new Set(["", ...state.calls.map((m) => m.at + m.summary)]);
}

function draw() {
  if (!state) return;
  $("memory").checked = state.useMemory;
  drawWeeks(); drawQueue(); drawCase(); drawCalls();
}

function pickFirst() {
  const cs = inWeek(week);
  open = (cs.find(waiting) ?? cs.find((c) => c.exception) ?? cs[0])?.invoice.id ?? null;
  draw();
}

async function openWeek(w) {
  week = w;
  if (await act("open", { week: w }, `Checking week ${w} against the orders and past rulings…`)) pickFirst();
}

function readLimits(form) {
  const num = (v) => { const n = Number(String(v).replace(/[₹,%\s]/g, "")); return n > 0 ? n : undefined; };
  return { maxPct: num(form.maxPct.value), maxAmount: num(form.maxAmount.value), validUntil: form.validUntil.value || undefined, oneOff: form.oneOff.checked || undefined };
}

/** Turn the typed reason into limits while the person can still correct them. */
async function fillLimits(form) {
  const reason = form.reason.value.trim();
  if (!reason || form.dataset.read === reason) return;
  const c = state.cases.find((x) => x.invoice.id === open);
  const s = await call("limits", { reason, date: c.invoice.date });
  form.dataset.read = reason;
  if (form.dataset.touched) return;
  form.maxPct.value = s.maxPct ?? ""; form.maxAmount.value = s.maxAmount ?? "";
  form.validUntil.value = s.validUntil ?? ""; form.oneOff.checked = !!s.oneOff;
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b || b.disabled) return;
  if (b.dataset.week) { week = Number(b.dataset.week); pickFirst(); }
  else if (b.dataset.open) { open = b.dataset.open; draw(); $("case").scrollTop = 0; $("case").focus({ preventScroll: true }); }
  else if (b.dataset.do === "open") openWeek(week);
  else if (b.dataset.do === "next") openWeek(week + 1);
  else if (b.dataset.do === "answer") { if (await act("answer", { week }, "Ruling on each one and saving it to Hindsight…")) draw(); }
  else if (b.dataset.do === "example") {
    const form = $("ruling");
    form.reason.value = state.cases.find((c) => c.invoice.id === open).example.reason;
    form.dataset.touched = "";
    fillLimits(form).catch((err) => toast(err.message));
  } else if (b.dataset.do === "brief") {
    const c = state.cases.find((x) => x.invoice.id === open), box = $("brief");
    box.textContent = "Reflecting on every ruling for this vendor…";
    try {
      const out = await call("brief", { vendorId: c.vendor.id });
      state.calls = out.calls; drawCalls();
      if (box.isConnected) box.textContent = out.text;
    } catch { if (box.isConnected) box.textContent = "No brief this time. Hindsight could not reflect on this vendor."; }
  }
});

document.addEventListener("input", (e) => { if (e.target.closest(".limits")) $("ruling").dataset.touched = "yes"; });
document.addEventListener("focusout", (e) => { if (e.target.name === "reason" && !e.relatedTarget?.matches("[type=submit]")) fillLimits(e.target.form).catch(() => {}); });

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target, id = open, action = e.submitter?.value, reason = form.reason.value;
  // Limits the person has seen are sent as they stand. Unseen ones are read on the server.
  const scope = form.dataset.read === reason.trim() || form.dataset.touched || reason === form.reason.defaultValue ? readLimits(form) : undefined;
  if (await act("rule", { invoiceId: id, action, reason, scope }, "Saving your ruling to Hindsight…")) { $("case").scrollTop = 0; toast("Ruling saved. Open cases were checked again."); }
});

$("memory").addEventListener("change", async (e) => { if (await act("memory", { on: e.target.checked })) { week = 1; pickFirst(); } });
$("restart").addEventListener("click", async () => { if (await act("restart")) { week = 1; pickFirst(); toast("Desk cleared. Everything it learned is still in Hindsight."); } });
$("forget").addEventListener("click", async () => {
  if (!confirm("Erase every ruling this agent has learned? This cannot be undone.")) return;
  if (await act("forget")) { week = 1; pickFirst(); }
});

act("state").then((ok) => { if (ok) { week = state.cases.at(-1)?.invoice.week ?? 1; pickFirst(); } });
