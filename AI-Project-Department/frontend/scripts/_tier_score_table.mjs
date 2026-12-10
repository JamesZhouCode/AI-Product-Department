import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(800);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(4500);

const readRow = () =>
  page.evaluate(() => {
    const row = [...document.querySelectorAll('.credit-table tbody tr')].find((tr) =>
      tr.innerText.includes('思源电气股份'),
    );
    return row ? row.innerText.replace(/\n/g, ' | ') : null;
  });
console.log('思源电气（全量）：', await readRow());
await page.screenshot({ path: 'outputs/marketing-shots/tier-score-table.png' });

// 用搜索框定位到该行再打开抽屉
const search = page.getByPlaceholder('搜索企业名称 / 证券简称');
if (await search.count()) {
  await search.fill('思源电气');
  await page.waitForTimeout(1200);
  console.log('思源电气（搜索后）：', await readRow());
  const row = page.locator('.credit-table tbody tr', { hasText: '思源电气股份' }).first();
  if (await row.count()) {
    await row.click();
    await page.waitForTimeout(1000);
    const drawer = page.locator('.tier-drawer');
    console.log('抽屉总分区：', (await drawer.locator('.tier-drawer-score').innerText()).replace(/\n/g, ' | '));
    const dims = await drawer.locator('.tier-dim-list li').allInnerTexts();
    console.log('七维明细：', dims.map((t) => t.replace(/\n/g, '=')).join(' ; '));
    await drawer.screenshot({ path: 'outputs/marketing-shots/tier-score-drawer.png' });
  }
}
console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
