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
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, name: f.properties.name };
});
console.log('pt', JSON.stringify(pt));
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(2000); }
console.log(await page.evaluate(() => {
  const map = window.__icMap;
  const src = map.getSource('relations');
  const feats = (window.__relData = src && src.serialize ? feats0() : []);
  function feats0() { return []; }
  const a = (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-arrows').length;
  const l = (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-lines').length;
  const rf = (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-lines');
  const colors = {};
  const dirs = {};
  rf.forEach((f) => {
    colors[f.properties.lineColor] = (colors[f.properties.lineColor] || 0) + 1;
    dirs[f.properties.direction] = (dirs[f.properties.direction] || 0) + 1;
  });
  return { arrows: a, lines: l, colors, dirs };
}));
await page.screenshot({ path: 'outputs/marketing-shots/map-relation-arrows.png' });
await browser.close();
