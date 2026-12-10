import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1200);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(600);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(4000);

const readStats = () =>
  page.evaluate(() => ({
    kpis: [...document.querySelectorAll('.credit-kpis .credit-kpi')].map((node) =>
      node.innerText.replace(/\n/g, ' | '),
    ),
    chips: [...document.querySelectorAll('.tier-chip')].map((node) =>
      node.innerText.replace(/\n/g, ' '),
    ),
    page: document.querySelector('.credit-pagination .muted')?.innerText || '',
    dimBars: document.querySelectorAll('.tier-dim-bars').length,
    headers: [...document.querySelectorAll('.credit-table thead th')].map((th) => th.innerText),
    filterOptions: [...document.querySelectorAll('.credit-filters select')].map((select) =>
      select.selectedOptions[0]?.textContent,
    ),
  }));

console.log('全量：', JSON.stringify(await readStats(), null, 2));

const regionSelect = page.locator('.credit-filters select').nth(2);
const regionValue = await regionSelect.locator('option').nth(1).getAttribute('value');
await regionSelect.selectOption(regionValue);
await page.waitForTimeout(900);
console.log(`地区筛选 ${regionValue}：`, JSON.stringify(await readStats(), null, 2));

await page.locator('.credit-filters select').nth(4).selectOption('head');
await page.waitForTimeout(900);
console.log('叠加头部筛选：', JSON.stringify(await readStats(), null, 2));
await page.screenshot({ path: 'outputs/marketing-shots/tier-filter-stats.png' });

console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
