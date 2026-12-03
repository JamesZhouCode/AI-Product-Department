// 并发批量下载政策原文：原生PDF走curl -k，网页版走web2pdf.mjs转PDF。
// 用法: node batch_download.mjs <links.json> <outDir> [concurrency]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const exec = promisify(execFile);
const [listPath, outDir, concArg] = process.argv.slice(2);
const CONC = Math.max(1, Number(concArg || 5));
const links = JSON.parse(fs.readFileSync(listPath, 'utf8'));
const PDF_DIR = path.resolve(outDir);
fs.mkdirSync(PDF_DIR, { recursive: true });
const WEB2PDF = 'D:/mycode/ai/AI-Product-Department/AI-Project-Department/tools/policy-crawl/web2pdf.mjs';
const HTML2PDF = 'D:/mycode/ai/AI-Product-Department/AI-Project-Department/tools/policy-crawl/html2pdf.mjs';

const tasks = [];
for (const [chain, items] of Object.entries(links)) {
  for (const it of items) {
    const safe = `${chain}_${it.id}_${it.docNo.replace(/[\\/:*?"<>|]/g,'_')}`.slice(0, 80);
    tasks.push({ ...it, chain, file: safe + '.pdf' });
  }
}
const results = [];
let idx = 0;

async function webToPdf(task, out) {
  try {
    const { stdout } = await exec('node', [WEB2PDF, task.url, out, task.title], { maxBuffer: 1024*1024 });
    const r = JSON.parse(stdout.trim().split('\n').pop());
    if (!r.ok || r.size < 3000) throw new Error(r.error || '生成文件过小');
    return r;
  } catch (primary) {
    // ndrc ext 等页面 curl 能拿到正文、playwright 抓不到，降级走本地 HTML 转 PDF
    const htmlTmp = path.join(os.tmpdir(), `src_${Date.now()}_${Math.random().toString(36).slice(2)}.html`);
    try {
      await exec('curl', ['-ksL', '--max-time', '45', '-o', htmlTmp, task.url], { maxBuffer: 1024*1024 });
      const { stdout } = await exec('node', [HTML2PDF, htmlTmp, out, task.title, task.url], { maxBuffer: 1024*1024 });
      const r = JSON.parse(stdout.trim().split('\n').pop());
      if (!r.ok || r.size < 3000) throw new Error(r.error || '降级生成文件过小');
      return r;
    } catch (fallback) {
      throw new Error(`${String(primary.message||primary).slice(0,80)} | 降级失败: ${String(fallback.message||fallback).slice(0,80)}`);
    }
  }
}

async function worker() {
  while (idx < tasks.length) {
    const t = tasks[idx++];
    const out = path.join(PDF_DIR, t.file);
    if (fs.existsSync(out) && fs.statSync(out).size > 3000) {
      results.push({ ...t, ok: true, size: fs.statSync(out).size, cached: true });
      continue;
    }
    try {
      if (t.type === 'pdf') {
        const tmp = path.join(os.tmpdir(), `dl_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
        try {
          await exec('curl', ['-ksL', '--max-time', '45', '-o', tmp, '-w', '%{http_code}', t.url], { maxBuffer: 1024*1024 });
        } catch (e) { /* curl 非2xx也可能已写文件，下面统一校验 */ }
        const size = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
        const head = size > 0 ? fs.readFileSync(tmp).subarray(0,5).toString('latin1') : '';
        if (size < 3000 || !head.startsWith('%PDF')) throw new Error(`非PDF(size=${size},head=${head})`);
        fs.renameSync(tmp, out);
        results.push({ ...t, ok: true, size: fs.statSync(out).size });
      } else {
        const r = await webToPdf(t, out);
        results.push({ ...t, ok: true, size: r.size, chars: r.chars });
      }
      console.log('OK  ', t.chain, t.id, (t.docNo||'').slice(0,18), t.title.slice(0,26));
    } catch (e) {
      results.push({ ...t, ok: false, error: String(e.message || e).slice(0, 120) });
      console.log('FAIL', t.chain, t.id, (t.docNo||'').slice(0,18), String(e.message||e).slice(0,70));
    }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
fs.writeFileSync(path.join(PDF_DIR, '_download_report.json'), JSON.stringify(results, null, 2));
const ok = results.filter(r => r.ok).length;
console.log(`\nDONE ${ok}/${results.length} 成功，报告：${path.join(PDF_DIR,'_download_report.json')}`);
