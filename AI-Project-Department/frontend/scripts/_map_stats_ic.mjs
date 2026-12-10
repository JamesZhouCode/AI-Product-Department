import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1800);
await page.locator('button, a', { hasText: '地图' }).first().click();
await page.waitForTimeout(4000);

const readStats = () =>
  page.evaluate(() => {
    const card = document.querySelector('.map-stats-card');
    if (!card) return null;
    return {
      total: card.querySelector('.map-stats-total .stat b')?.innerText,
      tiers: [...card.querySelectorAll('.tier')].map((el) => el.innerText.replace(/\n/g, '=')),
      lead: card.querySelector('.map-stats-lead .stat b')?.innerText,
      bid: card.querySelector('.map-stats-lead .lead-source b')?.innerText,
      stages: [...card.querySelectorAll('.stat.stage')].map((el) => el.innerText.replace(/\n/g, '=')),
      note: card.querySelector('.marketing-stats-note')?.innerText || '',
    };
  });

console.log('储能：', JSON.stringify(await readStats()));

for (const [label, name] of [['集成电路', 'integrated-circuit'], ['算力产业', 'compute']]) {
  await page.locator('select[aria-label="当前产业链"]').selectOption({ label });
  await page.waitForTimeout(5000);
  const stats = await readStats();
  console.log(`${label}：`, JSON.stringify(stats));
  await page.locator('.left-rail').screenshot({ path: `outputs/marketing-shots/map-stats-${name}.png` });
}

await browser.close();
