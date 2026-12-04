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
await page.waitForTimeout(800);
await page.getByText('财报分析', { exact: true }).first().click();
await page.waitForTimeout(4000);
await page.screenshot({ path: 'outputs/marketing-shots/finreport-overview.png' });

// 进入单户
await page.locator('.cl-roster-row').first().click();
await page.waitForTimeout(3000);
await page.screenshot({ path: 'outputs/marketing-shots/finreport-company-bs.png' });

// 切利润表 / 现金流量表
const tabs = await page.locator('.cl-sheet-tab, button').allTextContents();
for (const label of ['利润表', '现金流量表']) {
  const btn = page.getByRole('button', { name: label, exact: false }).first();
  if (await btn.count()) {
    await btn.click().catch(() => {});
    await page.waitForTimeout(1200);
  }
}
await page.screenshot({ path: 'outputs/marketing-shots/finreport-company-cf.png' });

const body = await page.locator('body').innerText();
console.log('errors:', errors.slice(0, 6));
console.log('has 营业收入?', body.includes('营业收入'), '| has 勾稽?', body.includes('勾稽'));
console.log('snippet:', body.slice(0, 300).replace(/\n/g, ' | '));
await browser.close();
