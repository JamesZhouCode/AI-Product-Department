import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => {
  const map = window.__icMap;
  map.jumpTo({ center: [110.5, 31.5], zoom: 7.2 });
  map.getSource('relations').setData({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[110, 30.2], [111, 32.8]] }, properties: { lineColor: '#1769e0' } },
      { type: 'Feature', geometry: { type: 'LineString', coordinates: [[110, 32.8], [111, 30.2]] }, properties: { lineColor: '#ed861d' } },
    ],
  });
  ['company-points', 'company-halo', 'company-label', 'company-clusters', 'company-cluster-count', 'company-cluster-coverage'].forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
  });
});
await page.waitForTimeout(1200);
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-synthetic2.png' });
await browser.close();
