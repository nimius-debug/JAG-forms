import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { computePaystub, MAX_EARNINGS, MAX_DEDUCTIONS } from "../public/js/calc.js";

const env = { ASSETS: { fetch: async () => new Response("asset") } };
const req = (body, { method = "POST", query = "", raw } = {}) =>
  worker.fetch(
    new Request("https://x.test/api/paystub" + query, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "POST" ? (raw ?? JSON.stringify(body)) : undefined,
    }),
    env,
  );
const base = {
  employer: { name: "Acme" },
  employee: { name: "Pat" },
  period: { start: "2026-11-21", end: "2026-12-04", payDate: "2026-12-04" },
  earnings: [{ description: "Regular", amount: 480, ytdPrior: 11520 }],
};
const isPdf = async (res) => new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(0, 5)) === "%PDF-";

test("rejects malformed and oversized requests", async () => {
  assert.equal((await req(null, { raw: "{not json" })).status, 400);
  assert.equal((await req(null, { raw: "x".repeat(2_600_000) })).status, 413);
  const tooMany = { ...base, earnings: Array(MAX_EARNINGS + 1).fill({ amount: 1 }) };
  assert.equal((await req({ data: tooMany })).status, 400);
  const tooManyD = { ...base, deductions: Array(MAX_DEDUCTIONS + 1).fill({ amount: 1 }) };
  assert.equal((await req({ data: tooManyD })).status, 400);
  assert.equal((await req({ data: { ...base, earnings: [{ amount: 0 }] } })).status, 400);
});

test("inline=1 sets inline disposition", async () => {
  const res = await req({ data: base }, { query: "?inline=1" });
  assert.match(res.headers.get("content-disposition"), /^inline;/);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("max lines, huge amounts and non-Latin text render in every template", async () => {
  const data = {
    ...base,
    employer: { name: "Café ☕ 李 LLC", address1: "x".repeat(200) },
    employee: { name: "Zoë 😀 García", ssn: "123-45-6789" },
    earnings: Array.from({ length: MAX_EARNINGS }, (_, i) => ({ description: "Line " + i, hours: 10, rate: 99999.9999, ytdPrior: 1e8 })),
    deductions: Array.from({ length: MAX_DEDUCTIONS }, (_, i) => ({ description: "D" + i, kind: ["tax", "pre-tax", "post-tax"][i % 3], amount: 1e6, ytdPrior: 1e8 })),
    memo: "m".repeat(500),
  };
  for (const template of ["simple", "pro", "modern"]) {
    const res = await req({ data: { ...data, template } });
    assert.equal(res.status, 200, template);
    assert.ok(await isPdf(res), template);
  }
  for (const contractor of [true]) {
    const res = await req({ data: { ...data, contractor, template: "pro" } });
    assert.equal(res.status, 200);
  }
});

test("hourly line ignores amount; flat amount used when hours or rate missing", () => {
  const s = computePaystub({
    ...base,
    earnings: [
      { description: "A", hours: 10, rate: 20, amount: 999 },
      { description: "B", hours: 10, amount: 50 },
      { description: "C", rate: 10, amount: 25 },
    ],
  });
  assert.deepEqual(s.earnings.map((e) => e.current), [200, 50, 25]);
  assert.equal(s.totals.hours, 10);
});

test("negative adjustments and empty deduction rows", () => {
  const s = computePaystub({
    ...base,
    deductions: [
      { description: "Refund", kind: "post-tax", amount: -10 },
      { description: "", kind: "tax", amount: "" },
      { description: "Bad kind", kind: "weird", amount: 5 },
    ],
  });
  assert.equal(s.deductions.length, 2);
  assert.equal(s.deductions[1].kind, "post-tax");
  assert.equal(s.totals.net.current, 485);
});

test("text fields are trimmed and control characters removed", () => {
  const s = computePaystub({ ...base, employee: { name: "  Pat\n\tLee  " } });
  assert.equal(s.employee.name, "Pat  Lee");
});

test("$480 biweekly schedule: last two 2026 stubs", () => {
  const a = computePaystub({ ...base, earnings: [{ description: "Regular", amount: 480, ytdPrior: 11040 }] });
  const b = computePaystub({ ...base, earnings: [{ description: "Regular", amount: 480, ytdPrior: 11520 }] });
  assert.equal(a.totals.gross.ytd, 11520);
  assert.equal(b.totals.gross.ytd, 12000);
});
