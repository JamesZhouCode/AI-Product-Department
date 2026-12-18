import { useEffect, useMemo, useRef, useState } from 'react';
import { useIndustryReport } from './useIndustryReport';
import { industryReportPdfUrl } from '../admin/reportBackend';
import { reportStats } from './reportModel';
import ReportReader from './ReportReader';
import '../credit/credit.css';
import './analysis.css';

const DEFAULT_INDUSTRY = '储能产业';

// 报告视图预设：导入的 PDF 解析出多个 parts 时按篇生成视图（第一篇 / 第二篇…）。
// 预设只为 part1 / part2 提供文案，实际篇名以解析结果为准。
const REPORT_VIEWS = [
  {
    key: 'part1',
    eyebrow: 'PART 1',
    label: '整体分析',
    hint: '摘要 + 行业综述 / 产业链 / 企业画像 / 存量授信 / 服务策略 / 核心成果 / 结论',
  },
  {
    key: 'part2',
    eyebrow: 'PART 2',
    label: '细分领域分析',
    hint: '上游专题（矿产资源与电池原材料）+ 中游（储能电池本体）深度分析',
  },
];

export default function AnalysisPage({ selectedIndustry }) {
  const industry = selectedIndustry || DEFAULT_INDUSTRY;
  // 行研报告内容来自管理后台导入 PDF 的解析结果；未导入 / 已删除时为 null。
  const {
    status: reportStatus,
    report: reportRecord,
    error: reportError,
  } = useIndustryReport(industry);
  const report = reportRecord?.parsed || null;
  const hasStructuredReport = Boolean(report?.parts?.length);
  // 当前阅读的篇（如 part1 / part2）。
  const [view, setView] = useState('');
  const [flash, setFlash] = useState('');
  const scrollRef = useRef(null);
  const autoViewRef = useRef('');

  // 视图入口由已导入报告的篇结构动态生成。
  const reportViews = useMemo(() => {
    const parts = report?.parts || [];
    return parts.map((part, index) => {
      const preset = REPORT_VIEWS.find((item) => item.key === part.key) || REPORT_VIEWS[index];
      return {
        key: part.key,
        eyebrow: preset?.eyebrow || `PART ${index + 1}`,
        label: part.name || preset?.label || `第 ${index + 1} 部分`,
        hint:
          preset?.hint ||
          `${part.no || ''} · 共 ${(part.chapters || []).length} 章 · 点击阅读解析正文`,
      };
    });
  }, [report]);
  const effectiveView = reportViews.some((item) => item.key === view)
    ? view
    : reportViews[0]?.key || '';

  // 导入 / 删除报告后的自动切换：报告更新（或切换产业）时默认落到第一篇；
  // 报告被删除后不保留旧视图。
  useEffect(() => {
    if (reportStatus !== 'ready') return;
    if (!hasStructuredReport) {
      autoViewRef.current = '';
      setView('');
      return;
    }
    const signature = `${industry}|${reportRecord?.id || report?.meta?.sourcePdf || ''}`;
    const firstKey = report.parts[0]?.key || '';
    if (autoViewRef.current !== signature) {
      autoViewRef.current = signature;
      setView(firstKey);
    } else {
      setView((prev) => (report.parts.some((part) => part.key === prev) ? prev : firstKey));
    }
  }, [reportStatus, reportRecord, report, hasStructuredReport, industry]);

  // 切换产业链时回到第一篇并清空提示条。
  useEffect(() => {
    setView('');
    setFlash('');
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [industry]);

  // 导出报告原件 PDF（管理员上传的原件）。
  const handleExport = () => {
    const title = report?.meta?.title || reportRecord?.title || '';
    if (!reportRecord?.id) {
      setFlash('报告原件暂不可用，请稍后重试。');
      return;
    }
    const fileName = reportRecord.fileName || `${title || industry}行业研究报告.pdf`;
    const link = document.createElement('a');
    link.href = industryReportPdfUrl(reportRecord.id, { download: true });
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setFlash(`已导出报告原件 PDF：《${title || fileName}》（${fileName}）。`);
  };

  // 未导入行业研究报告时整页不展示任何研报内容（储能、算力一视同仁），
  // 只给出空态提示；管理员在「管理 → 行业报告」导入 PDF 后才展示解析正文。
  if (reportStatus === 'loading') {
    return (
      <main className="ana-page">
        <div className="ana-empty-state">行业研究报告载入中…</div>
      </main>
    );
  }
  if (reportStatus === 'error') {
    return (
      <main className="ana-page">
        <div className="ana-empty-state">
          <h2>行业研究报告载入失败</h2>
          <p>{reportError?.message || '后端数据服务未连接，请稍后重试。'}</p>
        </div>
      </main>
    );
  }
  if (!hasStructuredReport) {
    return (
      <main className="ana-page">
        <div className="ana-empty-state">
          <h2>暂未导入行业研究报告</h2>
          <p>请在右上角「管理 → 行业报告」导入 PDF 后查看解析后的研报正文。</p>
        </div>
      </main>
    );
  }

  const activePart = (report?.parts || []).find((part) => part.key === effectiveView) || null;
  const stats = report ? reportStats(report) : null;
  const switchView = (key) => {
    setView(key);
    setFlash('');
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  };

  const pageTitle = report?.meta?.title || reportRecord?.title || `${industry}行业研究报告`;
  const pageSubtitle = (report?.meta?.subtitle || '商业银行授信视角').replace(/^—+/, '');
  const pageEyebrow = 'INDUSTRY REPORT / 行业分析';
  const reportLine =
    `《${[activePart?.no, activePart?.name].filter(Boolean).join(' ') || pageTitle}》` +
    (stats ? ` · 全文 ${stats.chapters} 章 / ${stats.paragraphs} 段` : '');

  return (
    <main className="ana-page">
      <header className="ana-panel ana-top">
        <div className="ana-top-row">
          <div className="ana-title-lockup">
            <span className="eyebrow">{pageEyebrow}</span>
            <h1>
              {pageTitle} <i>·</i> {pageSubtitle}
            </h1>
            <p className="ana-report-title">{reportLine}</p>
          </div>
          <div className="ana-actions">
            <button
              type="button"
              className="ana-primary-button"
              onClick={handleExport}
              title={
                reportRecord?.id
                  ? `导出报告原件 PDF：${reportRecord.fileName || '行业研究报告.pdf'}`
                  : '导出报告原件 PDF'
              }
            >
              导出报告
            </button>
          </div>
        </div>

        <nav className="ana-view-switch" aria-label="报告结构">
          {reportViews.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`ana-view-card ${effectiveView === item.key ? 'active' : ''}`}
              aria-selected={effectiveView === item.key}
              onClick={() => switchView(item.key)}
            >
              <span>{item.eyebrow}</span>
              <b>{item.label}</b>
              <em>{item.hint}</em>
            </button>
          ))}
        </nav>

        {flash && <p className="ana-flash">{flash}</p>}
      </header>

      <div className="ana-scroll" ref={scrollRef}>
        {activePart && <ReportReader part={activePart} scrollRef={scrollRef} />}
      </div>
    </main>
  );
}
