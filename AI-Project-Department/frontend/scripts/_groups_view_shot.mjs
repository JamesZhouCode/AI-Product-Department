import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({
  viewport: { width: 1512, height: 950 },
  deviceScaleFactor: 2,
});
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
await page.locator('.search-box input').fill('中国移动通信集团');
await page.waitForTimeout(1500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find(
    (x) => String(x.properties?.name || '') === '中国移动通信集团有限公司',
  );
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(4000);
// 把信息卡滚动到供销关系区块顶部
await page.evaluate(() => {
  const scroll = document.querySelector('.company-detail-rail-scroll');
  const target = document.querySelector('[data-testid="company-supply-relations"]');
  if (!scroll || !target) return;
  const delta = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  scroll.scrollTop += delta - 40;
});
await page.waitForTimeout(600);
await page
  .locator('.company-detail-rail')
  .screenshot({ path: 'outputs/marketing-shots/supply-relations-groups-rail.png' });
// 展开客户组
await page.locator('.relation-group.is-customer .relation-more-btn').click();
await page.waitForTimeout(800);
await page.evaluate(() => {
  const scroll = document.querySelector('.company-detail-rail-scroll');
  const target = document.querySelector('[data-testid="company-supply-relations"]');
  if (!scroll || !target) return;
  const delta = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  scroll.scrollTop += delta - 40;
});
await page.waitForTimeout(500);
await page
  .locator('.company-detail-rail')
  .screenshot({ path: 'outputs/marketing-shots/supply-relations-groups-expanded.png' });
// 放大信息卡看宽版
await page.locator('button[aria-label="放大企业信息卡"]').click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  const scroll = document.querySelector('.company-detail-rail-scroll');
  const target = document.querySelector('[data-testid="company-supply-relations"]');
  if (!scroll || !target) return;
  const delta = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  scroll.scrollTop += delta - 40;
});
await page.waitForTimeout(500);
await page.screenshot({ path: 'outputs/marketing-shots/supply-relations-groups-card.png' });
await browser.close();
