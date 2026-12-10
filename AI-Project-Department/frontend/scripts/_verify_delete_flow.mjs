// 步骤二：删除上传的测试表，确认页面数据同步消失。
import { chromium } from 'playwright-core';

const TARGET = process.env.TARGET_FILE || '__TEST_删除验证.xlsx';
const KEYWORD = '测试删除验证公司甲';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1000);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(600);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(4500);

const totalOf = () =>
  page.evaluate(() => {
    const text = document.body.innerText.replace(/\s+/g, ' ');
    const match = text.match(/企业总数[^0-9]{0,6}([\d,]+)/);
    return match ? match[1] : 'n/a';
  });

const searchFor = async (keyword) => {
  const input = page.locator('input[placeholder*="搜索企业名称"]').first();
  if (!(await input.count())) return -1;
  await input.fill(keyword);
  await page.waitForTimeout(1800);
  const hits = await page.evaluate(
    (word) =>
      [...document.querySelectorAll('.credit-table tbody tr')].filter((tr) =>
        (tr.innerText || '').includes(word),
      ).length,
    keyword,
  );
  await input.fill('');
  await page.waitForTimeout(1000);
  return hits;
};

console.log('删除前企业总数：', await totalOf());
console.log('删除前能搜到测试企业：', (await searchFor(KEYWORD)) > 0);

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(500);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(2500);

await page.waitForFunction(
  () => document.querySelectorAll('[data-testid="admin-file-row"]').length > 0,
  { timeout: 60000 },
);
await page.waitForTimeout(1500);
const rowIndex = await page.evaluate((name) => {
  const rows = [...document.querySelectorAll('[data-testid="admin-file-row"]')];
  return rows.findIndex((li) => (li.textContent || '').includes(name));
}, TARGET);
console.log('目标文件行索引：', rowIndex);
if (rowIndex < 0) {
  console.log('⚠️ 未找到目标文件，终止删除以避免误删其它表');
  await browser.close();
  process.exit(0);
}
const row = page.locator('[data-testid="admin-file-row"]').nth(rowIndex);
await row.locator('[data-testid="admin-file-delete"]').click();
await page.waitForTimeout(300);
await row.locator('[data-testid="admin-file-delete-confirm"]').click();
await page.waitForTimeout(5000);

const msg = await page.evaluate(() => {
  const text = document.body.innerText.replace(/\s+/g, ' ');
  const index = text.indexOf('已删除');
  return index >= 0 ? text.slice(index, index + 200) : '';
});
console.log('删除提示：', msg);

const rowsAfter = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
    li.querySelector('b')?.innerText.trim(),
  ),
);
console.log('删除后文件数：', rowsAfter.length, '｜清单仍含目标：', rowsAfter.includes(TARGET));

await page.getByLabel('关闭管理面板').click();
await page.waitForTimeout(7000);
await page.getByText('分层分类', { exact: true }).first().click();
await page.waitForTimeout(3500);
console.log('删除后企业总数：', await totalOf());
console.log('删除后能搜到测试企业：', (await searchFor(KEYWORD)) > 0);
await page.screenshot({ path: 'outputs/marketing-shots/delete-sync-after.png' });
console.log('errors:', errors.slice(0, 3));
await browser.close();
