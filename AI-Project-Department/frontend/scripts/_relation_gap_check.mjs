import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(3000);
const sw = page.locator('select[aria-label="当前产业链"]');
const opts = await sw.locator('option').allTextContents();
await sw.selectOption({ index: opts.findIndex((t) => t.includes('算力')) });
await page.waitForTimeout(6500);
await page.locator('.search-box input').fill('泰豪科技');
await page.waitForTimeout(1500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find((x) => String(x.properties?.name || '').includes('泰豪'));
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, name: f.properties?.name };
});
console.log('point:', JSON.stringify(pt));
if (pt) {
  await page.mouse.click(pt.x, pt.y);
  await page.waitForTimeout(1800);
}
const card = await page.evaluate(() => {
  const rail = document.querySelector('.company-detail-rail');
  if (!rail) return { found: false };
  const text = rail.innerText;
  return {
    found: true,
    name: rail.querySelector('h2')?.innerText,
    relationSection: text.match(/链上关系[\s\S]{0,60}/)?.[0].replace(/\n/g, ' | '),
    empty: text.includes('暂无链上关系'),
  };
});
console.log('card:', JSON.stringify(card, null, 1));
await page.screenshot({ path: 'outputs/marketing-shots/compute-relation-gap-taihao.png' });
await browser.close();
