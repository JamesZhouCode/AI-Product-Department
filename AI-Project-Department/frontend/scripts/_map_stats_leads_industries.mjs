import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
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
      lead: card.querySelector('.lead-head b')?.innerText,
      sources: [...card.querySelectorAll('.lead-sources .source')].map((el) =>
        el.innerText.replace(/\n/g, '='),
      ),
      overflow: card.scrollWidth > card.clientWidth + 1,
    };
  });

for (const [label, name] of [['算力产业', 'compute'], ['集成电路', 'ic'], ['储能产业', 'storage']]) {
  await page.locator('select[aria-label="当前产业链"]').selectOption({ label });
  await page.waitForTimeout(3000);
  await page
    .waitForFunction(
      () => document.querySelector('.map-stats-total .stat b')?.innerText !== '—',
      { timeout: 60000 },
    )
    .catch(() => console.log(label, '等待超时'));
  console.log(`${label}：`, JSON.stringify(await read()));
  await page.locator('.left-rail').screenshot({ path: `outputs/marketing-shots/map-stats-leads-rail-${name}.png` });
}
await browser.close();
