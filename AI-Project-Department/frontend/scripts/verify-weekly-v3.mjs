// 验证每周汇报三处改动：统计卡只留两张、本周总结标签去除、舆情企业板块存在。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

mkdirSync('outputs/marketing-shots', { recursive: true });

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

const enter = page.locator('[data-testid="hub-rail-industry"]').first();
if (await enter.count()) {
  await enter.click();
  await page.waitForTimeout(1200);
}
const nav = page.locator('button, a', { hasText: '政策与报告' }).first();
if (await nav.count()) {
  await nav.click();
  await page.waitForTimeout(1000);
}
const weekly = page.locator('button, a', { hasText: '每周汇报' }).first();
if (await weekly.count()) {
  await weekly.click();
  await page.waitForTimeout(1000);
}
await page.locator('select').first().selectOption({ label: '储能产业' }).catch(() => {});
await page.waitForTimeout(3500);

const result = await page.evaluate(() => {
  const text = document.body.innerText;
  const statLabels = [...document.querySelectorAll('.report-stat > span')].map((el) => el.textContent.trim());
  const chipCount = document.querySelectorAll('.company-chip').length;
  const companiesLabel = [...document.querySelectorAll('.signal-block-label')].some((el) =>
    el.textContent.includes('舆情涉及产业链上的企业'),
  );
  return {
    statLabels,
    chipCount,
    companiesLabel,
    hasSummaryLabel: text.includes('本周总结'),
    hasLevel2: statLabels.some((label) => label.includes('二级环节')),
    hasPool: statLabels.some((label) => label.includes('非上市在链')),
    hasExternal: statLabels.some((label) => label.includes('链外点名主体')),
    hasRelations: statLabels.some((label) => label.includes('企业关系')),
  };
});

await page.screenshot({ path: 'outputs/marketing-shots/14-weekly-report-v3.png', fullPage: false });
const brief = await page.locator('.report-readout').boundingBox();
if (brief) {
  await page.screenshot({
    path: 'outputs/marketing-shots/14b-readout-v3.png',
    clip: { x: 0, y: Math.max(0, brief.y - 60), width: 1720, height: Math.min(900, brief.height + 120) },
  });
}

console.log(JSON.stringify({ ...result, errors }, null, 2));
await browser.close();
