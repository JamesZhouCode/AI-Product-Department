// 官网网页正文抓取 → 归档 PDF。无原生 PDF 的政策走这条路。
// 用法: node web2pdf.mjs <url> <out.pdf> [title]
// 依赖: frontend/node_modules/playwright-core + 本机 Edge
import { chromium } from 'file:///D:/mycode/ai/AI-Product-Department/AI-Project-Department/frontend/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [url, outArg, titleArg] = process.argv.slice(2);
if (!url || !outArg) { console.error('usage: node web2pdf.mjs <url> <out.pdf> [title]'); process.exit(1); }
const out = path.resolve(outArg);

// 正文容器候选（按站点优先级）
const BODY_SELS = [
  '#UCAP-CONTENT', '.pages_content', '.TRS_Editor', '#detailContent',
  '.article-content', '.article_content', '.content-detail', '.zcwj-content',
  '#zoom', '.zoom', '.custom_content', 'article', '.article-body',
  '.detailbg', '.detail', '.TRS_Ueditor', '#content', '.con', '.text',
];
// 明显不是正文的噪声行
const NOISE = /^\s*(function|var |let |const |if\s*\(|document\.|window\.|window\[|<script|goSearch|个人中心|网站地图|设为首页|添加收藏|无障碍|返回顶部|上一篇|下一篇|分享到|打印本页|关闭窗口|字体：|【字体)/i;

const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true, args: ['--no-sandbox'],
});
const ctx = await browser.newContext({
  ignoreHTTPSErrors: true,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
});
const page = await ctx.newPage();
try {
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 40000 });
  if (!resp || resp.status() >= 400) throw new Error(`HTTP ${resp?.status() || 'no-response'}`);
  await page.waitForTimeout(900);

  const extracted = await page.evaluate((sels) => {
    const clean = (el) => {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('script,style,nav,header,footer,form,iframe').forEach(n => n.remove());
      const lines = [];
      const walk = (node) => {
        if (node.nodeType === 3) return;
        const tag = node.tagName?.toLowerCase();
        if (['p','h1','h2','h3','h4','h5','li','div','section','br'].includes(tag)) {
          if (node.children.length === 0 && tag !== 'div') {
            const t = node.innerText?.trim();
            if (t) lines.push(t);
            return;
          }
        }
        [...node.childNodes].forEach(walk);
      };
      walk(clone);
      return lines;
    };
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const lines = clean(el).filter(l => l.length >= 4);
      if (lines.join('').length > 400) return { title: document.title, lines, sel: s };
    }
    // 兜底：取 body
    return { title: document.title, lines: clean(document.body).filter(l => l.length >= 4), sel: 'body' };
  }, BODY_SELS);

  const lines = extracted.lines.filter(l => !NOISE.test(l));
  const text = lines.join('\n');
  if (text.length < 200) throw new Error(`正文过短(${text.length}字)，容器=${extracted.sel}，可能页面结构未识别`);
  const title = titleArg || extracted.title.replace(/[_|].*$/, '').trim();

  const esc = (s) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:A4;margin:20mm 18mm} body{font-family:"Microsoft YaHei",SimSun,serif;font-size:10.5pt;line-height:1.8;color:#111}
h1{font-size:17pt;text-align:center;margin:0 0 14pt;line-height:1.5} p{margin:0 0 7pt;text-indent:2em;word-break:break-all}
.note{font-size:8.5pt;color:#666;text-indent:0;border-top:1px solid #ccc;padding-top:8pt;margin-top:16pt}
</style></head><body><h1>${esc(title)}</h1>${lines.map(l=>`<p>${esc(l)}</p>`).join('')}
<p class="note">来源：${esc(url)}　转存日期：2026-12-03　原件为官网网页正文，本PDF为正文归档，内容以官方发布为准。</p></body></html>`;
  await page.setContent(html, { waitUntil: 'load' });
  // 原子落盘：先写系统临时目录，再 rename 覆盖，避开沙箱新建文件卡顿
  const tmp = path.join(os.tmpdir(), `w2p_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
  await page.pdf({ path: tmp, format: 'A4', printBackground: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.renameSync(tmp, out);
  console.log(JSON.stringify({ ok:true, out, title, chars:text.length, lines:lines.length, sel:extracted.sel, size:fs.statSync(out).size }));
} catch (e) {
  console.error(JSON.stringify({ ok:false, url, error:String(e.message||e) }));
  process.exitCode = 1;
} finally {
  await browser.close();
}
