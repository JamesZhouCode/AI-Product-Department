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
await page.waitForTimeout(6000);

const bar = page.locator('.map-tag-filter-bar');
await page.waitForFunction(
  () => document.querySelectorAll('.map-tag-filter-bar .map-filter-select-button').length === 5,
  null,
  { timeout: 25000 },
);

const countPoints = () =>
  page.evaluate(() => {
    const map = window.__icMap;
    return map.queryRenderedFeatures().filter((f) => f.layer?.id === 'company-points').length;
  });

const project = bar.locator('.map-filter-select', { hasText: '重大项目' }).first();
console.log('points all:', await countPoints());
await project.locator('.map-filter-select-button').click();
await page.waitForTimeout(600);
console.log('panel:', (await project.locator('.map-filter-select-panel').innerText()).replace(/\n/g, ' | '));
await project
  .locator('.map-filter-select-panel')
  .screenshot({ path: 'outputs/marketing-shots/filter-project-levels-storage.png' });

const boxes = project.locator('input[type="checkbox"]');
const labels = ['国家级', '省级', '分行上报'];
for (let i = 0; i < 3; i++) {
  await boxes.nth(i).check();
  await page.waitForTimeout(1600);
  console.log(`仅勾「${labels[i]}」→ points:`, await countPoints());
  await boxes.nth(i).uncheck();
  await page.waitForTimeout(1400);
}

// 国家级 + 省级（同组并集）
await boxes.nth(0).check();
await boxes.nth(1).check();
await page.waitForTimeout(1600);
console.log('勾「国家级 + 省级」→ points:', await countPoints());
await bar.screenshot({ path: 'outputs/marketing-shots/filter-project-levels-active.png' });
await page.keyboard.press('Escape');
await page.waitForTimeout(400);
await page.screenshot({ path: 'outputs/marketing-shots/filter-project-levels-map.png' });
await browser.close();
