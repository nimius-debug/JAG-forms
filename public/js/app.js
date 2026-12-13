import { computePaystub, computeFica, MAX_EARNINGS, MAX_DEDUCTIONS, formatMoney, formatNumber, formatDate, round2, num } from "./calc.js";

const STORAGE_KEY = "jagforms.paystub.v1";
const form = document.getElementById("form");
const earningsBody = document.querySelector("#earnings tbody");
const deductionsBody = document.querySelector("#deductions tbody");
const preview = document.getElementById("preview");
const statusEl = document.getElementById("status");
let logoDataUrl = null;

const DEFAULT_DEDUCTIONS = [
  { description: "Federal income tax", kind: "tax" },
  { description: "State income tax", kind: "tax" },
  { description: "Social Security", kind: "tax" },
  { description: "Medicare", kind: "tax" },
];

// ---------- helpers -------------------------------------------------------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function isoToday(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function addMonths(iso, months) {
  const d = new Date(iso + "T00:00:00Z");
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Move a date forward one pay period. */
function advance(iso, frequency) {
  if (!iso) return iso;
  switch (frequency) {
    case "Weekly":
      return addDays(iso, 7);
    case "Bi-weekly":
      return addDays(iso, 14);
    case "Monthly":
      return addMonths(iso, 1);
    case "Semi-monthly": {
      // Periods are the 1st-15th and 16th-end of month.
      const d = new Date(iso + "T00:00:00Z");
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth();
      const day = d.getUTCDate();
      const lastDay = (yy, mm) => new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
      const out =
        day <= 15
          ? new Date(Date.UTC(y, m, day === 15 ? lastDay(y, m) : Math.min(day + 15, lastDay(y, m))))
          : new Date(Date.UTC(y, m + 1, day === lastDay(y, m) ? 15 : day - 15));
      return out.toISOString().slice(0, 10);
    }
    default:
      return iso;
  }
}

// ---------- line rows -----------------------------------------------------
function earningRow(e = {}) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input data-k="description" placeholder="Regular" value="${esc(e.description ?? "")}" /></td>
    <td><input data-k="hours" inputmode="decimal" placeholder="0" value="${esc(e.hours ?? "")}" /></td>
    <td><input data-k="rate" inputmode="decimal" placeholder="0.00" value="${esc(e.rate ?? "")}" /></td>
    <td><input data-k="amount" inputmode="decimal" placeholder="0.00" value="${esc(e.amount ?? "")}" /></td>
    <td><input data-k="ytdPrior" inputmode="decimal" placeholder="0.00" value="${esc(e.ytdPrior ?? "")}" /></td>
    <td><button type="button" class="remove" aria-label="Remove line">&times;</button></td>`;
  return tr;
}

function deductionRow(d = {}) {
  const tr = document.createElement("tr");
  const kind = d.kind || "post-tax";
  tr.innerHTML = `
    <td><input data-k="description" placeholder="Health insurance" value="${esc(d.description ?? "")}" /></td>
    <td><select data-k="kind">
      <option value="tax"${kind === "tax" ? " selected" : ""}>Tax</option>
      <option value="pre-tax"${kind === "pre-tax" ? " selected" : ""}>Pre-tax</option>
      <option value="post-tax"${kind === "post-tax" ? " selected" : ""}>After-tax</option>
    </select></td>
    <td><input data-k="amount" inputmode="decimal" placeholder="0.00" value="${esc(d.amount ?? "")}" /></td>
    <td><input data-k="ytdPrior" inputmode="decimal" placeholder="0.00" value="${esc(d.ytdPrior ?? "")}" /></td>
    <td><button type="button" class="remove" aria-label="Remove line">&times;</button></td>`;
  return tr;
}

function readRows(tbody) {
  return [...tbody.rows].map((tr) => {
    const o = {};
    tr.querySelectorAll("[data-k]").forEach((el) => (o[el.dataset.k] = el.value));
    return o;
  });
}

// ---------- form state ----------------------------------------------------
function readForm() {
  const data = { employer: {}, employee: {}, period: {} };
  for (const el of form.elements) {
    if (!el.name) continue;
    const val = el.type === "checkbox" ? el.checked : el.value;
    const [a, b] = el.name.split(".");
    if (b) data[a][b] = val;
    else data[a] = val;
  }
  data.earnings = readRows(earningsBody);
  data.deductions = readRows(deductionsBody);
  return data;
}

function writeForm(data) {
  for (const el of form.elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split(".");
    const val = b ? data[a]?.[b] : data[a];
    if (el.type === "checkbox") el.checked = val === true;
    else if (val !== undefined) el.value = val;
    else if (el.tagName === "SELECT") el.selectedIndex = 0;
    else if (el.type !== "color") el.value = "";
  }
  earningsBody.replaceChildren(...(data.earnings?.length ? data.earnings : [{ description: "Regular" }]).map(earningRow));
  deductionsBody.replaceChildren(...(data.deductions?.length ? data.deductions : DEFAULT_DEDUCTIONS).map(deductionRow));
}

function blankState() {
  return {
    employer: {},
    employee: {},
    period: { start: isoToday(-13), end: isoToday(), payDate: isoToday(), frequency: "Bi-weekly" },
    earnings: [{ description: "Regular" }],
    deductions: DEFAULT_DEDUCTIONS,
    themeColor: "#1f4e79",
    template: "simple",
  };
}

function sampleState() {
  return {
    employer: {
      name: "Sample Bakery LLC",
      address1: "100 Main Street",
      address2: "Springfield, IL 62701",
      phone: "(555) 010-0000",
      ein: "",
    },
    employee: { name: "Sam Example", id: "1001", address1: "200 Oak Avenue", address2: "Springfield, IL 62702", ssn: "0000" },
    period: { start: isoToday(-13), end: isoToday(), payDate: isoToday(), frequency: "Bi-weekly", checkNumber: "1042" },
    earnings: [
      { description: "Regular", hours: "80", rate: "22.50", ytdPrior: "41400" },
      { description: "Overtime", hours: "4", rate: "33.75", ytdPrior: "1215" },
    ],
    deductions: [
      { description: "Federal income tax", kind: "tax", amount: "168.40", ytdPrior: "3874.00" },
      { description: "State income tax", kind: "tax", amount: "92.62", ytdPrior: "2130.26" },
      { description: "Social Security", kind: "tax", amount: "", ytdPrior: "2642.13" },
      { description: "Medicare", kind: "tax", amount: "", ytdPrior: "617.92" },
      { description: "401(k)", kind: "pre-tax", amount: "90.00", ytdPrior: "2070.00" },
      { description: "Health insurance", kind: "post-tax", amount: "45.00", ytdPrior: "1035.00" },
    ],
    themeColor: "#1f4e79",
    template: "simple",
    memo: "",
  };
}

// ---------- preview -------------------------------------------------------
function renderPreview(stub) {
  const t = stub.totals;
  const earningRows = stub.earnings
    .map(
      (e) => `<tr><td>${esc(e.description)}</td><td class="n">${e.hours !== null ? formatNumber(e.hours) : ""}</td>
      <td class="n">${e.rate !== null ? formatNumber(e.rate) : ""}</td><td class="n">${formatMoney(e.current)}</td><td class="n">${formatMoney(e.ytd)}</td></tr>`,
    )
    .join("");
  const group = (label, kind) => {
    const rows = stub.deductions.filter((d) => d.kind === kind);
    if (!rows.length) return "";
    return (
      `<tr class="group"><td colspan="3">${label}</td></tr>` +
      rows
        .map((d) => `<tr><td class="indent">${esc(d.description)}</td><td class="n">${formatMoney(d.current)}</td><td class="n">${formatMoney(d.ytd)}</td></tr>`)
        .join("")
    );
  };
  const deductionRows = stub.contractor
    ? `<tr><td colspan="3" class="muted">No taxes withheld (contractor payment)</td></tr>`
    : group("Taxes", "tax") + group("Pre-tax deductions", "pre-tax") + group("Other deductions", "post-tax") ||
      `<tr><td colspan="3" class="muted">No deductions</td></tr>`;

  preview.style.setProperty("--accent", stub.themeColor);
  preview.dataset.template = stub.template;
  if (stub.template === "simple" || stub.template === "pro") {
    preview.innerHTML = stub.template === "simple" ? simpleHtml(stub) : proHtml(stub);
    if (t.net.current < 0) setStatus("Deductions are larger than gross pay, so net pay is negative.", "warn");
    else if (statusEl.dataset.kind === "warn" && !hasUnprintable(readForm())) setStatus("");
    return;
  }
  preview.innerHTML = `
    <div class="stub-head">
      <div class="stub-employer">
        ${logoDataUrl ? `<img src="${logoDataUrl}" alt="" class="stub-logo" />` : ""}
        <div>
          <strong>${esc(stub.employer.name) || "Employer name"}</strong>
          ${[stub.employer.address1, stub.employer.address2, stub.employer.phone, stub.employer.ein && "EIN: " + stub.employer.ein]
            .filter(Boolean)
            .map((l) => `<div class="muted">${esc(l)}</div>`)
            .join("")}
        </div>
      </div>
      <div class="stub-title">
        <div class="accent">EARNINGS STATEMENT</div>
        <div><span class="muted">Pay date</span> ${esc(formatDate(stub.period.payDate))}</div>
        ${stub.period.checkNumber ? `<div><span class="muted">Check no.</span> ${esc(stub.period.checkNumber)}</div>` : ""}
      </div>
    </div>
    <div class="stub-band">
      <div><label>Employee</label>${esc(stub.employee.name) || "-"}${[stub.employee.address1, stub.employee.address2]
        .filter(Boolean)
        .map((l) => `<div>${esc(l)}</div>`)
        .join("")}</div>
      <div><label>Employee ID</label>${esc(stub.employee.id) || "-"}</div>
      <div><label>SSN</label>${esc(stub.employee.ssn) || "-"}</div>
      <div><label>Pay period</label>${esc(formatDate(stub.period.start))} - ${esc(formatDate(stub.period.end))}</div>
      <div><label>Frequency</label>${esc(stub.period.frequency) || "-"}</div>
    </div>
    <div class="stub-tables">
      <table>
        <thead><tr><th>Earnings</th><th class="n">Hours</th><th class="n">Rate</th><th class="n">Current</th><th class="n">YTD</th></tr></thead>
        <tbody>${earningRows || `<tr><td colspan="5" class="muted">No earnings entered</td></tr>`}</tbody>
        <tfoot><tr><td>Gross pay</td><td class="n">${t.hours ? formatNumber(t.hours) : ""}</td><td></td><td class="n">${formatMoney(t.gross.current)}</td><td class="n">${formatMoney(t.gross.ytd)}</td></tr></tfoot>
      </table>
      <table>
        <thead><tr><th>Deductions</th><th class="n">Current</th><th class="n">YTD</th></tr></thead>
        <tbody>${deductionRows}</tbody>
        <tfoot><tr><td>Total deductions</td><td class="n">${formatMoney(t.deductions.current)}</td><td class="n">${formatMoney(t.deductions.ytd)}</td></tr></tfoot>
      </table>
    </div>
    <div class="stub-summary">
      ${[
        ["Gross pay", t.gross],
        ["Pre-tax", t.preTax],
        ["Taxes", t.taxes],
        ["Other deductions", t.postTax],
        ["Net pay", t.net],
      ]
        .map(
          ([label, v], i, arr) => `<div class="${i === arr.length - 1 ? "net" : ""}"><label>${label}</label>
            <strong>${formatMoney(v.current)}</strong><small>YTD ${formatMoney(v.ytd)}</small></div>`,
        )
        .join("")}
    </div>
    ${stub.memo ? `<p class="muted memo">Memo: ${esc(stub.memo)}</p>` : ""}`;

  if (t.net.current < 0) setStatus("Deductions are larger than gross pay, so net pay is negative.", "warn");
  else if (statusEl.dataset.kind === "warn" && !hasUnprintable(readForm())) setStatus("");
}

const fmtRate = (r) => Number(r).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Preview for the classic "Simple" template (mirrors the boxed PDF). */
function simpleHtml(stub) {
  const t = stub.totals;
  const kv = (k, v) => `<div><b>${k}</b><span>${esc(v) || "-"}</span></div>`;
  const earn = stub.earnings
    .map(
      (e) => `<tr><td>${esc(e.description)}</td><td>${e.rate !== null ? fmtRate(e.rate) : "-"}</td>
        <td>${e.hours !== null ? formatNumber(e.hours) : "-"}</td><td>${formatMoney(e.current)}</td></tr>`,
    )
    .join("");
  const ded = stub.contractor
    ? `<tr><td colspan="3">No taxes withheld (contractor)</td></tr>`
    : stub.deductions
        .map((d) => `<tr><td>${esc(d.description)}</td><td>${formatMoney(d.current)}</td><td>${formatMoney(d.ytd)}</td></tr>`)
        .join("") || `<tr><td colspan="3">No deductions withheld</td></tr>`;
  return `<div class="simple">
    <div class="s-head">
      <div class="s-employer">${logoDataUrl ? `<img src="${logoDataUrl}" alt="" class="stub-logo" />` : ""}
        <div><b>${esc(stub.employer.name) || "Employer name"}</b><div>${esc([stub.employer.address1, stub.employer.address2].filter(Boolean).join(", "))}</div></div></div>
      <b>EARNING STATEMENT</b>
    </div>
    <div class="s-row s-info">
      ${kv("EMPLOYEE NAME", stub.employee.name)}${kv("SSN", stub.employee.ssn)}${kv("EMPL ID", stub.employee.id)}
      ${kv("CHECK NO", stub.period.checkNumber)}${kv("REPORTING PERIOD", `${formatDate(stub.period.start)} - ${formatDate(stub.period.end)}`)}
      ${kv("PAY DATE", formatDate(stub.period.payDate))}
    </div>
    <div class="s-split">
      <table><thead><tr><th>EARNINGS</th><th>RATE</th><th>HOURS</th><th>GROSS</th></tr></thead><tbody>${earn}</tbody></table>
      <table><thead><tr><th>DEDUCTIONS</th><th>CURR TOTAL</th><th>YTD TOTAL</th></tr></thead><tbody>${ded}</tbody></table>
    </div>
    <div class="s-split s-totals">
      <div class="s-row">${kv("YTD GROSS", formatMoney(t.gross.ytd))}${kv("YTD DEDUCTIONS", formatMoney(t.deductions.ytd))}${kv("YTD NET", formatMoney(t.net.ytd))}</div>
      <div class="s-row">${kv("GROSS PAY", formatMoney(t.gross.current))}${kv("DEDUCTIONS", formatMoney(t.deductions.current))}${kv("NET PAY", formatMoney(t.net.current))}</div>
    </div>
  </div>${stub.memo ? `<p class="memo">Memo: ${esc(stub.memo)}</p>` : ""}`;
}

/** Preview for the "Pro" template (the original HTML template). */
function proHtml(stub) {
  const t = stub.totals;
  const earn = stub.earnings
    .map(
      (e) => `<tr><td>${esc(e.description)}</td><td>${e.hours !== null ? formatNumber(e.hours) : "-"}</td>
        <td>${e.rate !== null ? fmtRate(e.rate) : "-"}</td><td>${formatMoney(e.current)}</td></tr>`,
    )
    .join("");
  const ded = stub.contractor
    ? `<tr><td colspan="3">No taxes withheld (contractor)</td></tr>`
    : stub.deductions
        .map((d) => `<tr><td>${esc(d.description)}</td><td>${formatMoney(d.current)}</td><td>${formatMoney(d.ytd)}</td></tr>`)
        .join("") || `<tr><td colspan="3">No deductions withheld</td></tr>`;
  return `<div class="pro">
    <table class="p-top"><tr>
      <td>${logoDataUrl ? `<img src="${logoDataUrl}" alt="" class="stub-logo" />` : ""}${esc(stub.employer.name) || "Employer name"}<br>${esc(
        [stub.employer.address1, stub.employer.address2].filter(Boolean).join(", "),
      )}</td>
      <td><h3>EARNING STATEMENT</h3></td></tr></table>
    <table class="p-info">
      <tr><th>Employee Info</th><th>SSN</th><th>Pay Period</th><th>Pay Date</th><th>Empl ID</th><th>Check No</th></tr>
      <tr><td>${[stub.employee.name, stub.employee.address1, stub.employee.address2].filter(Boolean).map(esc).join("<br>")}</td>
        <td>${esc(stub.employee.ssn) || "-"}</td><td>${esc(formatDate(stub.period.start))} -<br>${esc(formatDate(stub.period.end))}</td>
        <td>${esc(formatDate(stub.period.payDate))}</td><td>${esc(stub.employee.id) || "-"}</td><td>${esc(stub.period.checkNumber) || "-"}</td></tr>
    </table>
    <div class="p-split">
      <table><tr><th>Earnings</th><th>Hours</th><th>Rate</th><th>Total</th></tr>${earn}</table>
      <table class="p-zebra"><tr><th>Statutory Deductions</th><th>Total</th><th>YTD</th></tr>${ded}</table>
    </div>
    <table class="p-sum">
      <tr><th>YTD Gross</th><th>YTD Deductions</th><th>YTD Net Pay</th><th>Gross Pay</th><th>Deductions</th><th>Net Pay</th></tr>
      <tr><td>${formatMoney(t.gross.ytd)}</td><td>${formatMoney(t.deductions.ytd)}</td><td>${formatMoney(t.net.ytd)}</td>
        <td>${formatMoney(t.gross.current)}</td><td>${formatMoney(t.deductions.current)}</td><td>${formatMoney(t.net.current)}</td></tr>
    </table>
    ${stub.memo ? `<p class="memo">Memo: ${esc(stub.memo)}</p>` : ""}
  </div>`;
}

function setStatus(msg, kind = "") {
  statusEl.textContent = msg;
  statusEl.dataset.kind = kind;
}

/** Characters the PDF's standard fonts can't print (they show as "?"). */
function hasUnprintable(data) {
  const all = JSON.stringify([data.employer, data.employee, data.earnings, data.deductions, data.memo]);
  return /[^\u0000-\u00ff\u2010-\u2026]/.test(all);
}

function refresh() {
  const data = readForm();
  document.getElementById("add-earning").disabled = earningsBody.rows.length >= MAX_EARNINGS;
  document.getElementById("add-deduction").disabled = deductionsBody.rows.length >= MAX_DEDUCTIONS;
  if (hasUnprintable(data)) setStatus("Some characters (e.g. emoji or non-Latin letters) can't be printed in the PDF and will show as \"?\".", "warn");
  document.getElementById("deductions-fieldset").disabled = data.contractor === true;
  renderPreview(computePaystub(data));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...data, logo: logoDataUrl }));
  } catch {
    // Storage full or blocked (private mode); the app still works.
  }
}

// ---------- actions -------------------------------------------------------
function fillFica() {
  const data = readForm();
  const stub = computePaystub({ ...data, deductions: [] });
  const priorWages = data.earnings.reduce((a, e) => a + num(e.ytdPrior), 0);
  const year = Number((data.period.payDate || isoToday()).slice(0, 4));
  const { socialSecurity, medicare } = computeFica(stub.totals.gross.current, priorWages, year);

  const setLine = (match, description, amount) => {
    let tr = [...deductionsBody.rows].find((r) => match.test(r.querySelector('[data-k="description"]').value));
    if (!tr) {
      tr = deductionRow({ description, kind: "tax" });
      deductionsBody.append(tr);
    }
    tr.querySelector('[data-k="amount"]').value = amount.toFixed(2);
    tr.querySelector('[data-k="kind"]').value = "tax";
  };
  setLine(/social\s*security|oasdi|fica.?ss/i, "Social Security", socialSecurity);
  setLine(/medicare/i, "Medicare", medicare);
  setStatus("Social Security and Medicare filled from gross pay. Adjust if some earnings are exempt (e.g. Section 125 plans).");
  refresh();
}

function nextPeriod() {
  const data = readForm();
  const roll = (rows, amountOf) =>
    rows.map((r) => ({ ...r, ytdPrior: round2(num(r.ytdPrior) + amountOf(r)).toFixed(2) }));
  const stub = computePaystub(data);
  data.earnings = roll(data.earnings, (r) => {
    const h = num(r.hours);
    const rate = num(r.rate);
    return h && rate ? h * rate : num(r.amount);
  });
  data.deductions = roll(data.deductions, (r) => (stub.contractor ? 0 : num(r.amount)));

  const f = data.period.frequency;
  const newYear =
    data.period.payDate && advance(data.period.payDate, f).slice(0, 4) !== data.period.payDate.slice(0, 4);
  if (newYear) {
    data.earnings.forEach((r) => (r.ytdPrior = ""));
    data.deductions.forEach((r) => (r.ytdPrior = ""));
  }
  data.period = {
    ...data.period,
    start: data.period.end ? addDays(data.period.end, 1) : data.period.start,
    end: advance(data.period.end, f),
    payDate: advance(data.period.payDate, f),
    checkNumber: /^\d+$/.test(data.period.checkNumber || "") ? String(Number(data.period.checkNumber) + 1) : data.period.checkNumber,
  };
  // Hours and taxes usually change each period; keep salary amounts and recurring deductions.
  data.deductions.forEach((r) => {
    if (r.kind === "tax") r.amount = "";
  });
  writeForm(data);
  setStatus(
    newYear
      ? "New calendar year: YTD reset to zero and dates moved forward. Enter this period's hours and taxes."
      : "This check was added to YTD and the dates moved forward. Enter this period's hours and taxes.",
  );
  refresh();
}

async function downloadPdf() {
  const data = readForm();
  const stub = computePaystub(data);
  if (!stub.employer.name || !stub.employee.name) return setStatus("Add the business name and the employee's name first.", "error");
  if (!stub.earnings.length || stub.totals.gross.current === 0) return setStatus("Add at least one earnings line with an amount.", "error");

  const btn = document.getElementById("btn-pdf");
  btn.disabled = true;
  setStatus("Building PDF…");
  try {
    const res = await fetch("/api/paystub", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data, logo: logoDataUrl }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Server returned ${res.status}`);
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const name = /filename="([^"]+)"/.exec(cd)?.[1] || "paystub.pdf";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    setStatus("PDF downloaded.", "ok");
  } catch (err) {
    setStatus("Could not build the PDF: " + err.message, "error");
  } finally {
    btn.disabled = false;
  }
}

// ---------- wiring --------------------------------------------------------
form.addEventListener("input", refresh);
form.addEventListener("change", refresh);
form.addEventListener("submit", (e) => e.preventDefault());
form.addEventListener("click", (e) => {
  if (e.target.matches("button.remove")) {
    e.target.closest("tr").remove();
    refresh();
  }
});
document.getElementById("add-earning").onclick = () => {
  earningsBody.append(earningRow());
  refresh();
};
document.getElementById("add-deduction").onclick = () => {
  deductionsBody.append(deductionRow());
  refresh();
};
document.getElementById("calc-fica").onclick = fillFica;
document.getElementById("btn-next").onclick = nextPeriod;
document.getElementById("btn-pdf").onclick = downloadPdf;
document.getElementById("btn-sample").onclick = () => {
  writeForm(sampleState());
  fillFica();
  setStatus("Sample data loaded. Replace it with your own.");
};
document.getElementById("btn-reset").onclick = () => {
  logoDataUrl = null;
  document.getElementById("logo").value = "";
  writeForm(blankState());
  setStatus("");
  refresh();
};
document.getElementById("logo").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (!/^image\/(png|jpeg)$/.test(file.type)) return setStatus("Logo must be PNG or JPEG.", "error");
  if (file.size > 1_000_000) return setStatus("Logo must be under 1 MB.", "error");
  const reader = new FileReader();
  reader.onload = () => {
    logoDataUrl = reader.result;
    refresh();
  };
  reader.readAsDataURL(file);
});

// ---------- boot ----------------------------------------------------------
let saved = null;
try {
  saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
} catch {
  saved = null;
}
if (saved) {
  logoDataUrl = typeof saved.logo === "string" && saved.logo.startsWith("data:image/") ? saved.logo : null;
  writeForm(saved);
} else {
  writeForm(blankState());
}
refresh();
