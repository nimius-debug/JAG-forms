import { computePaystub, MAX_EARNINGS, MAX_DEDUCTIONS } from "../public/js/calc.js";
import { renderPaystubPdf } from "./pdf.js";

const MAX_BODY_BYTES = 2_500_000; // JSON + an optional logo of up to ~1.5 MB
const MAX_LOGO_BYTES = 1_500_000;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS },
  });
}

/** Accepts "data:image/png;base64,..." or "data:image/jpeg;base64,..." */
export function decodeLogo(dataUrl) {
  if (!dataUrl) return undefined;
  const m = /^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl));
  if (!m) throw new Error("Logo must be a PNG or JPEG image.");
  const bin = atob(m[2].replace(/\s/g, ""));
  if (bin.length > MAX_LOGO_BYTES) throw new Error("Logo is too large (max 1.5 MB).");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, type: m[1] === "png" ? "png" : "jpg" };
}

function fileName(stub) {
  const who = (stub.employee.name || "employee").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const when = stub.period.payDate || "paystub";
  return `${who || "employee"}_${when}_paystub.pdf`;
}

export async function handlePaystub(request) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) return json(413, { error: "Request is too large." });

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "Request is too large." });
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "Body must be JSON." });
  }

  let logo;
  try {
    logo = decodeLogo(body.logo);
  } catch (err) {
    return json(400, { error: err.message });
  }

  const raw = body.data || {};
  if ((raw.earnings?.length || 0) > MAX_EARNINGS || (raw.deductions?.length || 0) > MAX_DEDUCTIONS) {
    return json(400, { error: `Use at most ${MAX_EARNINGS} earnings lines and ${MAX_DEDUCTIONS} deduction lines.` });
  }
  const stub = computePaystub(raw);
  if (!stub.employer.name || !stub.employee.name) {
    return json(400, { error: "Employer name and employee name are required." });
  }
  if (!stub.earnings.length) {
    return json(400, { error: "Add at least one earnings line." });
  }

  const pdf = await renderPaystubPdf(stub, { logo });
  const disposition = new URL(request.url).searchParams.get("inline") === "1" ? "inline" : "attachment";
  return new Response(pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="${fileName(stub)}"`,
      ...SECURITY_HEADERS,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/paystub") {
      if (request.method !== "POST") return json(405, { error: "Use POST." });
      return handlePaystub(request);
    }
    if (url.pathname === "/api/health") {
      return json(200, { ok: true });
    }
    // Everything else is the static front end in /public.
    return env.ASSETS.fetch(request);
  },
};
