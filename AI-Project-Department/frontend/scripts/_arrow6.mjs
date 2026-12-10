import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => window.__icMap.jumpTo({ center: [113.48, 34.02], zoom: 7.2 }));
await page.waitForTimeout(2000);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(1800);
// 选一条长线（供应商类）放大观察
const line = await page.evaluate(() => {
  const map = window.__icMap;
  const feats = map.querySourceFeatures('relations');
  const supply = feats.find((f) => f.properties.relationType === '供应商');
  if (!supply) return null;
  const [a, b] = supply.geometry.coordinates;
  map.fitBounds([[Math.min(a[0], b[0]), Math.min(a[1], b[1])], [Math.max(a[0], b[0]), Math.max(a[1], b[1])]], { padding: 120, duration: 500 });
  return { type: supply.properties.relationType, from: supply.properties.from, to: supply.properties.to, a, b };
});
console.log(JSON.stringify(line, null, 1));
await page.waitForTimeout(1800);
const ends = await page.evaluate(() => {
  const map = window.__icMap;
  const box = map.getCanvas().getBoundingClientRect();
  return null;
});
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-line.png' });
await browser.close();
