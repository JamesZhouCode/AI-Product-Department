// 端到端验证：删除上传文件后，页面数据与后端数据库同步清除。
import { chromium } from 'playwright-core';

const TARGET = process.env.TARGET_FILE || '__TEST_删除验证.xlsx';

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

const readTotal = () =>
  page.evaluate(() => {
    const text = document.body.innerText.replace(/\s+/g, ' ');
    const index = text.indexOf('企业总数');
    return index >= 0 ? text.slice(index, index + 80) : text.slice(0, 120);
  });
console.log('删除前统计卡：', await readTotal());

await page.locator('[data-testid="admin-entry"]').click();
await page.waitForTimeout(600);
await page.locator('[data-testid="admin-password"]').fill('112358');
await page.locator('[data-testid="admin-unlock"]').click();
await page.waitForTimeout(2500);

const rows = await page.evaluate(() =>
  [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
    li.querySelector('b')?.innerText.trim(),
  ),
);
console.log('文件清单（' + rows.length + '）：', JSON.stringify(rows));

const target = page.locator('[data-testid="admin-file-row"]').filter({ hasText: TARGET });
const count = await target.count();
console.log('目标行命中：', count);
if (!count) {
  console.log('未找到目标文件，跳过删除');
} else {
  await target.first().locator('[data-testid="admin-file-delete"]').click();
  await page.waitForTimeout(300);
  await target.first().locator('[data-testid="admin-file-delete-confirm"]').click();
  await page.waitForTimeout(4000);

  const message = await page.evaluate(() => {
    const node = document.querySelector('.admin-message, .admin-success, [role="status"]');
    const text = document.body.innerText;
    const index = text.indexOf('已删除');
    return node?.innerText || (index >= 0 ? text.slice(index, index + 220) : '');
  });
  console.log('删除提示：', message.replace(/\s+/g, ' ').trim());

  const rowsAfter = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="admin-file-row"]')].map((li) =>
      li.querySelector('b')?.innerText.trim(),
    ),
  );
  console.log('删除后文件数：', rowsAfter.length, '仍含目标：', rowsAfter.includes(TARGET));
}

// 关闭面板，看前台
await page.keyboard.press('Escape');
await page.waitForTimeout(2500);
console.log('删除后统计卡：', await readTotal());
await page.screenshot({ path: 'outputs/marketing-shots/after-delete-check.png' });

const hasGhost = await page.evaluate(() => document.body.innerText.includes('测试'));
console.log('前台仍出现「测试」字样：', hasGhost);
console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
