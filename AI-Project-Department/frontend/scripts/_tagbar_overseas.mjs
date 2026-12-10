// 验证地图拓客顶部筛选条：「产业集群」右侧新增置灰「海外拓展（开发中）」。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1800);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4500);

const bar = page.locator('.map-tag-filter-bar');
const info = await bar.evaluate((el) => {
  const buttons = [...el.querySelectorAll('.map-filter-select-button')].map((b) => b.innerText.replace(/\n/g, ' '));
  const coming = [...el.querySelectorAll('.map-filter-select-coming')].map((s) => ({
    text: s.innerText.replace(/\n/g, ' '),
    ariaDisabled: s.getAttribute('aria-disabled'),
    cursor: getComputedStyle(s).cursor,
    pointer: getComputedStyle(s).pointerEvents,
  }));
  return { buttons, coming };
});
console.log('下拉按钮：', JSON.stringify(info.buttons));
console.log('置灰标签：', JSON.stringify(info.coming));
console.log('筛选条高度/换行：', await bar.evaluate((el) => el.getBoundingClientRect().height));
await bar.screenshot({ path: 'outputs/marketing-shots/tagbar-overseas.png' });

console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
