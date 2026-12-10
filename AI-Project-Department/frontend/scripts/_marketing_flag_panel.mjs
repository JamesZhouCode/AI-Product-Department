// 复查：营销进度下拉仍保留「营销中」筛选；放大企业点位看旗子堆叠。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 3 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4500);

const trigger = page.locator('.map-filter-select-button', { hasText: '营销进度' });
await trigger.click();
await page.waitForTimeout(600);
const panel = page.locator('.map-filter-select-panel', { hasText: '营销进度' }).first();
console.log('营销进度下拉：', (await panel.innerText()).replace(/\n+/g, ' | '));
await panel.screenshot({ path: 'outputs/marketing-shots/legend-marketing-filter-panel.png' });
await page.keyboard.press('Escape');

// 云天大化点位旗子近景
await page.evaluate(() => {
  window.__icMap?.jumpTo({ center: [102.6687, 24.982409], zoom: 10 });
});
await page.waitForTimeout(2600);
const box = await page.evaluate(() => {
  const map = window.__icMap;
  const p = map.project([102.6687, 24.982409]);
  const rect = document.querySelector('.map-canvas').getBoundingClientRect();
  return { x: p.x + rect.left, y: p.y + rect.top };
});
await page.screenshot({
  path: 'outputs/marketing-shots/flag-yuntianhua-closeup.png',
  clip: { x: Math.max(0, box.x - 140), y: Math.max(0, box.y - 110), width: 320, height: 200 },
});
console.log('projected at', box);
await browser.close();
