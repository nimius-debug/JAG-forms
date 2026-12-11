// Browser end-to-end check. Start `npm run dev` first, then: node test/e2e.browser.cjs (needs Playwright + Chromium).
const { chromium } = require('playwright');
const fs = require('fs');
const results = [];
const check = (name, cond, extra = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type()==='error' && errs.push(m.text()));
  let dialogs = 0; p.on('dialog', d => { dialogs++; d.dismiss(); });
  await p.goto(process.env.BASE_URL || 'http://127.0.0.1:8787/');
  const val = s => p.inputValue(s);
  const prev = () => p.textContent('#preview');
  const set = async (sel, v) => { await p.fill(sel, v); };

  // 1. empty form -> validation message, no download
  await p.click('#btn-reset');
  await p.click('#btn-pdf');
  check('validation: missing names', /business name/i.test(await p.textContent('#status')));

  // 2. $480 schedule, stub 24 (Nov 20) with placeholder names
  await set('[name="employer.name"]', 'Placeholder Employer LLC');
  await set('[name="employee.name"]', 'Placeholder Employee');
  await set('[name="employee.ssn"]', '123-45-6789');
  await set('[name="period.start"]', '2026-11-07');
  await set('[name="period.end"]', '2026-11-20');
  await set('[name="period.payDate"]', '2026-11-20');
  await set('[name="period.checkNumber"]', '24');
  await set('#earnings tbody tr:nth-child(1) [data-k="amount"]', '480');
  await set('#earnings tbody tr:nth-child(1) [data-k="ytdPrior"]', '11040');
  await p.click('#calc-fica');
  const ss = await val('#deductions tbody tr:nth-child(3) [data-k="amount"]');
  const med = await val('#deductions tbody tr:nth-child(4) [data-k="amount"]');
  check('FICA on $480', ss === '29.76' && med === '6.96', `ss=${ss} med=${med}`);
  let t = await prev();
  check('preview YTD 11,520 and net 443.28', t.includes('$11,520.00') && t.includes('$443.28'));
  check('SSN masked in preview', t.includes('XXX-XX-6789') && !t.includes('123-45'));
  for (const tpl of ['simple', 'pro', 'modern']) {
    await p.selectOption('[name="template"]', tpl);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#btn-pdf')]);
    const path = require('path').join(require('os').tmpdir(), `e2e_24_${tpl}.pdf`); await dl.saveAs(path);
    check(`PDF download ${tpl}`, fs.readFileSync(path).slice(0,5).toString() === '%PDF-', dl.suggestedFilename());
  }

  // 3. Next period -> stub 25
  await p.click('#btn-next');
  check('next: dates', await val('[name="period.start"]') === '2026-11-21' && await val('[name="period.end"]') === '2026-12-04' && await val('[name="period.payDate"]') === '2026-12-04');
  check('next: check no', await val('[name="period.checkNumber"]') === '25');
  check('next: YTD rolled', await val('#earnings [data-k="ytdPrior"]') === '11520.00');
  check('next: SS YTD rolled', await val('#deductions tbody tr:nth-child(3) [data-k="ytdPrior"]') === '29.76');
  check('next: taxes cleared', await val('#deductions tbody tr:nth-child(3) [data-k="amount"]') === '');
  await p.click('#calc-fica');
  t = await prev();
  check('stub 25 YTD 12,000', t.includes('$12,000.00'));
  await p.selectOption('[name="template"]', 'simple');
  const [dl25] = await Promise.all([p.waitForEvent('download'), p.click('#btn-pdf')]);
  await dl25.saveAs(require('path').join(require('os').tmpdir(), 'e2e_25_simple.pdf'));

  // 4. Year rollover: biweekly from Dec 18 2026 -> Jan 1 2027 resets YTD
  await set('[name="period.payDate"]', '2026-12-25'); await set('[name="period.end"]', '2026-12-25');
  await p.click('#btn-next');
  check('new year resets YTD', await val('#earnings [data-k="ytdPrior"]') === '' && (await val('[name="period.payDate"]')).startsWith('2027'));

  // 5. Frequency advances
  const adv = async (freq, end, expect) => {
    await p.selectOption('[name="period.frequency"]', freq);
    await set('[name="period.end"]', end); await set('[name="period.payDate"]', end);
    await p.click('#btn-next');
    const got = await val('[name="period.end"]');
    check(`advance ${freq} ${end}`, got === expect, `got ${got}`);
  };
  await adv('Weekly', '2026-03-06', '2026-03-13');
  await adv('Monthly', '2026-01-31', '2026-02-28');
  await adv('Semi-monthly', '2026-03-15', '2026-03-31');
  await adv('Semi-monthly', '2026-03-31', '2026-04-15');
  await adv('Semi-monthly', '2026-02-28', '2026-03-15');

  // 6. Contractor
  await p.check('[name="contractor"]');
  t = await prev();
  check('contractor: no taxes', /No taxes withheld/.test(t));
  check('contractor: deductions disabled', await p.$eval('#deductions-fieldset', f => f.disabled));
  await p.uncheck('[name="contractor"]');

  // 7. XSS
  await set('[name="employee.name"]', '<img src=x onerror="window.__x=1">');
  await p.waitForTimeout(200);
  check('preview escapes HTML', !(await p.evaluate(() => window.__x)) && (await p.$$('#preview img[src="x"]')).length === 0);

  // 8. Unprintable warning
  await set('[name="employee.name"]', 'Zoë 李');
  check('non-Latin warning', /can't be printed/.test(await p.textContent('#status')));
  await set('[name="employee.name"]', 'Placeholder Employee');

  // 9. Line caps
  for (let i = 0; i < 15; i++) if (!(await p.$eval('#add-earning', b => b.disabled))) await p.click('#add-earning');
  check('earnings cap 12', (await p.$$('#earnings tbody tr')).length === 12 && await p.$eval('#add-earning', b => b.disabled));
  while ((await p.$$('#earnings tbody tr')).length > 1) await p.click('#earnings tbody tr:last-child button.remove');

  // 10. Negative net warning
  await set('#earnings tbody tr:nth-child(1) [data-k="amount"]', '10');
  await set('#deductions tbody tr:nth-child(1) [data-k="amount"]', '50');
  check('negative net warning', /negative/.test(await p.textContent('#status')));
  await set('#deductions tbody tr:nth-child(1) [data-k="amount"]', '');

  // 11. Logo upload, preview + PDF
  await p.setInputFiles('#logo', require('path').join(__dirname, '../public/img/logo_main.png'));
  await p.waitForTimeout(300);
  check('logo in preview', (await p.$$('#preview img.stub-logo')).length === 1);
  const [dll] = await Promise.all([p.waitForEvent('download'), p.click('#btn-pdf')]);
  check('PDF with logo', (await dll.path()) && fs.statSync(await dll.path()).size > 3000);

  // 12. Persistence across reload
  await p.reload();
  check('draft persisted', await val('[name="employer.name"]') === 'Placeholder Employer LLC' && (await p.$$('#preview img.stub-logo')).length === 1);
  // 13. Clear
  await p.click('#btn-reset');
  check('clear', await val('[name="employer.name"]') === '');

  // 14. mobile no horizontal overflow
  await p.setViewportSize({ width: 375, height: 800 });
  await p.click('#btn-sample');
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('mobile no page overflow', overflow <= 0, `overflow=${overflow}`);
  await p.screenshot({ path: require('path').join(require('os').tmpdir(), 'e2e_mobile.png'), fullPage: false });

  check('no console errors', errs.length === 0, JSON.stringify(errs));
  check('no dialogs', dialogs === 0);
  console.log(results.join('\n'));
  if (results.some(r => r.startsWith('FAIL'))) process.exitCode = 1;
  await b.close();
})();
