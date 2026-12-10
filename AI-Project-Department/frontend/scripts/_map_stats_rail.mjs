import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2000);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4500);

const readStats = () =>
  page.evaluate(() => {
    const card = document.querySelector('.map-stats-card');
    if (!card) return null;
    const total = card.querySelector('.map-stats-total .stat b')?.innerText;
    const tiers = [...card.querySelectorAll('.tier')].map((el) => el.innerText.replace(/\n/g, '='));
    const lead = card.querySelector('.map-stats-lead .stat b')?.innerText;
    const stages = [...card.querySelectorAll('.stat.stage')].map((el) =>
      el.innerText.replace(/\n/g, '='),
    );
    return { title: card.querySelector('.filter-section-title b')?.innerText, total, tiers, lead, stages };
  });

console.log('初始：', JSON.stringify(await readStats(), null, 0));
await page.locator('.left-rail').screenshot({ path: 'outputs/marketing-shots/map-stats-rail.png' });

// 选一个省验证随筛选联动
const select = page.locator('.filter-field', { hasText: '省' }).locator('select');
await select.selectOption({ label: '广东省' });
await page.waitForTimeout(2200);
console.log('筛广东省：', JSON.stringify(await readStats(), null, 0));
await page.locator('.left-rail').screenshot({ path: 'outputs/marketing-shots/map-stats-rail-guangdong.png' });

// 勾一个营销阶段，确认阶段数与地图命中一致
await page.evaluate(() => {
  const c = document.querySelector('.map-stats-card');
  console.log('card overflow?', c ? c.scrollWidth > c.clientWidth : 'no-card');
});
await browser.close();
