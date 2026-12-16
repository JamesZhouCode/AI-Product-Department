// 行业研究报告 PDF 解析（前端 pdf.js 抽文本 → 篇 / 章 / 节 / 小节 / 段落结构）。
//
// 与政策 PDF 文本抽取（policyPdf.js）同源：只用 pdf.js 读取文字层，不渲染、不执行脚本；
// 扫描件（无文字层）明确报错，不做 OCR。
// 解析逻辑拆成纯函数 parseReportPages(pages, options)，便于单测覆盖；
// 生成的 parts 结构与 ReportReader / reportModel / analysisExport 兼容，
// 因此导入后的报告可直接复用行研报告页的目录、正文阅读与导出。

import { loadPdfjs, describePdfError } from '../policy/policyPdf.js';

export const MAX_REPORT_PAGES = 300;

const SENTENCE_END = /[。！？!?；;]$/;
const LEAD_IN_END = /[：:]$/;
const TABLE_CAPTION = /^(?:表|图)\s*\d+(?:\s*[-–—]\s*\d+)?(?:\s|$|[：:])/;
const SOURCE_LINE = /^(?:数据来源|资料来源|注)\s*[：:]/;
const PART_RE = /^(第[一二三四五六七八九十]+篇)\s*(.*)$/;
const CHAPTER_RE = /^([一二三四五六七八九十]+、)\s*(.+)$/;
const APPENDIX_RE = /^(附录[：:]|附表\s*\d+)\s*(.*)$/;
const SECTION_RE = /^(\d+\.\d+)(?![\d.])\s*(.+)$/;
const SUBSECTION_RE = /^(\d+\.\d+\.\d+)(?![\d.])\s*(.+)$/;
const DATE_RE = /20\d{2}\s*[.\-/年]\s*\d{1,2}/;

export function normalizeHeading(text) {
  return String(text || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[|｜]/g, '');
}

// 标题级别：1 篇 / 2 章 / 3 节 / 4 小节；0 表示正文行。
export function headingLevelOf(text) {
  const t = String(text || '').trim();
  if (!t) return 0;
  if (PART_RE.test(t)) return 1;
  if (CHAPTER_RE.test(t) || APPENDIX_RE.test(t) || /^摘要$/.test(t)) return 2;
  if (SUBSECTION_RE.test(t)) return 4;
  if (SECTION_RE.test(t)) return 3;
  return 0;
}

// 把 pdf.js 一页的 textContent.items 按 y 坐标拼成行（同一行按 x 排序）。
// 表格单元格间通常有明显水平间隙，间隙大于阈值时插入「 | 」分隔，避免列文字糊成一串。
export function pageLinesFromItems(items) {
  const rows = new Map();
  (Array.isArray(items) ? items : []).forEach((item) => {
    const str = typeof item?.str === 'string' ? item.str : '';
    if (!str.trim()) return;
    const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
    const x = Number(transform[4]) || 0;
    const y = Number(transform[5]) || 0;
    const key = Math.round(y / 2) * 2;
    const row = rows.get(key) || [];
    row.push({ x, width: Number(item.width) || 0, str });
    rows.set(key, row);
  });

  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, cells]) => {
      cells.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      cells.forEach((cell) => {
        if (!text) {
          text = cell.str;
        } else {
          const gap = end === null ? 0 : cell.x - end;
          if (gap > 10) {
            text += ' | ';
          } else if (/[A-Za-z0-9]$/.test(text) && /^[A-Za-z0-9]/.test(cell.str)) {
            text += ' ';
          }
          text += cell.str;
        }
        end = cell.x + cell.width;
      });
      return text.replace(/[ \t]+$/g, '').trim();
    })
    .filter(Boolean);
}

// 识别目录页：含「目录」或大量「标题 + 页码」行。
function isTocPage(lines) {
  if (!lines?.length) return false;
  if (lines.some((line) => normalizeHeading(line) === '目录')) return true;
  const numbered = lines.filter((line) => /^.{2,}?\d{1,3}$/.test(normalizeHeading(line)));
  return numbered.length >= 6;
}

// 从目录页提取标题 → 级别映射（用于正文里标题的精确匹配，避免把正文数字行误判为小节）。
export function parseTocEntries(pages) {
  const toc = new Map();
  const pageCount = Math.min(pages.length, 6);
  for (let index = 1; index < pageCount; index += 1) {
    const lines = Array.isArray(pages[index]) ? pages[index] : [];
    if (!isTocPage(lines)) continue;
    lines.forEach((line) => {
      const norm = normalizeHeading(line);
      const matched = norm.match(/^(.+?)(\d{1,3})$/);
      if (!matched) return;
      const title = matched[1];
      if (title.length < 2) return;
      const level = headingLevelOf(title);
      if (!level) return;
      if (!toc.has(normalizeHeading(title))) toc.set(normalizeHeading(title), level);
    });
  }
  return toc;
}

// 标题行里由列间距产生的「 | 」改回空格（如「第一篇 | 整体分析」）。
function cleanHeading(line) {
  return String(line || '')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function joinLine(prev, line) {
  if (!prev) return line;
  const needSpace = /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(line);
  return `${prev}${needSpace ? ' ' : ''}${line}`;
}

// 主解析：pages = 每页文本行数组（Array<Array<string>>）。
// 返回 { meta, parts }，结构与 storage-report.json 一致，可直接交给 ReportReader 渲染。
export function parseReportPages(pages, options = {}) {
  const pageList = (Array.isArray(pages) ? pages : []).map((page) =>
    (Array.isArray(page) ? page : []).map((line) => String(line || '').trim()).filter(Boolean),
  );
  const pageCount = pageList.length;
  const fileName = String(options.fileName || '行业研究报告.pdf');

  // 封面元信息（标题 / 副标题 / 机构 / 日期）。
  const cover = pageList[0] || [];
  const coverTitle = cover[0] || '';
  const meta = {
    title: coverTitle || String(options.metaTitle || '').trim() || fileName.replace(/\.pdf$/i, ''),
    subtitle: '',
    org: '',
    date: '',
    sourcePdf: fileName,
    pages: pageCount,
  };
  cover.slice(1).forEach((line) => {
    if (!meta.subtitle && /^[—\-–]/.test(line)) {
      meta.subtitle = line;
      return;
    }
    if (!meta.date) {
      const dateMatch = line.match(DATE_RE);
      if (dateMatch) {
        meta.date = dateMatch[0].replace(/\s+/g, '');
        return;
      }
    }
    if (!meta.org && /(研究|内部|报告|业务)/.test(line) && line.length <= 40) {
      meta.org = line;
    }
  });

  const toc = parseTocEntries(pageList);
  const tocPages = new Set();
  for (let index = 1; index < Math.min(pageCount, 6); index += 1) {
    if (isTocPage(pageList[index])) tocPages.add(index);
  }
  const bodyIndexes = [];
  for (let index = 1; index < pageCount; index += 1) {
    if (!tocPages.has(index)) bodyIndexes.push(index);
  }

  // 统计跨页重复行（页眉 / 页脚 / 固定水印），在正文中剔除。
  const lineFrequency = new Map();
  bodyIndexes.forEach((pageIndex) => {
    const seen = new Set();
    pageList[pageIndex].forEach((line) => {
      const norm = normalizeHeading(line);
      if (!norm || seen.has(norm)) return;
      seen.add(norm);
      lineFrequency.set(norm, (lineFrequency.get(norm) || 0) + 1);
    });
  });
  const repeatThreshold = Math.max(3, Math.ceil(bodyIndexes.length * 0.3));
  const isNoiseLine = (line) => {
    if (/^\d{1,3}$/.test(line)) return true;
    const norm = normalizeHeading(line);
    if (!norm) return true;
    return (lineFrequency.get(norm) || 0) >= repeatThreshold;
  };

  const parts = [];
  let part = null;
  let chapter = null;
  let section = null;
  let subsection = null;
  let buffer = [];

  let keySeed = 0;
  const nextKey = () => `rp-${(keySeed += 1)}`;

  const currentBlocks = () => {
    const holder = subsection || section || chapter;
    return holder ? holder.blocks : null;
  };

  const ensurePart = () => {
    if (part) return part;
    part = {
      key: `part${parts.length + 1}`,
      no: '',
      name: '报告正文',
      title: '报告正文',
      chapters: [],
    };
    parts.push(part);
    return part;
  };
  const ensureChapter = () => {
    ensurePart();
    if (chapter) return chapter;
    chapter = {
      key: `${part.key}-c${part.chapters.length + 1}`,
      title: meta.title || '正文',
      blocks: [],
      sections: [],
    };
    part.chapters.push(chapter);
    return chapter;
  };
  const ensureSection = () => {
    ensureChapter();
    if (section) return section;
    section = {
      key: `${chapter.key}-s${chapter.sections.length + 1}`,
      title: '',
      blocks: [],
      subsections: [],
    };
    chapter.sections.push(section);
    return section;
  };

  const flush = () => {
    if (!buffer.length) return;
    const blocks = currentBlocks();
    const text = buffer
      .reduce((acc, line) => joinLine(acc, line), '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    buffer = [];
    if (!blocks || !text) return;
    blocks.push({ key: nextKey(), t: 'p', text });
  };

  const pushStandalone = (text, type = 'p') => {
    flush();
    const blocks = currentBlocks();
    if (!blocks || !text) return;
    blocks.push({ key: nextKey(), t: type, text });
  };

  bodyIndexes.forEach((pageIndex) => {
    pageList[pageIndex].forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || isNoiseLine(line)) return;
      const norm = normalizeHeading(line);

      let level = toc.get(norm) || 0;
      if (!level) {
        const guessed = headingLevelOf(line);
        // 章节允许按正则兜底；小节只信任 3 段编号（且不以数字/单位开头误命中）。
        if (guessed === 1 || guessed === 2) level = guessed;
        else if (guessed === 4 && /^\d+\.\d+\.\d+(?![\d.])/.test(line)) level = 4;
      }

      if (level === 1) {
        flush();
        const cleaned = cleanHeading(line);
        const matched = cleaned.match(PART_RE);
        const no = matched ? matched[1] : '';
        const name = matched ? matched[2].replace(/^[\s\u3000]+/, '').trim() : cleaned;
        part = {
          key: `part${parts.length + 1}`,
          no,
          name: name || line,
          title: `${no} ${name}`.trim(),
          chapters: [],
        };
        parts.push(part);
        chapter = null;
        section = null;
        subsection = null;
        return;
      }

      if (level === 2) {
        flush();
        ensurePart();
        const title = cleanHeading(line);
        // 同一标题在 PDF 里可能因排版重复出现一行（如附表标题），空章节直接跳过。
        if (
          chapter &&
          normalizeHeading(chapter.title) === normalizeHeading(title) &&
          !chapter.blocks.length &&
          !chapter.sections.length
        ) {
          return;
        }
        chapter = {
          key: `${part.key}-c${part.chapters.length + 1}`,
          title,
          blocks: [],
          sections: [],
        };
        part.chapters.push(chapter);
        section = null;
        subsection = null;
        return;
      }

      if (level === 3) {
        flush();
        ensureChapter();
        section = {
          key: `${chapter.key}-s${chapter.sections.length + 1}`,
          title: cleanHeading(line),
          blocks: [],
          subsections: [],
        };
        chapter.sections.push(section);
        subsection = null;
        return;
      }

      if (level === 4) {
        flush();
        ensureSection();
        subsection = {
          key: `${section.key}-ss${section.subsections.length + 1}`,
          title: cleanHeading(line),
          blocks: [],
        };
        section.subsections.push(subsection);
        return;
      }

      // 表/图题注、来源说明单独成段并使用弱化样式。
      if (TABLE_CAPTION.test(line) || SOURCE_LINE.test(line)) {
        pushStandalone(line, 'note');
        return;
      }
      // 表格行（含列分隔符）单独成段，不与相邻正文拼成一串。
      if (line.includes(' | ')) {
        pushStandalone(line, 'p');
        return;
      }
      // 段落边界：上一行以句末标点或提示冒号收尾时结束当前段。
      if (buffer.length) {
        const prev = buffer[buffer.length - 1];
        if (SENTENCE_END.test(prev) || LEAD_IN_END.test(prev)) flush();
      }
      buffer.push(line);
    });
  });
  flush();

  // 兜底：没有识别到任何结构时，把全部正文放进一个章节，保证导入内容可见。
  if (!parts.length) {
    const fallbackBlocks = [];
    pageList.forEach((lines, pageIndex) => {
      if (pageIndex === 0) return;
      const text = lines.filter((line) => !isNoiseLine(line)).join('');
      if (text.trim()) fallbackBlocks.push({ key: nextKey(), t: 'p', text: text.trim() });
    });
    parts.push({
      key: 'part1',
      no: '',
      name: '报告正文',
      title: '报告正文',
      chapters: [
        { key: 'part1-c1', title: meta.title || '报告正文', blocks: fallbackBlocks, sections: [] },
      ],
    });
  }

  return { meta, parts };
}

// 把 ArrayBuffer 转成 base64（分块，避免大文件 String.fromCharCode 参数过多）。
export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

// 主入口：从上传的 PDF 文件抽取并解析成结构化报告。
// 返回 { parsed, buffer }，buffer 为原始 ArrayBuffer（用于一起上传存档）。
export async function extractIndustryReportPdf(file, onStage = () => {}) {
  const name = file?.name || '行业研究报告.pdf';
  if (!/\.pdf$/i.test(name)) {
    throw new Error('仅支持导入 .pdf 格式的行业研究报告');
  }
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch {
    throw new Error(`${name} 读取失败`);
  }
  if (!buffer || !buffer.byteLength) throw new Error(`${name} 内容为空`);
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const magic = String.fromCharCode(...head);
  if (magic !== '%PDF') throw new Error(`${name} 不是有效的 PDF 文件`);

  const pdfjs = await loadPdfjs();
  // pdf.js 会把传入的 Uint8Array 底层 ArrayBuffer 转移（transfer）给 worker 而使其 detached，
  // 这里传副本，保证原始 buffer 仍可用于后续 base64 上传存档。
  const parseBuffer = buffer.slice(0);
  const task = pdfjs.getDocument({
    data: new Uint8Array(parseBuffer),
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    disableAutoFetch: true,
    disableStream: true,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    await task.destroy().catch(() => {});
    throw new Error(`${name}：${describePdfError(error)}`);
  }

  const pages = [];
  let metaTitle = '';
  try {
    const total = doc.numPages || 0;
    if (!total) throw new Error(`${name} 页数为 0，无法解析`);
    const limit = Math.min(total, MAX_REPORT_PAGES);
    try {
      const meta = await doc.getMetadata().catch(() => null);
      if (meta?.info?.Title) metaTitle = String(meta.info.Title);
    } catch {
      metaTitle = '';
    }
    for (let index = 1; index <= limit; index += 1) {
      onStage({ page: index, total: limit });
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      pages.push(pageLinesFromItems(content.items));
      page.cleanup();
      // 让出主线程，保证上传区进度文案可刷新。
      if (index % 4 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    await task.destroy().catch(() => {});
  }

  const textChars = pages.reduce(
    (sum, lines) => sum + lines.reduce((lineSum, line) => lineSum + line.length, 0),
    0,
  );
  if (textChars < 20) {
    throw new Error(`${name} 未读取到文字层（可能为扫描件），暂不支持 OCR，请上传带文字层的 PDF`);
  }

  const parsed = parseReportPages(pages, { fileName: name, metaTitle });
  parsed.meta.pages = doc.numPages || pages.length;
  return { parsed, buffer };
}
