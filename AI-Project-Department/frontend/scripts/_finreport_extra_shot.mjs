import { chromium } from 'playwright-core';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 }, deviceScaleFactor: 2 });
await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.locator('[data-testid="hub-rail-industry"]').click();
await page.waitForTimeout(1500);
await page.getByText('智能决策', { exact: true }).first().click();
await page.waitForTimeout(700);
await page.getByText('财报分析', { exact: true }).first().click();
await page.waitForTimeout(6000);
await page.locator('.cl-roster-row').first().click();
await page.waitForTimeout(2500);
const ben = page.getByRole('button', { name: '本部（母公司）' }).first();
await ben.click({ timeout: 5000 }).catch((e) => console.log('本部 click fail'));
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/finreport-parent-tab.png' });
const t = await page.locator('.cl-sheet-container').innerText();
console.log('parent tab text:', t.slice(0, 160).replace(/\n/g, ' | '));
// 回到合并
await page.getByRole('button', { name: '合并报表' }).first().click().catch(() => {});
await page.waitForTimeout(1200);
// 回到总览再勾选对比
await page.getByText(/产业链总览/).first().click().catch(() => {});
await page.waitForTimeout(1800);
// 打开对比弹窗（勾选两家后）
await page.locator('.cl-roster-row').nth(1).locator('input[type=checkbox]').check({ force: true }).catch(() => console.log('no checkbox row0'));
await page.locator('.cl-roster-row').nth(2).locator('input[type=checkbox]').check({ force: true }).catch(() => {});
await page.waitForTimeout(600);
const cmp = page.getByRole('button', { name: /对比/ }).first();
await cmp.click({ timeout: 4000 }).catch((e) => console.log('compare click fail'));
await page.waitForTimeout(1500);
await page.screenshot({ path: 'outputs/marketing-shots/finreport-compare.png' });
console.log('body has 对比结果?', (await page.locator('body').innerText()).includes('对比'));
await browser.close();
