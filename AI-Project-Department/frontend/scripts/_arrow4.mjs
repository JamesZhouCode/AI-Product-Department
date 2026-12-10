import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => window.__icMap.jumpTo({ center: [113.48, 34.02], zoom: 7.2 }));
await page.waitForTimeout(2500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const all = map.queryRenderedFeatures() || [];
  const f = all.find((x) => String(x.properties?.name).includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, coords: f.geometry.coordinates, name: f.properties.name };
});
console.log('target', JSON.stringify(pt));
if (pt) { await page.mouse.click(pt.x, pt.y); }
await page.waitForTimeout(1500);
const rels = await page.evaluate(() => {
  const map = window.__icMap;
  const src = map.getSource('relations');
  const d = src && src._data;
  return d ? d.features.slice(0, 6).map((f) => ({ t: f.properties.relationType, c: f.properties.lineColor, a: f.geometry.coordinates[0], b: f.geometry.coordinates[1] })) : null;
});
console.log(JSON.stringify(rels));
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-zoom.png' });
await browser.close();
