// Shared paystub math. Used by the browser (live preview) and the Worker (PDF).
// No dependencies, so it runs unchanged in both places.

// Social Security taxable wage base by calendar year (SSA announcements).
export const SS_WAGE_BASE = {
  2024: 168600,
  2025: 176100,
  2026: 184500,
  2027: 192300,
};
export const SS_RATE = 0.062;
export const MEDICARE_RATE = 0.0145;
export const ADDITIONAL_MEDICARE_RATE = 0.009;
export const ADDITIONAL_MEDICARE_THRESHOLD = 200000;

export const DEDUCTION_KINDS = ["tax", "pre-tax", "post-tax"];
export const TEMPLATES = ["simple", "pro", "modern"];
// Most lines that still fit on one US Letter page in every template.
export const MAX_EARNINGS = 12;
export const MAX_DEDUCTIONS = 15;

/** Round to cents, avoiding float drift like 0.1 + 0.2. */
export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/** Parse a user-entered number ("1,234.50", "", null) into a finite number. */
export function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v === null || v === undefined) return 0;
  const n = parseFloat(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function formatMoney(n) {
  const v = round2(n);
  const sign = v < 0 ? "-" : "";
  return (
    sign +
    "$" +
    Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

export function formatNumber(n, digits = 2) {
  return round2(n).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Keep only the last four digits of an SSN or tax id. Never print a full SSN. */
export function maskSsn(v) {
  const digits = String(v || "").replace(/\D/g, "");
  if (!digits) return "";
  return "XXX-XX-" + digits.slice(-4).padStart(4, "X");
}

export function wageBaseFor(year) {
  if (SS_WAGE_BASE[year]) return SS_WAGE_BASE[year];
  const years = Object.keys(SS_WAGE_BASE).map(Number).sort((a, b) => a - b);
  return year < years[0] ? SS_WAGE_BASE[years[0]] : SS_WAGE_BASE[years[years.length - 1]];
}

/**
 * Employee-side FICA for this check, respecting the Social Security wage base and
 * the 0.9% Additional Medicare Tax above $200k YTD wages.
 * @param {number} taxableWages wages subject to FICA this period
 * @param {number} priorYtdWages FICA wages already paid this year before this check
 * @param {number} year calendar year of the pay date
 */
export function computeFica(taxableWages, priorYtdWages, year) {
  const wages = Math.max(0, num(taxableWages));
  const prior = Math.max(0, num(priorYtdWages));
  const base = wageBaseFor(year);
  const ssWages = Math.max(0, Math.min(wages, base - prior));
  const socialSecurity = round2(ssWages * SS_RATE);

  let medicare = wages * MEDICARE_RATE;
  const overThreshold =
    Math.max(0, prior + wages - ADDITIONAL_MEDICARE_THRESHOLD) -
    Math.max(0, prior - ADDITIONAL_MEDICARE_THRESHOLD);
  medicare += overThreshold * ADDITIONAL_MEDICARE_RATE;
  return { socialSecurity, medicare: round2(medicare) };
}

function cleanText(v, max = 120) {
  return String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

/**
 * Normalize raw form input and compute every total on the stub.
 * Line YTD = prior YTD (before this check) + this period.
 */
export function computePaystub(input = {}) {
  const contractor = input.contractor === true || input.contractor === "true";
  const showZero = input.showZeroDeductions === true || input.showZeroDeductions === "true";
  const employer = input.employer || {};
  const employee = input.employee || {};
  const period = input.period || {};

  const earnings = (Array.isArray(input.earnings) ? input.earnings : [])
    .slice(0, MAX_EARNINGS)
    .map((e) => {
      const hours = num(e.hours);
      const rate = num(e.rate);
      const hasHourly = hours !== 0 && rate !== 0;
      const current = round2(hasHourly ? hours * rate : num(e.amount));
      const ytdPrior = round2(num(e.ytdPrior));
      return {
        description: cleanText(e.description, 40) || "Earnings",
        hours: hasHourly ? hours : null,
        rate: hasHourly ? rate : null,
        current,
        ytd: round2(ytdPrior + current),
      };
    })
    .filter((e) => e.current !== 0 || e.ytd !== 0 || e.description !== "Earnings");

  const deductions = contractor
    ? []
    : (Array.isArray(input.deductions) ? input.deductions : [])
        .slice(0, MAX_DEDUCTIONS)
        .map((d) => {
          const current = round2(num(d.amount));
          const ytdPrior = round2(num(d.ytdPrior));
          const kind = DEDUCTION_KINDS.includes(d.kind) ? d.kind : "post-tax";
          return {
            description: cleanText(d.description, 40) || "Deduction",
            kind,
            current,
            ytd: round2(ytdPrior + current),
          };
        })
        .filter((d) => d.current !== 0 || d.ytd !== 0 || (showZero && d.description !== "Deduction"));

  const sum = (arr, key) => round2(arr.reduce((acc, x) => acc + x[key], 0));
  const byKind = (k) => deductions.filter((d) => d.kind === k);

  const grossCurrent = sum(earnings, "current");
  const grossYtd = sum(earnings, "ytd");
  const taxes = byKind("tax");
  const preTax = byKind("pre-tax");
  const postTax = byKind("post-tax");
  const totals = {
    gross: { current: grossCurrent, ytd: grossYtd },
    taxes: { current: sum(taxes, "current"), ytd: sum(taxes, "ytd") },
    preTax: { current: sum(preTax, "current"), ytd: sum(preTax, "ytd") },
    postTax: { current: sum(postTax, "current"), ytd: sum(postTax, "ytd") },
    deductions: { current: sum(deductions, "current"), ytd: sum(deductions, "ytd") },
  };
  totals.net = {
    current: round2(grossCurrent - totals.deductions.current),
    ytd: round2(grossYtd - totals.deductions.ytd),
  };
  totals.hours = round2(earnings.reduce((a, e) => a + (e.hours || 0), 0));

  return {
    contractor,
    template: TEMPLATES.includes(input.template) ? input.template : "simple",
    themeColor: /^#[0-9a-fA-F]{6}$/.test(input.themeColor || "") ? input.themeColor : "#1f4e79",
    employer: {
      name: cleanText(employer.name, 80),
      address1: cleanText(employer.address1, 80),
      address2: cleanText(employer.address2, 80),
      phone: cleanText(employer.phone, 30),
      ein: cleanText(employer.ein, 20),
    },
    employee: {
      name: cleanText(employee.name, 80),
      address1: cleanText(employee.address1, 80),
      address2: cleanText(employee.address2, 80),
      id: cleanText(employee.id, 30),
      ssn: maskSsn(employee.ssn),
    },
    period: {
      start: cleanText(period.start, 10),
      end: cleanText(period.end, 10),
      payDate: cleanText(period.payDate, 10),
      frequency: cleanText(period.frequency, 20),
      checkNumber: cleanText(period.checkNumber, 20),
    },
    memo: cleanText(input.memo, 200),
    earnings,
    deductions,
    totals,
  };
}

/** "2026-12-04" -> "12/04/2026"; anything else is passed through. */
export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso || "";
}
