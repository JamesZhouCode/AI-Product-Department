import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
for (const [name, center] of [['天齐锂业', [104.6, 30.65]], ['赣锋锂业', [114.9, 27.8]]]) {
  await page.evaluate((c) => window.__icMap.jumpTo({ center: c, zoom: 6.4 }), center);
  await page.waitForTimeout(2200);
  let pt = null;
  for (let i = 0; i < 6 && !pt; i += 1) {
    pt = await page.evaluate((n) => {
      const map = window.__icMap;
      const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes(n));
      if (!f) return null;
      const p = map.project(f.geometry.coordinates);
      const box = map.getCanvas().getBoundingClientRect();
      return { x: box.x + p.x, y: box.y + p.y, name: f.properties.name };
    }, name);
    if (!pt) await page.waitForTimeout(800);
  }
  if (!pt) { console.log(name, 'not found'); continue; }
  await page.mouse.click(pt.x, pt.y);
  await page.waitForTimeout(2200);
  const stats = await page.evaluate(() => {
    const feats = window.__icMap.querySourceFeatures('relations');
    const seen = new Set(); const colors = {}; const dirs = {};
    feats.forEach((f) => {
      const k = `${f.properties.from}>${f.properties.to}|${f.properties.lineColor}`;
      if (seen.has(k)) return; seen.add(k);
      colors[f.properties.lineColor] = (colors[f.properties.lineColor] || 0) + 1;
      dirs[f.properties.direction] = (dirs[f.properties.direction] || 0) + 1;
    });
    return { unique: seen.size, colors, dirs };
  });
  console.log(pt.name, JSON.stringify(stats));
  await page.screenshot({ path: `outputs/marketing-shots/map-relation-arrows-${name}.png` });
}
await browser.close();
