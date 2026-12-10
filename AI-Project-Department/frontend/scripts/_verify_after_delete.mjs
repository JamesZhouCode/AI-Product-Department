// 只读检查：删除后页面企业总数 / 关系数是否与后端一致。
import { chromium } from 'playwright-core';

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
await page.waitForTimeout(5000);

const stats = await page.evaluate(() => {
  const text = document.body.innerText.replace(/\s+/g, ' ');
  const pick = (label) => {
    const match = text.match(new RegExp(label + '[^0-9]{0,8}([\\d,]+)'));
    return match ? match[1] : 'n/a';
  };
  return {
    企业总数: pick('企业总数'),
    头部: pick('头部'),
    腰部: pick('腰部'),
    尾部: pick('尾部'),
  };
});
console.log('页面统计：', JSON.stringify(stats));

const input = page.locator('input[placeholder*="搜索企业名称"]').first();
await input.fill('测试删除验证公司甲');
await page.waitForTimeout(2000);
const hits = await page.evaluate(() =>
  [...document.querySelectorAll('.credit-table tbody tr')].filter((tr) =>
    (tr.textContent || '').includes('测试删除验证公司甲'),
  ).length,
);
console.log('搜索测试企业命中行数：', hits);
await input.fill('');
await page.waitForTimeout(1500);

await page.screenshot({ path: 'outputs/marketing-shots/delete-verified.png' });
console.log('errors:', errors.slice(0, 3));
await browser.close();
