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

const openPanel = async (label) => {
  const btn = page.locator('.map-filter-select-button', { hasText: label });
  await btn.click();
  await page.waitForTimeout(500);
  return page.locator('.map-filter-select-panel', { hasText: label }).first();
};

for (const [label, name] of [['储能产业', 'storage'], ['集成电路', 'ic']]) {
  await page.locator('select[aria-label="当前产业链"]').selectOption({ label });
  await page.waitForTimeout(2000);
  await page
    .waitForFunction(() => document.querySelector('.map-stats-total .stat b')?.innerText !== '—', {
      timeout: 60000,
    })
    .catch(() => {});
  const panel = await openPanel('营销契机');
  console.log(`${label}：`, (await panel.innerText()).replace(/\n+/g, ' | '));
  const disabled = await panel
    .locator('.map-filter-option.is-disabled')
    .allInnerTexts();
  console.log('  置灰项：', disabled.map((t) => t.replace(/\n+/g, '=')).join(' , ') || '(无)');
  await panel.screenshot({ path: `outputs/marketing-shots/opportunity-bidding-${name}.png` });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
