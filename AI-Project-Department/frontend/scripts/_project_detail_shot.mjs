// 点开大连融科，确认详情卡「参与重大项目」区块的项目名称与开始时间。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(7000);

const pos = await page.evaluate(() => {
  const map = window.__icMap;
  map.jumpTo({ center: [121.51547, 38.857479], zoom: 9.5 });
  return true;
});
await page.waitForTimeout(2500);
const pt = await page.evaluate(() => {
  const map = window.__icMap;
  const f = (map.queryRenderedFeatures() || []).find(
    (x) => x.layer?.id === 'company-points' && String(x.properties?.name || '').includes('融科'),
  );
  if (!f) return null;
  const p = map.project(f.geometry.coordinates);
  const box = map.getCanvas().getBoundingClientRect();
  return { x: box.x + p.x, y: box.y + p.y, name: f.properties?.name };
});
console.log('target:', pos && pt);
if (pt) await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(2200);

const rail = page.locator('.company-detail-rail').first();
console.log('rail visible:', await rail.count(), await rail.isVisible().catch(() => false));
const text = await rail.innerText().catch(() => '');
const idx = text.indexOf('参与重大项目');
console.log('项目区块:', idx >= 0 ? text.slice(idx, idx + 300).replace(/\n+/g, ' | ') : '未找到');
await page.locator('[data-testid="company-major-project"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(600);
await page.locator('[data-testid="company-major-project"]').screenshot({
  path: 'outputs/marketing-shots/project-reload-detail-section.png',
});
await page.screenshot({ path: 'outputs/marketing-shots/project-reload-detail.png' });
await browser.close();
