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
await page.waitForTimeout(9000);

const bar = page.locator('.map-tag-filter-bar');
// 等「分层分类」也渲染出来（它没有 keepWhenEmpty，企业数据到齐前会隐藏）
await page.waitForFunction(
  () => document.querySelectorAll('.map-tag-filter-bar .map-filter-select-button').length === 5,
  null,
  { timeout: 20000 },
);
await page.waitForTimeout(500);
console.log('labels:', await bar.locator('.map-filter-select-button').allTextContents());

const countPoints = () =>
  page.evaluate(() => {
    const map = window.__icMap;
    return map.queryRenderedFeatures().filter((f) => f.layer?.id === 'company-points').length;
  });
console.log('points all:', await countPoints());
await bar.screenshot({ path: 'outputs/marketing-shots/filter-bar-five.png' });

// 打开「重大项目」下拉
const project = bar.locator('.map-filter-select', { hasText: '重大项目' }).first();
await bar.locator('.map-filter-select-button').first().waitFor();
console.log('buttons:', await bar.locator('.map-filter-select-button').count());
await project.locator('.map-filter-select-button').click();
await page.waitForTimeout(500);
console.log(
  'panel:',
  (await project.locator('.map-filter-select-panel').innerText()).replace(/\n/g, ' | '),
);
await project
  .locator('.map-filter-select-panel')
  .screenshot({ path: 'outputs/marketing-shots/filter-project-panel.png' });

const cb = project.locator('input[type="checkbox"]').first();
await cb.check();
await page.waitForTimeout(1800);
console.log('checked:', await cb.isChecked(), 'points:', await countPoints());
await bar.screenshot({ path: 'outputs/marketing-shots/filter-project-active.png' });
await page.keyboard.press('Escape');
await page.mouse.move(10, 10);
await page.waitForTimeout(400);
await page.screenshot({ path: 'outputs/marketing-shots/filter-project-map.png' });
await browser.close();
