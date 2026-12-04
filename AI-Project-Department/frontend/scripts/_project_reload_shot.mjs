// 重大项目标签复查：储能产业重新加载项目信息表后，三档标签的点位数。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({
  viewport: { width: 1512, height: 950 },
  deviceScaleFactor: 2,
});
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('[console error]', msg.text());
});
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(7000);

const bar = page.locator('.map-tag-filter-bar');
await page.waitForFunction(
  () => document.querySelectorAll('.map-tag-filter-bar .map-filter-select-button').length >= 5,
  null,
  { timeout: 30000 },
);
console.log('filter chips:', await bar.locator('.map-filter-select-button').allInnerTexts());

const countPoints = () =>
  page.evaluate(() => {
    const map = window.__icMap;
    return map.queryRenderedFeatures().filter((f) => f.layer?.id === 'company-points').length;
  });

console.log('points all:', await countPoints());

const project = bar.locator('.map-filter-select', { hasText: '重大项目' }).first();
await project.locator('.map-filter-select-button').click();
await page.waitForTimeout(700);
console.log('panel:', (await project.locator('.map-filter-select-panel').innerText()).replace(/\n/g, ' | '));
await project
  .locator('.map-filter-select-panel')
  .screenshot({ path: 'outputs/marketing-shots/filter-project-reload-panel.png' });

const boxes = project.locator('input[type="checkbox"]');
const labels = ['国家级', '省级', '分行上报'];
for (let i = 0; i < 3; i++) {
  if (await boxes.nth(i).isDisabled()) {
    console.log(`「${labels[i]}」→ 选项置灰（0 家），跳过勾选`);
    continue;
  }
  await boxes.nth(i).check();
  await page.waitForTimeout(1800);
  console.log(`仅勾「${labels[i]}」→ points:`, await countPoints());
  if (i === 0) {
    await page.screenshot({ path: 'outputs/marketing-shots/filter-project-national-map.png' });
  }
  await boxes.nth(i).uncheck();
  await page.waitForTimeout(1200);
}
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.screenshot({ path: 'outputs/marketing-shots/project-reload-map.png' });
await browser.close();
