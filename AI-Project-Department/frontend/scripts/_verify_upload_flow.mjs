// 步骤一：通过数据管理面板上传测试表，确认数据进入页面与后端。
import { chromium } from 'playwright-core';

const FILE = process.env.TEST_XLSX || '__TEST_删除验证.xlsx';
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
console.log('上传前企业总数：', await totalOf());

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(500);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(2500);

await page.locator('[data-testid="admin-excel-file"]').setInputFiles(FILE);
console.log('已提交文件，等待解析…');
await page.waitForFunction(
  () => document.querySelectorAll('[data-testid="admin-file-row"]').length >= 10,
  { timeout: 240000 },
);
await page.waitForTimeout(3000);

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
    li.querySelector('b')?.innerText.trim(),
  ),
);
console.log('文件清单（' + rows.length + '）：', JSON.stringify(rows));

const message = await page.evaluate(() => {
  const text = document.body.innerText.replace(/\s+/g, ' ');
  const index = text.indexOf('已识别');
  return index >= 0 ? text.slice(index, index + 200) : text.slice(0, 160);
});
console.log('导入提示：', message);
await page.screenshot({ path: 'outputs/marketing-shots/upload-check.png' });

await page.keyboard.press('Escape');
await page.waitForTimeout(6000);
console.log('上传后企业总数：', await totalOf());
const found = await page.evaluate(() => document.body.innerText.includes('测试删除验证公司甲'));
console.log('页面出现测试企业：', found);
console.log('errors:', errors.slice(0, 3));
await browser.close();
