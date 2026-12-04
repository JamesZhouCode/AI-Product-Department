import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(700);
await page.getByText('财报分析', { exact: true }).first().click();
await page.waitForTimeout(6000);
await page.locator('.cl-roster-row').first().click();
await page.waitForTimeout(2500);
for (const [label, file] of [['利润表', 'is'], ['现金流量表', 'cf'], ['营业收入构成', 'rev']]) {
  const tab = page.getByRole('tab', { name: new RegExp(label) }).first();
  await tab.click({ timeout: 8000 }).catch((e) => console.log('click fail', label, e.message));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `outputs/marketing-shots/finreport-sheet-${file}.png` });
  const t = await page.locator('.cl-sheet-container').innerText().catch(() => '');
  console.log(label, '| chars:', t.length, '| empty-dash:', (t.match(/—/g) || []).length);
}
console.log('errors:', errors.slice(0, 5));
await browser.close();
