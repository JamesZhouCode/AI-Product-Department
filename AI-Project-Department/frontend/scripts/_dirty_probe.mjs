import { chromium } from 'playwright-core';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text().slice(0, 400));
});
page.on('pageerror', (err) => errors.push(`PAGEERROR ${String(err).slice(0, 400)}`));

const snapshot = async (label) => {
  const state = await page.evaluate(() => ({
    root: document.getElementById('root')?.children.length ?? -1,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
    empty: (document.body.innerText || '').trim().length < 80,
  }));
  console.log(`[${label}] root=${state.root} empty=${state.empty} 文本=${state.text}`);
};

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(2500);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(8000);
await snapshot('地图页');

for (const tab of ['分层分类', '客户清单', '重大项目', '营销契机']) {
  const hit = await page.getByText(tab, { exact: false }).first().click({ timeout: 4000 }).then(() => true).catch(() => false);
  if (!hit) {
    console.log(`[${tab}] 未找到入口`);
    continue;
  }
  await page.waitForTimeout(5000);
  await snapshot(tab);
}

// 尝试点第一个企业打开详情卡
const clicked = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('tbody tr, .tier-row, [data-testid*="company"]')];
  if (!rows.length) return false;
  rows[0].click();
  return true;
});
await page.waitForTimeout(3000);
console.log('点击企业行:', clicked);
await snapshot('企业详情');

console.log('错误数:', errors.length);
errors.slice(0, 10).forEach((e, i) => console.log(`  *[${i}] ${e}`));
await page.screenshot({ path: 'outputs/marketing-shots/dirty-tabs.png', fullPage: false });
await browser.close();
