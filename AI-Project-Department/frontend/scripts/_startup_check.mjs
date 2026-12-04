import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(7000);

const bar = page.locator('.map-tag-filter-bar');
await page.waitForFunction(
  () => document.querySelectorAll('.map-tag-filter-bar .map-filter-select-button').length === 5,
  null,
  { timeout: 25000 },
);
console.log('bar text:', (await bar.innerText()).replace(/\n/g, ' | '));
await bar.screenshot({ path: 'outputs/marketing-shots/startup-filter-bar.png' });

const project = bar.locator('.map-filter-select', { hasText: '重大项目' }).first();
await project.locator('.map-filter-select-button').click();
await page.waitForTimeout(500);
console.log('project panel:', (await project.locator('.map-filter-select-panel').innerText()).replace(/\n/g, ' | '));
await project.locator('.map-filter-select-panel').screenshot({ path: 'outputs/marketing-shots/startup-project-panel.png' });
await page.keyboard.press('Escape');
await page.mouse.move(8, 8);
await page.waitForTimeout(400);
await page.screenshot({ path: 'outputs/marketing-shots/startup-map.png' });

// 财报分析页
await page.getByText('智能决策', { exact: false }).first().click().catch(() => {});
await page.waitForTimeout(1200);
await page.getByText('财报分析', { exact: false }).first().click().catch(() => {});
await page.waitForTimeout(6000);
await page.screenshot({ path: 'outputs/marketing-shots/startup-finreport.png' });
console.log('console errors:', errors.length, errors.slice(0, 3));
await browser.close();
