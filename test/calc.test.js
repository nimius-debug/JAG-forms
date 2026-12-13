import { test } from "node:test";
import assert from "node:assert/strict";
import { computePaystub, computeFica, maskSsn, round2, num } from "../public/js/calc.js";

const base = {
  employer: { name: "Acme" },
  employee: { name: "Pat", ssn: "123-45-6789" },
  period: { start: "2026-11-23", end: "2026-12-06", payDate: "2026-12-10" },
};

test("hourly earnings, deductions, YTD and net", () => {
  const s = computePaystub({
    ...base,
    earnings: [
      { description: "Regular", hours: "80", rate: "22.50", ytdPrior: "41400" },
      { description: "Bonus", amount: "100", ytdPrior: "" },
    ],
    deductions: [
      { description: "Federal", kind: "tax", amount: "150", ytdPrior: "3000" },
      { description: "401k", kind: "pre-tax", amount: "90", ytdPrior: "2000" },
      { description: "Health", kind: "post-tax", amount: "45.10", ytdPrior: "900" },
    ],
  });
  assert.equal(s.totals.gross.current, 1900);
  assert.equal(s.totals.gross.ytd, 43300);
  assert.equal(s.totals.taxes.current, 150);
  assert.equal(s.totals.deductions.current, 285.1);
  assert.equal(s.totals.deductions.ytd, 6185.1);
  assert.equal(s.totals.net.current, 1614.9);
  assert.equal(s.totals.net.ytd, 37114.9);
  assert.equal(s.totals.hours, 80);
  assert.equal(s.employee.ssn, "XXX-XX-6789");
});

test("contractor drops all deductions", () => {
  const s = computePaystub({
    ...base,
    contractor: true,
    earnings: [{ description: "Services", amount: "2000" }],
    deductions: [{ description: "Federal", kind: "tax", amount: "300" }],
  });
  assert.equal(s.deductions.length, 0);
  assert.equal(s.totals.net.current, 2000);
});

test("FICA respects the Social Security wage base and additional Medicare", () => {
  const plain = computeFica(2000, 10000, 2026);
  assert.equal(plain.socialSecurity, 124);
  assert.equal(plain.medicare, 29);

  // 2026 wage base is 184,500: only 500 of this 2,000 is SS-taxable.
  const capped = computeFica(2000, 184000, 2026);
  assert.equal(capped.socialSecurity, 31);

  // Crossing $200k: 2,000 of 3,000 is over the threshold.
  const addl = computeFica(3000, 199000, 2026);
  assert.equal(addl.socialSecurity, 0);
  assert.equal(addl.medicare, round2(3000 * 0.0145 + 2000 * 0.009));
});

test("helpers", () => {
  assert.equal(num("$1,234.50"), 1234.5);
  assert.equal(num("abc"), 0);
  assert.equal(maskSsn("12"), "XXX-XX-XX12");
  assert.equal(maskSsn(""), "");
  assert.equal(round2(0.1 + 0.2), 0.3);
});

test("bad theme color falls back to default", () => {
  const s = computePaystub({ ...base, themeColor: "red;}", earnings: [{ amount: 1 }] });
  assert.equal(s.themeColor, "#1f4e79");
});

test("template defaults to simple", () => {
  assert.equal(computePaystub({ ...base, earnings: [{ amount: 1 }] }).template, "simple");
  assert.equal(computePaystub({ ...base, template: "pro", earnings: [{ amount: 1 }] }).template, "pro");
});

test("showZeroDeductions keeps named $0 lines", () => {
  const d = [{ description: "Federal Tax", kind: "tax", amount: "" }, { description: "", kind: "tax", amount: "" }];
  const off = computePaystub({ ...base, earnings: [{ amount: 300 }], deductions: d });
  const on = computePaystub({ ...base, earnings: [{ amount: 300 }], deductions: d, showZeroDeductions: true });
  assert.equal(off.deductions.length, 0);
  assert.deepEqual(on.deductions.map((x) => [x.description, x.current, x.ytd]), [["Federal Tax", 0, 0]]);
});
