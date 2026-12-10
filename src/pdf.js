import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { formatMoney, formatNumber, formatDate } from "../public/js/calc.js";

const PAGE_W = 612; // US Letter, points
const PAGE_H = 792;
const M = 36; // margin

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function tint(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => (c + (255 - c) * amount) / 255;
  return rgb(mix((n >> 16) & 255), mix((n >> 8) & 255), mix(n & 255));
}

/** Standard PDF fonts only cover WinAnsi; fold accents and replace the rest. */
function safe(text) {
  return String(text ?? "")
    .split("")
    .map((ch) => {
      const c = ch.charCodeAt(0);
      if (c >= 32 && c < 127) return ch;
      if (c >= 160 && c <= 255) return ch;
      const folded = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
      return /^[\x20-\x7e]$/.test(folded) ? folded : "?";
    })
    .join("");
}

function formatRate(r) {
  return Number(r).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function fit(text, font, size, maxWidth) {
  let t = safe(text);
  if (font.widthOfTextAtSize(t, size) <= maxWidth) return t;
  while (t.length > 1 && font.widthOfTextAtSize(t + "...", size) > maxWidth) t = t.slice(0, -1);
  return t + "...";
}

/**
 * Render a computed paystub (output of computePaystub) to PDF bytes.
 * @param {ReturnType<import('../public/js/calc.js').computePaystub>} stub
 * @param {{ logo?: { bytes: Uint8Array, type: 'png'|'jpg' } }} [opts]
 */
export async function renderPaystubPdf(stub, opts = {}) {
  const doc = await PDFDocument.create();
  const title = `Earnings statement - ${stub.employee.name || "Employee"} - ${formatDate(stub.period.payDate)}`;
  doc.setTitle(safe(title));
  doc.setCreator("JAG Forms Paystub Generator");
  doc.setProducer("JAG Forms");

  const page = doc.addPage([PAGE_W, PAGE_H]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const accent = hexToRgb(stub.themeColor);
  const light = tint(stub.themeColor, 0.88);
  const black = rgb(0.1, 0.1, 0.12);
  const grey = rgb(0.4, 0.4, 0.45);

  const text = (s, x, y, { size = 9, f = font, color = black, maxWidth, align = "left" } = {}) => {
    const t = maxWidth ? fit(s, f, size, maxWidth) : safe(s);
    const w = f.widthOfTextAtSize(t, size);
    const dx = align === "right" ? -w : align === "center" ? -w / 2 : 0;
    page.drawText(t, { x: x + dx, y, size, font: f, color });
  };

  let y = PAGE_H - M;

  // ---- Header ----------------------------------------------------------
  let textX = M;
  if (opts.logo) {
    try {
      const img =
        opts.logo.type === "png" ? await doc.embedPng(opts.logo.bytes) : await doc.embedJpg(opts.logo.bytes);
      const scale = Math.min(110 / img.width, 48 / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      page.drawImage(img, { x: M, y: y - h, width: w, height: h });
      textX = M + w + 12;
    } catch {
      // Unreadable logo: skip it rather than fail the whole stub.
    }
  }
  text(stub.employer.name || "Employer", textX, y - 12, { size: 14, f: bold, maxWidth: 300 });
  let hy = y - 26;
  for (const line of [
    stub.employer.address1,
    stub.employer.address2,
    stub.employer.phone,
    stub.employer.ein ? `EIN: ${stub.employer.ein}` : "",
  ]) {
    if (!line) continue;
    text(line, textX, hy, { size: 9, color: grey, maxWidth: 300 });
    hy -= 11;
  }

  text("EARNINGS STATEMENT", PAGE_W - M, y - 12, { size: 13, f: bold, color: accent, align: "right" });
  const metaRows = [
    ["Pay date", formatDate(stub.period.payDate)],
    stub.period.checkNumber ? ["Check / advice no.", stub.period.checkNumber] : null,
  ].filter(Boolean);
  let my = y - 28;
  for (const [k, v] of metaRows) {
    text(k, PAGE_W - M - 90, my, { size: 8, color: grey, align: "right" });
    text(v, PAGE_W - M, my, { size: 9, f: bold, align: "right" });
    my -= 12;
  }
  y = Math.min(hy, my, y - 56) - 6;

  page.drawLine({ start: { x: M, y }, end: { x: PAGE_W - M, y }, thickness: 1.5, color: accent });
  y -= 8;

  // ---- Employee / period band -----------------------------------------
  const band = [
    ["EMPLOYEE", [stub.employee.name, stub.employee.address1, stub.employee.address2].filter(Boolean), 170],
    ["EMPLOYEE ID", [stub.employee.id || "-"], 70],
    ["SSN", [stub.employee.ssn || "-"], 75],
    [
      "PAY PERIOD",
      [`${formatDate(stub.period.start)} - ${formatDate(stub.period.end)}`],
      115,
    ],
    ["FREQUENCY", [stub.period.frequency || "-"], 0],
  ];
  const bandH = 16 + 11 * Math.max(...band.map((b) => b[1].length));
  page.drawRectangle({ x: M, y: y - bandH, width: PAGE_W - 2 * M, height: bandH, color: light });
  let bx = M + 8;
  for (const [label, lines, w] of band) {
    const colW = w || PAGE_W - M - bx - 8;
    text(label, bx, y - 11, { size: 7, f: bold, color: accent });
    lines.forEach((l, i) => text(l, bx, y - 22 - i * 11, { size: 9, maxWidth: colW - 6 }));
    bx += colW;
  }
  y -= bandH + 14;

  // ---- Tables ----------------------------------------------------------
  const gap = 14;
  const leftW = (PAGE_W - 2 * M - gap) * 0.58;
  const rightW = PAGE_W - 2 * M - gap - leftW;
  const leftX = M;
  const rightX = M + leftW + gap;
  const rowH = 13;

  const header = (x, w, cols) => {
    page.drawRectangle({ x, y: y - 15, width: w, height: 15, color: accent });
    for (const c of cols) {
      text(c.label, x + c.x, y - 11, { size: 7.5, f: bold, color: rgb(1, 1, 1), align: c.align });
    }
  };

  // Earnings
  const eCols = [
    { label: "EARNINGS", x: 6, align: "left" },
    { label: "HOURS", x: leftW * 0.42, align: "right" },
    { label: "RATE", x: leftW * 0.555, align: "right" },
    { label: "CURRENT", x: leftW * 0.77, align: "right" },
    { label: "YTD", x: leftW - 6, align: "right" },
  ];
  const dCols = [
    { label: "DEDUCTIONS", x: 6, align: "left" },
    { label: "CURRENT", x: rightW * 0.68, align: "right" },
    { label: "YTD", x: rightW - 6, align: "right" },
  ];
  const tableTop = y;
  header(leftX, leftW, eCols);
  header(rightX, rightW, dCols);

  let ey = y - 15 - 11;
  stub.earnings.forEach((e, i) => {
    if (i % 2 === 1) page.drawRectangle({ x: leftX, y: ey - 3.5, width: leftW, height: rowH, color: light });
    text(e.description, leftX + 6, ey, { maxWidth: leftW * 0.3 });
    text(e.hours !== null ? formatNumber(e.hours) : "", leftX + leftW * 0.42, ey, { align: "right" });
    text(e.rate !== null ? formatRate(e.rate) : "", leftX + leftW * 0.555, ey, { align: "right" });
    text(formatMoney(e.current), leftX + leftW * 0.77, ey, { align: "right" });
    text(formatMoney(e.ytd), leftX + leftW - 6, ey, { align: "right" });
    ey -= rowH;
  });
  if (!stub.earnings.length) {
    text("No earnings entered", leftX + 6, ey, { color: grey });
    ey -= rowH;
  }

  let dy = y - 15 - 11;
  const groups = [
    ["Taxes", stub.deductions.filter((d) => d.kind === "tax")],
    ["Pre-tax deductions", stub.deductions.filter((d) => d.kind === "pre-tax")],
    ["Other deductions", stub.deductions.filter((d) => d.kind === "post-tax")],
  ].filter(([, rows]) => rows.length);
  if (stub.contractor) {
    text("No taxes withheld (contractor payment)", rightX + 6, dy, { color: grey, size: 8.5, maxWidth: rightW - 12 });
    dy -= rowH;
  } else if (!groups.length) {
    text("No deductions", rightX + 6, dy, { color: grey });
    dy -= rowH;
  }
  for (const [label, rows] of groups) {
    text(label.toUpperCase(), rightX + 6, dy, { size: 7, f: bold, color: accent });
    dy -= rowH - 2;
    for (const d of rows) {
      text(d.description, rightX + 12, dy, { maxWidth: rightW * 0.45 });
      text(formatMoney(d.current), rightX + rightW * 0.68, dy, { align: "right" });
      text(formatMoney(d.ytd), rightX + rightW - 6, dy, { align: "right" });
      dy -= rowH;
    }
  }

  // Totals lines under each table, aligned to the lower of the two.
  let ty = Math.min(ey, dy) - 2;
  page.drawLine({ start: { x: leftX, y: ty + 9 }, end: { x: leftX + leftW, y: ty + 9 }, thickness: 0.6, color: grey });
  page.drawLine({ start: { x: rightX, y: ty + 9 }, end: { x: rightX + rightW, y: ty + 9 }, thickness: 0.6, color: grey });
  ty -= 3;
  text("Gross pay", leftX + 6, ty, { f: bold });
  if (stub.totals.hours) text(formatNumber(stub.totals.hours), leftX + leftW * 0.42, ty, { f: bold, align: "right" });
  text(formatMoney(stub.totals.gross.current), leftX + leftW * 0.77, ty, { f: bold, align: "right" });
  text(formatMoney(stub.totals.gross.ytd), leftX + leftW - 6, ty, { f: bold, align: "right" });
  text("Total deductions", rightX + 6, ty, { f: bold });
  text(formatMoney(stub.totals.deductions.current), rightX + rightW * 0.68, ty, { f: bold, align: "right" });
  text(formatMoney(stub.totals.deductions.ytd), rightX + rightW - 6, ty, { f: bold, align: "right" });

  page.drawRectangle({
    x: M,
    y: ty - 6,
    width: PAGE_W - 2 * M,
    height: tableTop - ty + 6,
    borderColor: rgb(0.8, 0.8, 0.82),
    borderWidth: 0.6,
  });
  y = ty - 22;

  // ---- Summary ---------------------------------------------------------
  const summary = [
    ["GROSS PAY", stub.totals.gross],
    ["PRE-TAX", stub.totals.preTax],
    ["TAXES", stub.totals.taxes],
    ["OTHER DEDUCTIONS", stub.totals.postTax],
    ["NET PAY", stub.totals.net],
  ];
  const sumH = 44;
  const cellW = (PAGE_W - 2 * M) / summary.length;
  summary.forEach(([label, v], i) => {
    const x = M + i * cellW;
    const isNet = i === summary.length - 1;
    page.drawRectangle({ x, y: y - sumH, width: cellW, height: sumH, color: isNet ? accent : light });
    const c = isNet ? rgb(1, 1, 1) : black;
    text(label, x + 8, y - 12, { size: 7, f: bold, color: isNet ? c : accent });
    text(formatMoney(v.current), x + 8, y - 27, { size: isNet ? 12 : 10.5, f: bold, color: c });
    text(`YTD ${formatMoney(v.ytd)}`, x + 8, y - 39, { size: 7.5, color: isNet ? c : grey });
  });
  y -= sumH + 14;

  if (stub.memo) {
    text("Memo: " + stub.memo, M, y, { size: 8.5, color: grey, maxWidth: PAGE_W - 2 * M });
    y -= 12;
  }
  text("Keep this statement for your records.", M, y, { size: 7.5, color: grey });

  return doc.save();
}
