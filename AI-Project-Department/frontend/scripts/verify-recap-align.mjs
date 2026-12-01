// 验证内容小结整体左对齐。
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) await enter.click();
await page.waitForTimeout(1200);
const nav = page.locator('button, a', { hasText: '政策与报告' }).first();
if (await nav.count()) await nav.click();
await page.waitForTimeout(1000);
const weekly = page.locator('button, a', { hasText: '每周汇报' }).first();
if (await weekly.count()) await weekly.click();
await page.waitForTimeout(1000);
await page.locator('select').first().selectOption({ label: '储能产业' }).catch(() => {});
await page.waitForTimeout(3500);

const result = await page.evaluate(() => {
  const recaps = [...document.querySelectorAll('.dimension-recap')];
  return {
    count: recaps.length,
    bodyAligns: [...new Set(recaps.map((r) => getComputedStyle(r).textAlign))],
    labelAligns: [...new Set(recaps.map((r) => getComputedStyle(r.querySelector('span')).textAlign))],
    sample: recaps[0]?.textContent?.slice(0, 30),
  };
});
console.log(JSON.stringify(result), 'pageErrors:', errors.length);
await browser.close();
