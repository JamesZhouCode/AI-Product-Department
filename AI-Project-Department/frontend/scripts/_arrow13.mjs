import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => window.__icMap.jumpTo({ center: [113.72, 34.83], zoom: 8.2 }));
let pt = null;
for (let i = 0; i < 12 && !pt; i += 1) {
  await page.waitForTimeout(1200);
  pt = await page.evaluate(() => {
    const map = window.__icMap;
    const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
    if (!f) return null;
    const p = map.project(f.geometry.coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  });
}
if (!pt) { console.log('not found'); await browser.close(); process.exit(1); }
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(2000);
const stats = await page.evaluate(() => {
  const map = window.__icMap;
  const feats = map.querySourceFeatures('relations');
  const colors = {};
  const dirs = {};
  feats.forEach((f) => {
    const c = f.properties.lineColor;
    colors[c] = (colors[c] || 0) + 1;
    dirs[f.properties.direction] = (dirs[f.properties.direction] || 0) + 1;
  });
  return { total: feats.length, colors, dirs, arrows: (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-arrows').length };
});
console.log(JSON.stringify(stats));
await page.screenshot({ path: 'outputs/marketing-shots/map-relation-arrows.png' });
await page.screenshot({ path: 'outputs/marketing-shots/_crop-real-src.png', clip: { x: pt.x - 170, y: pt.y - 120, width: 340, height: 250 } });
await browser.close();
