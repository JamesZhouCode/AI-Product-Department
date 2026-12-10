import { chromium } from 'playwright-core';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1512, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url().slice(0, 120)));

await page.goto('http://127.0.0.1:5173', { waitUntil: 'networkidle', timeout: 60000 });
await page.waitForTimeout(3000);
console.log('body:', (await page.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n+/g, ' | '));
console.log('testids:', await page.evaluate(() => [...document.querySelectorAll('[data-testid]')].map((e) => e.dataset.testid).slice(0, 20)));
await page.screenshot({ path: 'outputs/marketing-shots/probe-home.png' });
console.log('errors:', errors.slice(0, 5));
await browser.close();
