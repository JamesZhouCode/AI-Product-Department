import { chromium } from 'playwright-core';
const BASE = 'http://127.0.0.1:5174';
const b = await chromium.launch({ headless: true, channel: 'msedge' });
const p = await b.newPage({ viewport: { width: 1720, height: 960 } });
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0,120)));
await p.goto(BASE, { waitUntil: 'networkidle' });
await p.waitForTimeout(600);
const clk = async (t, w = 600) => {
  const el = p.locator('button, a, [role="tab"]', { hasText: t }).first();
  if (await el.count()) { await el.click(); await p.waitForTimeout(w); }
};
await clk('产业链', 900);
await clk('政策与报告', 700);
await clk('政策分析', 700);

for (const [ind, kw] of [
  ['储能产业', '配建储能高质量发展'],
  ['算力产业', '促进数据和人工智能产业高质量发展'],
  ['集成电路', '新一代信息技术产业高质量发展'],
]) {
  await p.locator('select').first().selectOption({ label: ind }).catch(() => {});
  await p.waitForTimeout(600);
  const body = await p.locator('body').innerText();
  const hit = body.includes(kw.slice(0, 8));
  console.log(`${ind} | 卡片命中: ${hit ? 'PASS' : 'FAIL'}`);
}

for (const f of [
  '储能_l5_鲁能源2026-配建储能通知.pdf',
  '算力_C27_内蒙古数据和人工智能若干政策.pdf',
  '集成电路_I20_鲁工信电子2026-211号.pdf',
]) {
  const resp = await p.request.get(`${BASE}/policies/${encodeURIComponent(f)}`);
  const buf = await resp.body();
  console.log(`${f.slice(0,18)} | PDF: ${resp.ok() && buf.slice(0,5).toString() === '%PDF-' ? 'PASS' : 'FAIL'}`);
}
console.log('pageerrors:', errs.length ? errs.join(' | ') : 'none');
await b.close();
