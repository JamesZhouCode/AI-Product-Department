import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4000);
const labels = await page.evaluate(() =>
  Array.from(document.querySelectorAll('.map-tag-filter-bar .map-filter-select-button span')).map(
    (n) => n.innerText.trim(),
  ),
);
console.log('buttons:', JSON.stringify(labels));
await page.locator('.map-filter-select-button', { hasText: '企业资质' }).first().click();
await page.waitForTimeout(500);
const options = await page.evaluate(() => {
  const panel = document.querySelector('.map-filter-select-panel');
  return {
    ariaLabel: panel?.getAttribute('aria-label'),
    rows: Array.from(panel?.querySelectorAll('.map-filter-option') || []).map((row) => ({
      label: row.querySelector('.map-filter-option-label')?.innerText.trim(),
      count: row.querySelector('.map-filter-option-count')?.innerText.trim(),
      disabled: row.classList.contains('is-disabled'),
    })),
  };
});
console.log('options:', JSON.stringify(options));
await page.locator('.map-tag-filter-bar').screenshot({ path: 'outputs/marketing-shots/filter-qualification-open.png' });
// 勾选上市企业，验证地图企业数变化
const before = await page.locator('.map-stage-topbar, .map-stats').first().innerText().catch(() => '');
await page.locator('.map-filter-select-panel .map-filter-option', { hasText: '上市企业' }).click();
await page.waitForTimeout(1500);
const after = await page.evaluate(() => ({
  label: document.querySelector('.map-filter-select-button.is-active span')?.innerText,
  badge: document.querySelector('.map-filter-select-button.is-active .map-filter-select-badge')?.innerText,
  html: document.body.innerText.match(/上市\s*\/?\s*全部|企业总数[^\n]*/g)?.slice(0, 4),
}));
console.log('after:', JSON.stringify(after));
await page.screenshot({ path: 'outputs/marketing-shots/filter-qualification-listed.png' });
await browser.close();
