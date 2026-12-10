// 单看算力产业：资本市场数字与营销契机下拉拆项是否对得上（等待数据完全落地）。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4000);
await page.locator('select[aria-label="当前产业链"]').selectOption({ label: '算力产业' });

const read = () =>
  page.evaluate(() => {
    const card = document.querySelector('.map-stats-card');
    if (!card) return null;
    return {
      total: card.querySelector('.map-stats-total .stat b')?.innerText,
      sources: [...card.querySelectorAll('.lead-sources .source')].map((el) =>
        el.innerText.replace(/\n/g, '='),
      ),
      capital: card.querySelector('.map-stats-capital')?.innerText.replace(/\n/g, '='),
      title: card.querySelector('.map-stats-capital')?.getAttribute('title'),
    };
  });

for (let i = 0; i < 12; i += 1) {
  await page.waitForTimeout(3000);
  const stats = await read();
  console.log(`第 ${i + 1} 次：`, JSON.stringify(stats));
  if (stats && stats.total && stats.total !== '—') break;
}
await page.locator('.map-stats-card').screenshot({ path: 'outputs/marketing-shots/map-stats-capital-compute.png' });

await page.locator('.map-filter-select-button', { hasText: '营销契机' }).click();
await page.waitForTimeout(700);
const panel = page.locator('.map-filter-select-panel', { hasText: '营销契机' }).first();
console.log('下拉：', (await panel.innerText()).replace(/\n+/g, ' | '));
await page.locator('.left-rail').screenshot({ path: 'outputs/marketing-shots/map-capital-rail-compute.png' });
console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
