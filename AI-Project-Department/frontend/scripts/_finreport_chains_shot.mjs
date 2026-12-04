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
await page.waitForTimeout(3500);
const sw = page.locator('select[aria-label="当前产业链"]');
for (const [chain, file] of [['集成电路', 'ic'], ['算力产业', 'compute']]) {
  const opts = await sw.locator('option').allTextContents();
  await sw.selectOption({ index: opts.findIndex((t) => t.includes(chain)) });
  await page.waitForTimeout(8000);
  await page.screenshot({ path: `outputs/marketing-shots/finreport-${file}.png` });
  const title = await page.locator('.cl-overview-title, h1, h2').first().innerText().catch(() => '');
  const body = await page.locator('body').innerText();
  const m = body.match(/当前样本\s*(\d+)\s*户/);
  console.log(chain, '| 样本:', m ? m[1] : 'n/a', '| title:', title.slice(0, 40));
}
console.log('errors:', errors.slice(0, 5));
await browser.close();
