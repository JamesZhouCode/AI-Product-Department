import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1800);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(5000);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const all = map.queryRenderedFeatures() || [];
  const f = all.find((x) => x.properties?.name?.includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const canvas = map.getCanvas().getBoundingClientRect();
  return { x: canvas.x + p.x, y: canvas.y + p.y, coords: f.geometry.coordinates };
});
console.log('target', JSON.stringify(pt));
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(1200);
// 取关系要素坐标，判断方向与颜色
const rels = await page.evaluate(() => {
  const src = window.__icMap.getSource('relations')._data;
  return src.features.slice(0, 40).map((f) => ({
    type: f.properties.relationType,
    color: f.properties.lineColor,
    from: f.properties.from,
    to: f.properties.to,
    c0: f.geometry.coordinates[0].map((n) => Math.round(n * 100) / 100),
    c1: f.geometry.coordinates[1].map((n) => Math.round(n * 100) / 100),
  }));
});
console.log(JSON.stringify(rels.slice(0, 8), null, 1));
await page.evaluate((c) => window.__icMap.easeTo({ center: c, zoom: 8.6, duration: 500 }), pt.coords);
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-zoom.png' });
await browser.close();
