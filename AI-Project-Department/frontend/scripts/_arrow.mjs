import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
page.on('console', (m) => { if (m.type() === 'error') console.log('err:', m.text().slice(0, 200)); });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1800);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);

// 用地图实例按名字取点，点击选中
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => x.properties?.name?.includes('许继'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const canvas = map.getCanvas().getBoundingClientRect();
  return { x: canvas.x + p.x, y: canvas.y + p.y, name: f.properties.name };
});
console.log('target', pt);
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(1500); }
const info = await page.evaluate(() => {
  const map = window.__icMap;
  const arrows = (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-arrows');
  const lines = (map.queryRenderedFeatures() || []).filter((f) => f.layer?.id === 'relation-lines');
  return { arrows: arrows.length, lines: lines.length, sample: arrows.slice(0, 3).map((a) => a.properties.relationType), hasImage: map.hasImage('relation-arrow') };
});
console.log(JSON.stringify(info));
await page.evaluate(() => { const m = window.__icMap; m.easeTo({ center: [113.5, 34.0], zoom: 6.2, duration: 600 }); });
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/_arrow-probe.png' });
await browser.close();
