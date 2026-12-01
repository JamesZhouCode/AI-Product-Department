// 验证所有行业每周汇报统一为储能版式：统计卡、主题分布、企业胶囊、维度版块、更多按钮。
import { chromium } from 'playwright-core';

const INDUSTRIES = ['储能产业', '算力产业', '集成电路', '生物医药', '电力装备（含储能）', '人工智能'];

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(`${String(error).slice(0, 120)}`));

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

const results = [];
for (const industry of INDUSTRIES) {
  await page.locator('select').first().selectOption({ label: industry }).catch(() => {});
  await page.waitForTimeout(industry === '储能产业' ? 3500 : 4000);
  const info = await page.evaluate(() => {
    const text = document.body.innerText;
    const statLabels = [...document.querySelectorAll('.report-stat > span')].map((el) =>
      el.textContent.trim(),
    );
    const heading = document.querySelector('.report-title-row h1')?.textContent.trim();
    return {
      heading,
      statLabels,
      hasThemeBars: document.querySelectorAll('.theme-row').length,
      hasChips: document.querySelectorAll('.company-chip').length,
      dimensionTitles: [...document.querySelectorAll('.dimension-head > b')].map((el) =>
        el.textContent.trim(),
      ),
      recapCount: document.querySelectorAll('.dimension-recap').length,
      moreCount: [...document.querySelectorAll('.more-btn')].filter((el) => el.offsetParent).length,
      hasOldModules: ['链上可以挖掘的信息', 'NEXT MOVES', 'CHAIN SCAN', 'COMPANY WATCH'].some((key) =>
        text.includes(key),
      ),
    };
  });
  results.push({ industry, ...info });
  if (industry === '算力产业' || industry === '生物医药') {
    await page.screenshot({
      path: `outputs/marketing-shots/22-${industry === '算力产业' ? 'compute' : 'biomed'}-layout.png`,
      fullPage: false,
    });
  }
}

console.log(JSON.stringify({ results, errors }, null, 2));
await browser.close();
