// 政策原文操作条：按口径，页内不做 pdf.js 预览，只提供「下载原文」与「新窗口打开」。
// 这样政策页不再加载 pdf.js，绕开旧浏览器缺少 Iterator 等新 API 导致的崩溃。
// 新窗口打开走后端 /api/policies/pdf（Content-Type: application/pdf），由浏览器内置 PDF 查看器渲染；
// 下载用同源 <a download>，把文件另存到本地。两者都不依赖 pdf.js。
export default function PdfViewer({ url, fileName }) {
  const safeName = String(fileName || '政策原文').replace(/[\\/:*?"<>|]/g, '_');
  return (
    <div className="pn-pdf-viewer">
      <div className="pn-pdf-bar">
        <span className="pn-pdf-name">{fileName || '政策原文'}</span>
        <span className="pn-pdf-actions">
          <a
            className="pn-pdf-download"
            href={url}
            download={`${safeName}.pdf`}
            title="下载政策原文 PDF 文件"
          >
            下载原文
          </a>
          <a href={url} target="_blank" rel="noreferrer" title="在新标签打开政策原文">
            新窗口打开
          </a>
        </span>
      </div>
    </div>
  );
}
