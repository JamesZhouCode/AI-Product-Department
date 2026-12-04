import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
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
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(3000); }

const state = await page.evaluate(() => {
  const map = window.__icMap;
  const off = map.querySourceFeatures('offChainCompanies') || [];
  const rel = map.querySourceFeatures('relations') || [];
  const seen = new Set();
  const uniqueOff = off.filter((f) => { const n = f.properties.name; if (seen.has(n)) return false; seen.add(n); return true; });
  const seenRel = new Set();
  const uniqueRel = rel.filter((f) => { const k = f.properties.id + f.properties.from; if (seenRel.has(k)) return false; seenRel.add(k); return true; });
  const focus = map.querySourceFeatures('companies').find((f) => f.properties.name?.includes('泰豪'));
  const center = focus ? map.project(focus.geometry.coordinates) : null;
  const dists = uniqueOff.slice(0, 5).map((f) => {
    const c = map.project(f.geometry.coordinates);
    return Math.round(Math.hypot(c.x - center.x, c.y - center.y));
  });
  return {
    offPoints: uniqueOff.length,
    relationLines: uniqueRel.length,
    offChainLines: uniqueRel.filter((f) => f.properties.offChain).length,
    radii: dists,
    sample: uniqueOff.slice(0, 4).map((f) => `${f.properties.name}(${f.properties.count})`),
  };
});
console.log(JSON.stringify(state, null, 1));
await page.screenshot({ path: 'outputs/marketing-shots/offchain-around-company.png' });

const hover = await page.evaluate(() => {
  const map = window.__icMap;
  const off = map.querySourceFeatures('offChainCompanies');
  if (!off.length) return null;
  const p = map.project(off[0].geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, name: off[0].properties.name };
});
if (hover) {
  await page.mouse.move(hover.x, hover.y);
  await page.waitForTimeout(700);
  console.log('hover:', hover.name, '=> popup:', await page.locator('.map-offchain-popup').innerText().catch(() => '(none)'));
  await page.screenshot({ path: 'outputs/marketing-shots/offchain-hover-name.png' });
}
console.log('errors:', JSON.stringify(errors.slice(0, 3)));
await browser.close();
