// 验证算力产业「营销契机 → 招投标」下拉数量、筛选联动与企业详情展示。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4500);
await page.locator('select[aria-label="当前产业链"]').selectOption({ label: '算力产业' });
await page.waitForTimeout(5600);

const readStats = () =>
  page.evaluate(() => {
    const card = document.querySelector('.map-stats-card');
    return card
      ? {
          total: card.querySelector('.map-stats-total .stat b')?.innerText,
          lead: `${card.querySelector('.lead-head span')?.innerText}=${card.querySelector('.lead-head b')?.innerText}`,
          sources: [...card.querySelectorAll('.lead-sources .source')].map((el) =>
            el.innerText.replace(/\n/g, '='),
          ),
        }
      : null;
  });

console.log('算力（未筛选）：', JSON.stringify(await readStats()));

const opp = page.locator('.map-filter-select-button', { hasText: '营销契机' });
await opp.click();
await page.waitForTimeout(600);
const panel = page.locator('.map-filter-select-panel', { hasText: '营销契机' }).first();
console.log('营销契机下拉：', (await panel.innerText()).replace(/\n+/g, ' | '));

const bidOption = panel.locator('.map-filter-option', { hasText: '招投标' }).first();
console.log(
  '招投标选项：count=',
  await bidOption.locator('.map-filter-option-count').innerText(),
  'disabled=',
  await bidOption.locator('input').isDisabled(),
);
await bidOption.click();
await page.waitForTimeout(2200);
// 清空搜索框，避免搜索条件叠加导致统计只剩 2 家
await page.getByPlaceholder('搜索企业、环节、技术').fill('');
await page.waitForTimeout(1800);
console.log('勾选招投标后：', JSON.stringify(await readStats()));
console.log(
  '筛选条：',
  (await page.locator('.map-tag-filter-bar').innerText()).replace(/\n+/g, ' | '),
);
await panel.screenshot({ path: 'outputs/marketing-shots/opportunity-bidding-compute.png' });
await page.screenshot({ path: 'outputs/marketing-shots/opportunity-bidding-compute-map.png' });

// 地图飞到中兴通讯坐标并点击企业点，验证详情卡的招投标区块
await page.evaluate(() => {
  window.__industryMap?.jumpTo({ center: [113.949136, 22.538068], zoom: 13 });
});
await page.waitForTimeout(2000);
const point = await page.evaluate(() => {
  const map = window.__industryMap;
  if (!map) return null;
  const p = map.project([113.949136, 22.538068]);
  return { x: p.x, y: p.y };
});
if (point) {
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(2200);
  const bidding = page.locator('[data-testid="company-bidding"]');
  if (await bidding.count()) {
    console.log('详情卡招投标：', (await bidding.innerText()).replace(/\n+/g, ' | ').slice(0, 500));
    await bidding.screenshot({ path: 'outputs/marketing-shots/company-bidding-compute.png' });
  } else {
    console.log('点击坐标后未打开招投标详情（可能点到聚合点或空白）');
  }
}

await page.screenshot({ path: 'outputs/marketing-shots/opportunity-bidding-compute-page.png' });
console.log('errors:', errors.length ? errors.slice(0, 5) : 'none');
await browser.close();
