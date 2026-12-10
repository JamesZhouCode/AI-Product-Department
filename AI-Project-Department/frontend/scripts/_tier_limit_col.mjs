// 验证分层分类客户清单「主动授信」列：表头、逐行额度、分档区间与禁入企业。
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
await page.waitForTimeout(4500);

const readTable = () =>
  page.evaluate(() => {
    const headers = [...document.querySelectorAll('.credit-table thead th')].map((th) =>
      th.innerText.trim(),
    );
    const rows = [...document.querySelectorAll('.credit-table tbody tr')]
      .filter((tr) => !tr.querySelector('.tier-empty-row'))
      .slice(0, 8)
      .map((tr) => {
        const tds = [...tr.querySelectorAll('td')];
        return tds.map((td) => td.innerText.replace(/\n/g, ' ').trim());
      });
    return { headers, rows };
  });

const all = await readTable();
console.log('表头：', JSON.stringify(all.headers));
console.log('前 8 行：', JSON.stringify(all.rows, null, 1));

// 头部筛选：额度应落在 4,000~6,000 万
await page.locator('.credit-filters select').nth(4).selectOption('head');
await page.waitForTimeout(1200);
const headLimits = await page.evaluate(() =>
  [...document.querySelectorAll('.credit-table tbody .tier-limit')]
    .slice(0, 6)
    .map((el) => el.innerText),
);
console.log('头部前 6 家额度：', JSON.stringify(headLimits));
await page.locator('.credit-table-panel').screenshot({
  path: 'outputs/marketing-shots/tier-limit-head.png',
});

// 尾部：应落在 400~600 万
await page.locator('.credit-filters select').nth(4).selectOption('tail');
await page.waitForTimeout(1200);
const tailLimits = await page.evaluate(() =>
  [...document.querySelectorAll('.credit-table tbody .tier-limit')]
    .slice(0, 6)
    .map((el) => el.innerText),
);
console.log('尾部前 6 家额度：', JSON.stringify(tailLimits));

// 禁入档：额度应为 0 万元且红字
await page.locator('.credit-filters select').nth(4).selectOption('veto');
await page.waitForTimeout(1200);
const vetoRows = await page.evaluate(() =>
  [...document.querySelectorAll('.credit-table tbody tr')]
    .slice(0, 4)
    .map((tr) => {
      const limit = tr.querySelector('.tier-limit');
      return {
        row: [...tr.querySelectorAll('td')].map((td) => td.innerText.trim()).slice(0, 9),
        limitText: limit?.innerText,
        color: limit ? getComputedStyle(limit).color : '',
      };
    }),
);
console.log('禁入：', JSON.stringify(vetoRows, null, 1));

await page.screenshot({ path: 'outputs/marketing-shots/tier-limit-table.png' });
console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
