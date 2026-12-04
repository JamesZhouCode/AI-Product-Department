import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4000);
await page.locator('.map-filter-select-button', { hasText: '企业资质' }).first().click();
await page.waitForTimeout(400);
await page.locator('.map-filter-select-panel').screenshot({ path: 'outputs/marketing-shots/filter-qualification-panel.png' });
// 点选上市企业后再截图条与地图数字
await page.locator('.map-filter-select-panel .map-filter-option', { hasText: '上市企业' }).click();
await page.waitForTimeout(1600);
await page.screenshot({ path: 'outputs/marketing-shots/filter-qualification-listed.png' });
await page.locator('.map-filter-select-button', { hasText: '企业资质' }).first().click();
await page.waitForTimeout(300);
await page.locator('.map-filter-select-panel').screenshot({ path: 'outputs/marketing-shots/filter-qualification-panel-checked.png' });
console.log(await page.evaluate(() => ({
  leftRail: document.querySelector('.left-rail')?.innerText.replace(/\n+/g, ' | '),
})));
await browser.close();
