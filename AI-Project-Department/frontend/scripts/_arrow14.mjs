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
await page.waitForTimeout(2000);
let pt = null;
for (let i = 0; i < 8 && !pt; i += 1) {
  pt = await page.evaluate(() => {
    const map = window.__icMap;
    const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
    if (!f) return null;
    const p = map.project(f.geometry.coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  });
  if (!pt) await page.waitForTimeout(1000);
}
console.log('pt', pt);
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(2500);
console.log(await page.evaluate(() => {
  const map = window.__icMap;
  const feats = map.querySourceFeatures('relations');
  const seen = new Set();
  const colors = {};
  const dirs = {};
  feats.forEach((f) => {
    const k = `${f.properties.from}>${f.properties.to}|${f.properties.lineColor}`;
    if (seen.has(k)) return;
    seen.add(k);
    colors[f.properties.lineColor] = (colors[f.properties.lineColor] || 0) + 1;
    dirs[f.properties.direction] = (dirs[f.properties.direction] || 0) + 1;
  });
  return { unique: seen.size, raw: feats.length, colors, dirs };
}));
await page.screenshot({ path: 'outputs/marketing-shots/map-relation-arrows.png' });
await browser.close();
