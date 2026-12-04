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
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(3000);

const measure = () => page.evaluate(() => {
  const map = window.__icMap;
  const off = map.querySourceFeatures('offChainCompanies');
  const focus = map.querySourceFeatures('companies').find((f) => String(f.properties.name || '').includes('泰豪'));
  const center = focus ? map.project(focus.geometry.coordinates) : null;
  const radii = new Set();
  off.forEach((f) => {
    const p = map.project(f.geometry.coordinates);
    radii.add(Math.round(Math.hypot(p.x - center.x, p.y - center.y)));
  });
  const rel = map.querySourceFeatures('relations');
  return {
    offPoints: off.length,
    offLines: rel.filter((f) => f.properties.offChain).length,
    radii: [...radii].sort((a, b) => a - b),
    legend: Array.from(document.querySelectorAll('.legend-row')).map((r) => r.innerText.replace(/\n/g, ' / ')).slice(-2),
  };
});
console.log('zoom-now:', JSON.stringify(await measure()));
await page.screenshot({ path: 'outputs/marketing-shots/offchain-around-company.png' });

// 缩放后半径应保持固定像素
await page.evaluate(() => window.__icMap.zoomIn(1));
await page.waitForTimeout(1600);
console.log('after zoomIn:', JSON.stringify(await measure()));
await page.evaluate(() => window.__icMap.zoomOut(1));
await page.waitForTimeout(1600);

// 点一个链外点：不应打开信息卡、不应清掉当前选中
const target = await page.evaluate(() => {
  const map = window.__icMap;
  const off = map.querySourceFeatures('offChainCompanies');
  const f = off[0];
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, name: f.properties.name };
});
await page.mouse.click(target.x, target.y);
await page.waitForTimeout(1200);
console.log('after off-chain click:', await page.locator('.company-detail-rail h2').innerText().catch(() => '(none)'), '| point was', target.name);

// 点链外连线：说明卡应显示「链外企业 · 无坐标」且无查看按钮
const linePt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => x.layer?.id === 'relation-lines' && x.properties?.offChain);
  if (!f) return null;
  const c = f.geometry.coordinates;
  const mid = [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
  const p = map.project(mid);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
if (linePt) {
  await page.mouse.click(linePt.x, linePt.y);
  await page.waitForTimeout(1000);
  const callout = await page.locator('.map-relation-callout').innerText().catch(() => '(none)');
  console.log('offchain line callout:', callout.replace(/\n/g, ' | '));
  await page.screenshot({ path: 'outputs/marketing-shots/offchain-line-callout.png' });
}
console.log('errors:', JSON.stringify(errors.slice(0, 3)));
await browser.close();
