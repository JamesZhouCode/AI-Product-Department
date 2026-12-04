// 功能验证：「营销进度」下拉是否列出「有重点产品结算」（当前营销表无此列 → 0 家置灰），
// 以及营销旗图例是否多出一面玫红旗（#c2478a）。补上营销表该列后无需改代码即可生效。
import { chromium } from 'playwright-core';
import path from 'node:path';

const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')),
  '../outputs/marketing-shots',
);
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto('http://127.0.0.1:5199', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) {
  await enter.click();
  await page.waitForTimeout(1000);
}
const mapTab = page.locator('button, a', { hasText: '地图' }).first();
if (await mapTab.count()) {
  await mapTab.click();
  await page.waitForTimeout(1800);
}
await page
  .locator('select')
  .first()
  .selectOption({ label: '储能产业' })
  .catch(() => {});
await page.waitForTimeout(4000);

// 打开「营销进度」下拉
const trigger = page.locator('.map-filter-select-button', { hasText: '营销进度' }).first();
const hasTrigger = await trigger.count();
if (hasTrigger) {
  await trigger.click();
  await page.waitForTimeout(500);
}
const options = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.map-filter-select-panel .map-filter-option')).map((el) => ({
    label: el.querySelector('.map-filter-option-label')?.textContent || '',
    count: el.querySelector('.map-filter-option-count')?.textContent || '',
    disabled: el.classList.contains('is-disabled'),
  })),
);
await page.screenshot({ path: path.join(outDir, '80-marketing-filter.png') });
// 只截下拉面板，便于确认文案
const panel = page.locator('.map-filter-select-panel').first();
if (await panel.count()) {
  await panel.screenshot({ path: path.join(outDir, '81-marketing-filter-panel.png') });
}
// 图例
const legend = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.map-legend .legend-row-colors span')).map((el) =>
    el.textContent.trim(),
  ),
);
const legendBox = page.locator('.map-legend').first();
if (await legendBox.count()) {
  await legendBox.screenshot({ path: path.join(outDir, '82-flag-legend.png') });
}

const marks = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.map-legend .legend-flag')).map((el) =>
    el.style.getPropertyValue('--flag-color'),
  ),
);
console.log(JSON.stringify({ hasTrigger, options, legend, marks, errors }, null, 2));
await browser.close();
