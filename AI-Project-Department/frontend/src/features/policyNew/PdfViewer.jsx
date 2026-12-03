// 政策原文 PDF 预览：用 pdf.js 渲染到 canvas，不依赖浏览器内嵌 PDF 插件。
// 复用 policy 模块已有的 loadPdfjs（含 worker 配置），避免重复加载。
import { useEffect, useRef, useState } from 'react';
import { loadPdfjs, describePdfError } from '../policy/policyPdf';

export default function PdfViewer({ url, fileName, scale = 1.25 }) {
  const canvasRef = useRef(null);
  const taskRef = useRef(null);
  const [state, setState] = useState({ status: 'loading', page: 1, total: 0, error: '', scanned: false });

  // 载入文档：url 变化时重开
  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading', page: 1, total: 0, error: '' });
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        if (cancelled) return;
        const task = pdfjs.getDocument({ url, disableAutoFetch: true, disableStream: true });
        taskRef.current = task;
        const doc = await task.promise;
        if (cancelled) { await task.destroy().catch(() => {}); return; }
        // 扫描件判定：第一页文字层字符数极少（纯图片 PDF 无文字层）
        let scanned = false;
        try {
          const first = await doc.getPage(1);
          const tc = await first.getTextContent();
          scanned = (tc.items || []).length < 12;
        } catch { scanned = true; }
        setState({ status: 'ready', page: 1, total: doc.numPages || 0, error: '', scanned });
      } catch (error) {
        if (cancelled) return;
        setState({ status: 'error', page: 1, total: 0, error: describePdfError(error) });
      }
    })();
    return () => {
      cancelled = true;
      taskRef.current?.destroy().catch(() => {});
      taskRef.current = null;
    };
  }, [url]);

  // 渲染指定页
  useEffect(() => {
    if (state.status !== 'ready') return;
    let cancelled = false;
    (async () => {
      try {
        const task = taskRef.current;
        if (!task) return;
        const doc = await task.promise;
        const page = await doc.getPage(state.page);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        await page.render({ canvasContext: ctx, viewport }).promise;
      } catch (error) {
        if (!cancelled) setState((s) => ({ ...s, status: 'error', error: describePdfError(error) }));
      }
    })();
    return () => { cancelled = true; };
  }, [state.status, state.page, scale]);

  const go = (delta) => {
    setState((s) => {
      const next = Math.min(Math.max(s.page + delta, 1), s.total || 1);
      if (next === s.page) return s;
      const canvas = canvasRef.current;
      if (canvas) { const ctx = canvas.getContext('2d'); ctx?.clearRect(0, 0, canvas.width, canvas.height); }
      return { ...s, page: next };
    });
  };

  return (
    <div className="pn-pdf-viewer">
      <div className="pn-pdf-bar">
        <span className="pn-pdf-name">{fileName || '政策原文'}</span>
        <span className="pn-pdf-actions">
          {state.status === 'ready' && (
            <>
              <button type="button" onClick={() => go(-1)} disabled={state.page <= 1} aria-label="上一页">‹</button>
              <b>{state.page} / {state.total}</b>
              <button type="button" onClick={() => go(1)} disabled={state.page >= state.total} aria-label="下一页">›</button>
            </>
          )}
          <a
            className="pn-pdf-download"
            href={url}
            download={`${(fileName || '政策原文').replace(/[\\/:*?"<>|]/g, '_')}.pdf`}
            title="导出政策原文 PDF 文件"
          >
            下载文件
          </a>
          <a href={url} target="_blank" rel="noreferrer">新窗口打开</a>
        </span>
      </div>
      {state.status === 'ready' && state.scanned && (
        <p className="pn-pdf-scan-note">原件为扫描件，清晰度受原文件限制；如需辨读细字，可下载文件后放大查看。</p>
      )}
      <div className="pn-pdf-stage">
        {state.status === 'loading' && <p className="pn-pdf-hint">正在加载原文…</p>}
        {state.status === 'error' && <p className="pn-pdf-hint pn-pdf-error">原文加载失败：{state.error}</p>}
        <canvas ref={canvasRef} style={{ display: state.status === 'ready' ? 'block' : 'none' }} />
      </div>
    </div>
  );
}
