import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
// 用合成线验证箭头朝向：起点西南 [105,28] → 终点东北 [120,40]
await page.evaluate(() => {
  const map = window.__icMap;
  map.jumpTo({ center: [112.5, 34], zoom: 4.2 });
  map.getSource('relations').setData({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[105, 28], [120, 40]] }, properties: { lineColor: '#1769e0', relationType: '供应商' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[105, 40], [120, 28]] }, properties: { lineColor: '#ed861d', relationType: '客户' } },
    ],
  });
});
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-synthetic.png' });
await browser.close();
