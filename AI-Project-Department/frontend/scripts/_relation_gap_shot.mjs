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
  return { x: box.x + p.x, y: box.y + p.y };
});
if (pt) { await page.mouse.click(pt.x, pt.y); await page.waitForTimeout(1500); }
await page.evaluate(() => {
  const scroller = document.querySelector('.company-detail-rail-scroll');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
});
await page.waitForTimeout(600);
await page.locator('.company-detail-rail-scroll').screenshot({ path: 'outputs/marketing-shots/compute-relation-gap-card.png' });
await browser.close();
