// 验证储能 / 算力 / 集成电路三行业周报维度一致：均为储能那 8 个维度。
import { chromium } from 'playwright-core';

const EXPECTED = ['政策机制', '招投标', '安全风险', '价格成本', '出海海外', '产能项目', '企业动态', '技术产品'];
const INDUSTRIES = ['储能产业', '算力产业', '集成电路'];

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1720, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error).slice(0, 160)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
{
  const el = page.locator('[data-testid="hub-rail-industry"]').first();
  if (await el.count()) { await el.click(); await page.waitForTimeout(900); }
}
for (const t of ['政策与报告', '每周汇报']) {
  const el = page.locator('button, a', { hasText: t }).first();
  if (await el.count()) { await el.click(); await page.waitForTimeout(900); }
}

const results = [];
for (const industry of INDUSTRIES) {
  await page.locator('select').first().selectOption({ label: industry }).catch(() => {});
  await page.waitForTimeout(industry === '储能产业' ? 3000 : 3800);
  const info = await page.evaluate(() => {
    const titles = [...document.querySelectorAll('.dimension-head > b')].map((el) => el.textContent.trim());
    const text = document.body.innerText;
    return {
      titles,
      recapCount: document.querySelectorAll('.dimension-recap').length,
      newsCount: document.querySelectorAll('.dimension-news a, .dimension-news .news-item').length,
      hasChips: document.querySelectorAll('.company-chip').length,
      hasSentimentFallback: text.includes('暂无舆情库') || text.includes('暂无舆情'),
      hasThemeOnly: titles.some((t) => t.includes('环节与梯队') || t.includes('技术与产品信号')),
    };
  });
  const match = JSON.stringify(info.titles) === JSON.stringify(EXPECTED);
  results.push({ industry, match, ...info });
}

console.log(JSON.stringify({ expected: EXPECTED, results, errors }, null, 2));
await browser.close();
