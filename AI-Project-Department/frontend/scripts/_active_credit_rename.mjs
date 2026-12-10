// 验证「建议授信额度」全量更名为「主动授信」：客户清单表头、规则说明弹窗、页面残留检查。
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

const headers = await page.evaluate(() =>
  [...document.querySelectorAll('.credit-table thead th')].map((th) => th.innerText.trim()),
);
console.log('表头：', JSON.stringify(headers));

const residual = await page.evaluate(() => {
  const text = document.body.innerText;
  const hits = [];
  for (const word of ['建议授信', '建议额度']) {
    let index = text.indexOf(word);
    while (index !== -1) {
      hits.push(text.slice(Math.max(0, index - 30), index + 30).replace(/\n/g, ' '));
      index = text.indexOf(word, index + 1);
    }
  }
  return hits;
});
console.log('页面残留「建议授信 / 建议额度」：', residual.length ? residual : '无');

// 主动授信表头元素截图
await page.locator('.credit-table-panel').screenshot({
  path: 'outputs/marketing-shots/active-credit-table.png',
});

// 规则说明弹窗
const rulesButton = page.locator('.credit-rules-button').first();
if (await rulesButton.count()) {
  await rulesButton.click();
  await page.waitForTimeout(900);
  const modalText = await page.evaluate(() => document.body.innerText);
  console.log('弹窗打开后全文含「建议授信/建议额度」：', /建议授信|建议额度/.test(modalText));
  console.log('弹窗打开后全文含「主动授信」：', modalText.includes('主动授信'));
  const disclaimer = await page.evaluate(() => {
    const node = [...document.querySelectorAll('p')].find(
      (p) => p.className.includes('disclaimer') || p.innerText.includes('不构成授信结论'),
    );
    return node ? node.innerText.trim() : '';
  });
  console.log('免责声明：', disclaimer);
  await page.screenshot({ path: 'outputs/marketing-shots/active-credit-rules.png' });
} else {
  console.log('未找到规则说明按钮');
}

console.log('errors:', errors.length ? errors.slice(0, 3) : 'none');
await browser.close();
