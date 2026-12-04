import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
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
await page.locator('.search-box input').fill('中兴通讯');
await page.waitForTimeout(2000);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name || '').includes('中兴'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(3200); }
const info = await page.evaluate(() => {
  const map = window.__icMap;
  const off = map.querySourceFeatures('offChainCompanies');
  const rel = map.querySourceFeatures('relations');
  const seen = new Set();
  const uniq = off.filter((f) => { const n = f.properties.name; if (seen.has(n)) return false; seen.add(n); return true; });
  const legend = document.querySelector('.map-legend')?.getBoundingClientRect();
  return {
    offPoints: uniq.length,
    offLines: rel.filter((f) => f.properties.offChain).length,
    inChainLines: rel.filter((f) => !f.properties.offChain).length,
    legend: legend && { w: Math.round(legend.width), h: Math.round(legend.height), right: Math.round(legend.right) },
  };
});
console.log(JSON.stringify(info));
await page.screenshot({ path: 'outputs/marketing-shots/offchain-1280.png' });
await browser.close();
