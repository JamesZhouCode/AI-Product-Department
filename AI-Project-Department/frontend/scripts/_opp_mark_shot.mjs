import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({
  viewport: { width: 1512, height: 950 },
  deviceScaleFactor: 2,
});
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
await sw.selectOption({ index: opts.findIndex((t) => t.includes('储能')) });
await page.waitForTimeout(9000);
// 放大到能看到单个标记的层级，定位到华东密集区
await page.evaluate(() => {
  const map = window.__icMap;
  map.jumpTo({ center: [120.2, 31.4], zoom: 6.4 });
});
await page.waitForTimeout(2500);
await page.screenshot({ path: 'outputs/marketing-shots/opportunity-mark-zoom.png' });
const info = await page.evaluate(() => {
  const map = window.__icMap;
  const feats = map.queryRenderedFeatures({ layers: ['company-opportunity-mark'] });
  return feats.slice(0, 3).map((f) => ({ name: f.properties?.name, size: f.properties?.selected }));
});
console.log('rendered marks:', info.length, info);
await browser.close();
