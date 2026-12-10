import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3500);
await page.evaluate(() => window.__icMap.jumpTo({ center: [113.3, 34.2], zoom: 8.4 }));
await page.waitForTimeout(1500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
console.log('pt', pt);
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(1800); }
await page.screenshot({ path: 'outputs/marketing-shots/map-relation-arrows.png' });
await browser.close();
