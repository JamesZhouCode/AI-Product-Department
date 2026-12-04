import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(5000);
async function open(name) {
  await page.locator('.search-box input').fill(name);
  await page.waitForTimeout(1800);
  const pt = await page.evaluate((n) => {
    const map = window.__icMap;
    const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name || '').includes(n));
    if (!f) return null;
    const p = map.project(f.geometry.coordinates);
    const box = map.getCanvas().getBoundingClientRect();
    return { x: box.x + p.x, y: box.y + p.y };
  }, name);
  if (!pt) { console.log(name, '=> 无点位'); return; }
  await page.mouse.click(pt.x, pt.y);
  await page.waitForTimeout(3000);
  const info = await page.evaluate(() => {
    const map = window.__icMap;
    const off = map.querySourceFeatures('offChainCompanies');
    const names = new Set(off.map((f) => f.properties.name));
    return {
      card: document.querySelector('.company-detail-rail h2')?.innerText,
      offPeers: names.size,
      legendHint: document.querySelector('.legend-count')?.innerText || '',
    };
  });
  console.log(JSON.stringify(info));
}
await open('宁德时代');
await open('阳光电源');
// 清空选中后应没有链外点
await page.locator('.close-detail').first().click();
await page.waitForTimeout(1200);
console.log('after clear offPoints:', await page.evaluate(() => window.__icMap.querySourceFeatures('offChainCompanies').length));
await browser.close();
