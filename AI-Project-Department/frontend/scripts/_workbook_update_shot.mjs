import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 1000 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(700);
await page.getByText('财报分析', { exact: true }).first().click();
await page.waitForTimeout(5000);

// 切到集成电路产业链
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
console.log('chains:', opts);
await sw.selectOption({ index: opts.findIndex((t) => t.includes('集成电路')) });
await page.waitForTimeout(6000);

const filter = page.getByLabel('筛选上市企业').first();
await filter.fill('603501');
await page.waitForTimeout(1500);
await page.locator('.cl-roster-row').first().waitFor({ timeout: 20000 });
console.log('row0:', (await page.locator('.cl-roster-row').first().innerText()).replace(/\n/g, ' | ').slice(0, 120));
await page.locator('.cl-roster-row').first().click();
await page.waitForTimeout(2500);

const tabs = await page.getByRole('tab').allTextContents();
console.log('tabs:', tabs);
const revTab = page.getByRole('tab', { name: /营业收入构成/ }).first();
await revTab.click({ timeout: 8000 });
await page.waitForTimeout(1600);
console.log('rev sheet:', (await page.locator('.cl-sheet-container').innerText()).replace(/\n/g, ' | ').slice(0, 400));
await page.screenshot({ path: 'outputs/marketing-shots/workbook-603501-rev.png' });

const bsTab = page.getByRole('tab', { name: /资产负债表/ }).first();
await bsTab.click({ timeout: 8000 });
await page.waitForTimeout(1200);
// 切「本部（母公司）」口径
const parent = page.getByRole('button', { name: /本部（母公司）/ }).first();
await parent.click({ timeout: 8000 }).catch((e) => console.log('parent toggle fail:', e.message));
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/workbook-603501-parent.png' });
console.log('parent sheet head:', (await page.locator('.cl-sheet-container').innerText()).replace(/\n/g, ' | ').slice(0, 260));
console.log('errors:', errors.slice(0, 4));
await browser.close();
