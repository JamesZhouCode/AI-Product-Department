import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
await sw.selectOption({ index: opts.findIndex((t) => t.includes('算力')) });
await page.waitForTimeout(7000);
await page.locator('.search-box input').fill('泰豪科技');
await page.waitForTimeout(1500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name || '').includes('泰豪'));
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(3000);
const info = await page.evaluate(() => {
  const map = window.__icMap;
  const rows = map.queryRenderedFeatures(undefined, { layers: ['relation-lines'] });
  const offRow = rows.find((f) => f.properties?.offChain);
  const anyRow = rows[0];
  const pickMid = (f) => {
    const c = f.geometry.coordinates;
    const a = map.project(c[0]);
    const b = map.project(c[1]);
    return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  const target = offRow || anyRow;
  const mid = target ? pickMid(target) : null;
  const box = map.getCanvas().getBoundingClientRect();
  const hits = mid ? map.queryRenderedFeatures([mid.mx, mid.my]).map((f) => f.layer.id) : [];
  return {
    totalRenderedLines: rows.length,
    offChainRendered: rows.filter((f) => f.properties?.offChain).length,
    targetProps: target?.properties,
    screen: mid ? { x: box.x + mid.mx, y: box.y + mid.my } : null,
    hits,
  };
});
console.log(JSON.stringify(info, null, 1));
if (info.screen) {
  await page.mouse.click(info.screen.x, info.screen.y);
  await page.waitForTimeout(900);
  console.log('callout:', (await page.locator('.map-relation-callout').innerText().catch(() => '(none)')).replace(/\n/g, ' | '));
}
await browser.close();
