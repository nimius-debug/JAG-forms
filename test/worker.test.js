import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

const env = { ASSETS: { fetch: async () => new Response("asset") } };
const post = (body) =>
  worker.fetch(
    new Request("https://x.test/api/paystub", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    env,
  );

const data = {
  employer: { name: "Café Ñandú LLC", address1: "1 Main St", address2: "Austin, TX 78701", ein: "12-3456789" },
  employee: { name: "Zoë Example 李", id: "7", ssn: "1234" },
  period: { start: "2026-11-23", end: "2026-12-06", payDate: "2026-12-10", frequency: "Bi-weekly", checkNumber: "55" },
  earnings: [{ description: "Regular", hours: 80, rate: 25, ytdPrior: 40000 }],
  deductions: [
    { description: "Federal income tax", kind: "tax", amount: 200, ytdPrior: 4000 },
    { description: "Social Security", kind: "tax", amount: 124, ytdPrior: 2480 },
    { description: "401(k)", kind: "pre-tax", amount: 100, ytdPrior: 2000 },
  ],
  memo: "Thanks!",
};

test("POST /api/paystub returns a PDF", async () => {
  const res = await post({ data });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /attachment; filename="Zo_Example_2026-12-10_paystub.pdf"/);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
});

test("rejects missing names and bad logos", async () => {
  assert.equal((await post({ data: { ...data, employer: {} } })).status, 400);
  assert.equal((await post({ data, logo: "data:image/svg+xml;base64,AAAA" })).status, 400);
  assert.equal((await post({ data: { ...data, earnings: [] } })).status, 400);
});

test("accepts a PNG logo", async () => {
  const fs = await import("node:fs");
  const png = fs.readFileSync(new URL("../public/img/logo_main.png", import.meta.url)).toString("base64");
  const res = await post({ data, logo: "data:image/png;base64," + png });
  assert.equal(res.status, 200);
});

test("non-API paths go to static assets; GET on API is 405", async () => {
  const r = await worker.fetch(new Request("https://x.test/"), env);
  assert.equal(await r.text(), "asset");
  const g = await worker.fetch(new Request("https://x.test/api/paystub"), env);
  assert.equal(g.status, 405);
});

test("every template renders a PDF", async () => {
  for (const template of ["simple", "pro", "modern", "bogus"]) {
    const res = await post({ data: { ...data, template } });
    assert.equal(res.status, 200, template);
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
  }
});
