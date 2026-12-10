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
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name).includes('许继'));
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, coords: f.geometry.coordinates };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(2000);
const info = await page.evaluate(() => {
  const map = window.__icMap;
  const q = map.querySourceFeatures('relations');
  return {
    sourceCount: q.length,
    arrows: (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-arrows').length,
    lines: (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-lines').length,
    sample: q.slice(0, 4).map((f) => ({ t: f.properties.relationType, c: f.properties.lineColor, a: f.geometry.coordinates[0], b: f.geometry.coordinates[1] })),
  };
});
console.log(JSON.stringify(info, null, 1));
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-zoom.png' });
await browser.close();
