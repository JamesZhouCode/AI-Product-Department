// 从已抓取的本地 HTML 抽正文 → PDF。用于 playwright 抓不到但 curl 能拿到的页面（如 ndrc ext.html）。
// 用法: node html2pdf.mjs <htmlPath> <out.pdf> <title> <sourceUrl>
import { chromium } from 'file:///D:/mycode/ai/AI-Product-Department/AI-Project-Department/frontend/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const [htmlPath, outArg, titleArg, urlArg] = process.argv.slice(2);
const out = path.resolve(outArg);
const html = fs.readFileSync(htmlPath, 'utf8');
const NOISE = /^\s*(function|var |let |const |if\s*\(|document\.|window\.|goSearch|个人中心|网站地图|设为首页|添加收藏|无障碍|返回顶部|上一篇|下一篇|分享到|打印本页|关闭窗口|字体：|【字体|首页|登录|注册)/i;

const browser = await chromium.launch({ executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless:true, args:['--no-sandbox'] });
const page = await browser.newPage();
try {
  await page.setContent(html, { waitUntil: 'load' });
  const lines = await page.evaluate((sels) => {
    const clean = (el) => {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('script,style,nav,header,footer,form,iframe').forEach(n => n.remove());
      // 直接按 innerText 换行切分，比遍历子节点稳
      return (clone.innerText || '').split('\n').map(s => s.trim()).filter(s => s.length >= 8);
    };
    let best = [];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const ls = clean(el).filter(l => /[\u4e00-\u9fa5]/.test(l));
      if (ls.join('').length > best.join('').length) best = ls;
    }
    return best;
  }, ['.detailbg','.detail','#UCAP-CONTENT','.pages_content','.TRS_Editor','#detailContent','.article-content','article','body']);

  const cleanLines = lines.filter(l => !NOISE.test(l) && /[\u4e00-\u9fa5]/.test(l));
  const text = cleanLines.join('\n');
  if (text.length < 300) throw new Error(`正文过短(${text.length}字)`);
  const esc = (s) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const printHtml = `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:A4;margin:20mm 18mm} body{font-family:"Microsoft YaHei",SimSun,serif;font-size:10.5pt;line-height:1.8;color:#111}
h1{font-size:17pt;text-align:center;margin:0 0 14pt;line-height:1.5} p{margin:0 0 7pt;text-indent:2em;word-break:break-all}
.note{font-size:8.5pt;color:#666;text-indent:0;border-top:1px solid #ccc;padding-top:8pt;margin-top:16pt}
</style></head><body><h1>${esc(titleArg)}</h1>${cleanLines.map(l=>`<p>${esc(l)}</p>`).join('')}
<p class="note">来源：${esc(urlArg)}　转存日期：2026-12-03　原件为官网网页正文，本PDF为正文归档，内容以官方发布为准。</p></body></html>`;
  await page.setContent(printHtml, { waitUntil:'load' });
  const tmp = path.join(os.tmpdir(), `h2p_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
  await page.pdf({ path: tmp, format:'A4', printBackground:true });
  fs.mkdirSync(path.dirname(out), { recursive:true });
  fs.renameSync(tmp, out);
  console.log(JSON.stringify({ ok:true, out, chars:text.length, lines:cleanLines.length, size:fs.statSync(out).size }));
} catch (e) {
  console.error(JSON.stringify({ ok:false, error:String(e.message||e) }));
  process.exitCode = 1;
} finally { await browser.close(); }
