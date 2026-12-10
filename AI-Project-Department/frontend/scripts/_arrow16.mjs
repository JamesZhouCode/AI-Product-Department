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
  return { x: box.x + p.x, y: box.y + p.y };
});
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(2000); }
// 点一条关系线查看说明卡
const linePoint = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => x.layer?.id === 'relation-lines');
  if (!f) return null;
  const coords = f.geometry.coordinates;
  const mid = [(coords[0][0] + coords[1][0]) / 2, (coords[0][1] + coords[1][1]) / 2];
  const p = map.project(mid);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
if (linePoint) { await page.mouse.click(linePoint.x, linePoint.y); await page.waitForTimeout(1200); }
const callout = await page.locator('.map-relation-callout').innerText().catch(() => '(none)');
console.log('callout:', callout.replace(/\n/g, ' | '));
await page.screenshot({ path: 'outputs/marketing-shots/map-relation-arrow-callout.png' });
await browser.close();
