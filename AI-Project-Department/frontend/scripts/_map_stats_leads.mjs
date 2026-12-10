// 验证「重大营销线索 = 重大项目 + 招投标」「资本市场 = IPO + 并购重组 + 再融资」
// 在统计卡上的展示与联动，以及营销契机下拉的选项顺序（招投标置顶）。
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
await page.waitForTimeout(4500);

const read = () =>
  page.evaluate(() => {
    const card = document.querySelector('.map-stats-card');
    if (!card) return null;
    return {
      total: card.querySelector('.map-stats-total .stat b')?.innerText,
      tiers: [...card.querySelectorAll('.tier')].map((el) => el.innerText.replace(/\n/g, '=')),
      lead: card.querySelector('.lead-label')?.innerText,
      sources: [...card.querySelectorAll('.lead-sources .source')].map((el) =>
        el.innerText.replace(/\n/g, '='),
      ),
      capital: [...card.querySelectorAll('.map-stats-capital .source')].map((el) =>
        el.innerText.replace(/\n/g, '='),
      ),
      stages: [...card.querySelectorAll('.stat.stage')].map((el) => el.innerText.replace(/\n/g, '=')),
    };
  });

console.log('储能：', JSON.stringify(await read()));
await page.locator('.map-stats-card').screenshot({ path: 'outputs/marketing-shots/map-stats-leads.png' });

// 联动：筛广东省
const select = page.locator('.filter-field', { hasText: '省' }).locator('select');
await select.selectOption({ label: '广东省' });
await page.waitForTimeout(2400);
console.log('广东省：', JSON.stringify(await read()));
await page.locator('.map-stats-card').screenshot({ path: 'outputs/marketing-shots/map-stats-leads-gd.png' });
await select.selectOption({ label: '全部' });
await page.waitForTimeout(2000);

// 其他产业
for (const [label, name] of [['算力产业', 'compute'], ['集成电路', 'ic']]) {
  await page.locator('select[aria-label="当前产业链"]').selectOption({ label });
  await page.waitForTimeout(5200);
  console.log(`${label}：`, JSON.stringify(await read()));
  await page.locator('.map-stats-card').screenshot({ path: `outputs/marketing-shots/map-stats-leads-${name}.png` });
}

// 核对营销契机筛选选项（IPO / 并购重组 / 再融资）
await page.locator('select[aria-label="当前产业链"]').selectOption({ label: '储能产业' });
await page.waitForTimeout(5000);
const opp = page.locator('.map-filter-select-button', { hasText: '营销契机' });
await opp.click();
await page.waitForTimeout(600);
const panel = page.locator('.map-filter-select-panel', { hasText: '营销契机' }).first();
console.log('营销契机下拉：', (await panel.innerText()).replace(/\n+/g, ' | '));
await panel.screenshot({ path: 'outputs/marketing-shots/opportunity-filter-panel.png' });

console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
