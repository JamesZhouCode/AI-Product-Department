import { useEffect, useMemo, useState } from 'react';
import { chainLabelFor } from '../../chainPalette';
import { buildIndustrySnapshot, getWeekRange, shorten } from '../insights/industryModel';
import { CATEGORY_META, SENTIMENT_META, buildSentimentDigest } from './sentimentModel';
import { buildStorageWeeklyModel } from './storageWeeklyModel';
import './report.css';

// 周报走「链驱动」分支的行业：储能产业（7 个一级环节）、算力产业（4 个一级环节）
// 与集成电路（7 个一级环节，来自 ic-chain.json）。
const CHAIN_URL_BY_INDUSTRY = {
  集成电路: 'data/industries/ic-chain.json',
  储能产业: 'data/industries/storage-chain.json',
  算力产业: 'data/industries/compute-chain.json',
};
// 舆情快照：储能走公开源抓取；算力与集成电路走检索整理快照，三者共用同一套 8 维度研判版式。
const SENTIMENT_URL_BY_INDUSTRY = {
  集成电路: 'data/industries/ic-weekly-sentiment.json',
  储能产业: 'data/industries/storage-weekly-sentiment.json',
  算力产业: 'data/industries/compute-weekly-sentiment.json',
};

function chainUrlFor(industry) {
  return CHAIN_URL_BY_INDUSTRY[industry] || CHAIN_URL_BY_INDUSTRY['储能产业'];
}

// 链数据体积较大（1.7—3MB），按会话常驻缓存，来回切换 tab 不重复请求。
const chainCache = new Map();
const sentimentCache = new Map();

function useChainData(industry, enabled) {
  const url = chainUrlFor(industry);
  const [chain, setChain] = useState(chainCache.get(url) || null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled) return undefined;
    const cached = chainCache.get(url);
    if (cached) {
      setChain(cached);
      return undefined;
    }
    let cancelled = false;
    setChain(null);
    setError('');
    fetch(new URL(url, document.baseURI).href)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((payload) => {
        if (cancelled) return;
        chainCache.set(url, payload);
        setChain(payload);
      })
      .catch((reason) => {
        if (!cancelled) setError(reason.message || '数据加载失败');
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, url]);

  return { chain, error };
}

/**
 * 行业舆情快照（储能由 scripts/prepare-storage-sentiment.mjs 抓取，
 * 算力/集成电路由 scripts/prepare-industry-sentiment.mjs 检索整理）。
 * 文件缺失时静默回落，不影响产业链正文；因此不向外抛错误态。
 */
function useIndustrySentimentData(industry, enabled) {
  const url = SENTIMENT_URL_BY_INDUSTRY[industry];
  const [payload, setPayload] = useState(() => (enabled ? sentimentCache.get(url) || null : null));

  useEffect(() => {
    if (!enabled || !url) return undefined;
    const cached = sentimentCache.get(url);
    if (cached) {
      setPayload(cached);
      return undefined;
    }
    let cancelled = false;
    setPayload(null);
    fetch(new URL(url, document.baseURI).href)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (cancelled) return;
        sentimentCache.set(url, data);
        setPayload(data);
      })
      .catch(() => {
        if (!cancelled) setPayload(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, url]);

  return payload;
}

function SectionHeading({ eyebrow, title, chip, tone = '' }) {
  return (
    <div className="report-section-heading">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      {chip && <span className={`section-chip ${tone}`}>{chip}</span>}
    </div>
  );
}

function regionLabelFor(company) {
  return [company.region?.province, company.region?.city].filter(Boolean).join(' · ') || '区域待补';
}

/* ---------------- 通用版式（非储能行业回落分支） ---------------- */

function ChainScanRow({ stat, maxCount }) {
  return (
    <div className="chain-scan-row">
      <div className="chain-scan-name">
        <i style={{ '--chain-color': stat.color }} />
        <div>
          <b>{stat.label}</b>
          <small>{stat.topSector}</small>
        </div>
      </div>
      <div className="chain-scan-meter" aria-label={`${stat.label} ${stat.count} 家上市企业`}>
        <span
          style={{
            '--chain-color': stat.color,
            width: `${Math.max(8, (stat.count / maxCount) * 100)}%`,
          }}
        />
      </div>
      <strong>{stat.count}</strong>
      <span className="chain-scan-unit">家</span>
      <span className="chain-scan-relations">{stat.relationCount} 关系</span>
    </div>
  );
}

function GenericReport({ model, weekRange }) {
  const story = model.story;
  const chainStats = model.secondaryStats.filter((stat) => stat.count > 0);
  const linkedChainCount = chainStats.filter((stat) => stat.relationCount > 0).length;
  const focusCompanies = model.topCompanies.slice(0, 8);
  const signalTokens = model.technologies.slice(0, 8);
  const topPeers = model.peers.slice(0, 3);
  const topChain = chainStats[0];
  const topSector = model.sectors[0];
  const topTechnology = model.technologies[0];
  const profileGapCount = model.companies.filter(
    (company) => !company.coreTechnology || !company.products,
  ).length;
  const relationBreakdown = ['供应', '经销', '股权']
    .map((type) => `${type} ${model.counts[type] || 0}`)
    .join(' · ');
  // 链路交叉提示按本产业链自己的环节名生成，避免写死其他行业的环节（如集成电路的「封测」）。
  const crossChainHint = model.stages.length
    ? `从跨链路连接处寻找${model.stages
        .slice(0, 4)
        .map((stage) => stage.label)
        .join('、')}之间的协同机会。`
    : '从跨链路连接处寻找上下游环节之间的协同机会。';

  // 与储能周报同款版式：主题分布用二级链路企业数充当，维度版块复用统一结构。
  const themeRows = toThemeRows(
    chainStats.map((stat) => ({ label: stat.label, count: stat.count })),
  );
  const lead = `本周报以${model.label}企业画像为准：${model.totalCompanies} 家企业（其中上市 ${model.companies.length} 家）、${model.relations.length} 条企业关系（${relationBreakdown}），覆盖 ${chainStats.length} 条二级链路，用于快速定位链路入口、关系节点与拜访线索。`;

  const companyItems = focusCompanies.map((company) => ({
    id: company.id,
    name: company.name,
    tierLabel: '',
    detail: [
      chainLabelFor(company.chain, company.primaryIndustry),
      company.sector || '细分环节待补齐',
      regionLabelFor(company),
    ]
      .filter(Boolean)
      .join(' · '),
    highlight: shorten(
      company.coreTechnology || company.products || company.procurement || '核心信息待补充',
      54,
    ),
  }));

  return (
    <>
      <section className="report-masthead">
        <div className="report-masthead-main">
          <div className="report-kicker">本周产业链周报</div>
          <div className="report-title-row">
            <div>
              <h1>{model.label}</h1>
              <p>{weekRange}</p>
            </div>
          </div>
          <div className="report-stat-strip">
            <div className="report-stat">
              <span>全部企业</span>
              <b>
                {model.totalCompanies}
                <em>家</em>
              </b>
            </div>
            <div className="report-stat">
              <span>上市企业</span>
              <b>
                {model.companies.length}
                <em>家</em>
              </b>
            </div>
          </div>
        </div>
      </section>

      <section className="report-band">
        <article className="report-panel report-brief report-readout">
          <SectionHeading
            eyebrow="01 / WEEKLY READOUT"
            title="本周研判"
            chip={`${model.label} · 数据摘要`}
            tone="green"
          />

          <div className="readout-top">
            <div className="report-brief-lead">
              <h2>{story.headline}</h2>
              <p>{lead}</p>
            </div>
            <div className="signal-block">
              <span className="signal-block-label">
                主题分布（{chainStats.length} 条二级链路 · 覆盖 {model.companies.length}{' '}
                家上市企业）
              </span>
              <ThemeBars categories={themeRows} total={model.companies.length} />
            </div>
          </div>

          <div className="signal-block readout-companies">
            <span className="signal-block-label">
              重点关注上市企业（{Math.min(focusCompanies.length, 8)} 家）
            </span>
            <CompanyChips
              companies={focusCompanies.slice(0, 8).map((company) => ({
                id: company.id,
                name: company.name,
                count: company.evidence?.length || 0,
                title: [chainLabelFor(company.chain, company.primaryIndustry), company.sector]
                  .filter(Boolean)
                  .join(' · '),
              }))}
              emptyText="当前行业暂无可展示企业。"
            />
          </div>

          <div className="dimension-list">
            <CompaniesDimension
              tone="blue"
              summary={`${model.companies.length} 家上市企业按画像完整度排序，其中 ${profileGapCount} 家技术或产品字段待补充，优先走访画像完整的企业。`}
              recap={`主要覆盖${model.sectors
                .slice(0, 3)
                .map((sector) => `「${sector.label}」`)
                .join(
                  '、',
                )}等细分环节；${topPeers.length ? `关系节点集中在 ${topPeers.map((peer) => peer.label).join('、')}。` : '关系网络待补齐。'}`}
              items={companyItems}
            />

            <StatDimension
              tone="orange"
              label="链路结构"
              countLabel={`${chainStats.length} 条二级链路`}
              summary={`${chainStats.length} 条二级链路中，${linkedChainCount} 条已形成关系连接；企业最密集的是「${topChain?.label || '待补'}」（${topChain?.count || 0} 家）。`}
              recap={`高频细分环节为${model.sectors
                .slice(0, 3)
                .map((sector) => `「${sector.label}」`)
                .join('、')}；可优先结合企业关系和区域分布继续下钻。${crossChainHint}`}
            >
              <div className="chain-scan-list">
                {chainStats.map((stat) => (
                  <ChainScanRow
                    stat={stat}
                    maxCount={Math.max(1, ...chainStats.map((row) => row.count))}
                    key={stat.id}
                  />
                ))}
              </div>
            </StatDimension>

            <StatDimension
              tone="teal"
              label="技术与产品信号"
              countLabel={`${signalTokens.length} 个高频词`}
              summary={
                topTechnology
                  ? `「${topTechnology.label}」是高频字段信号（${topTechnology.count} 家企业提及），高频技术/产品词与「${topSector?.label || '细分环节'}」共同构成画像入口。`
                  : '技术与产品字段待补充，补充后可形成字段热词信号。'
              }
              recap={
                signalTokens.length
                  ? `高频词包括${signalTokens
                      .slice(0, 3)
                      .map((token) => `「${token.label}」`)
                      .join('、')}等；${topSector ? `环节上以「${topSector.label}」居多。` : ''}`
                  : '暂无可用技术信号。'
              }
            >
              <div className="report-signal-cloud">
                {(signalTokens.length ? signalTokens : [{ label: '待补技术字段', count: 0 }]).map(
                  (token, index) => (
                    <span
                      className="report-signal-pill"
                      style={{ '--signal-accent': story.accent }}
                      key={`${token.label}-${index}`}
                    >
                      {token.label}
                      <b>{token.count}</b>
                    </span>
                  ),
                )}
              </div>
            </StatDimension>
          </div>

          <footer className="readout-source">
            <span>
              数据来源：${model.label}上市企业画像（${model.companies.length} 家上市企业 · $
              {model.relations.length} 条企业关系 · ${chainStats.length} 条二级链路）
            </span>
            <span>实时新闻源接入位已预留 · 当前版本不请求外部资讯服务</span>
          </footer>
        </article>
      </section>

      <footer className="report-footer">
        <span>周报口径：上市企业、企业关系与画像字段的本地数据研判。</span>
        <span>实时新闻源接入位已预留 · 当前版本不请求外部资讯服务</span>
      </footer>
    </>
  );
}

/* ---------------- 通用小组件 ---------------- */

/** 展开 / 收起按钮：仅在「展示条数 < 总条数」时出现，置于版块右上角。 */
function MoreButton({ total, shown, expanded, onToggle, label = '' }) {
  if (total <= shown) return null;
  return (
    <button type="button" className="more-btn" onClick={onToggle} aria-expanded={expanded}>
      {expanded ? '收起' : '更多'}
      {label ? <em>{label}</em> : null}
      <i aria-hidden="true">{expanded ? '▲' : '▼'}</i>
    </button>
  );
}

/** 主题分布条的配色轮换（无舆情分类可用的行业按顺序取色）。 */
const THEME_TONE_CYCLE = ['blue', 'teal', 'orange', 'purple', 'green', 'gray'];

/** 把 {label, count} 行映射成 ThemeBars 需要的分类行。 */
function toThemeRows(rows) {
  const total = Math.max(
    1,
    (rows || []).reduce((sum, row) => sum + (row.count || 0), 0),
  );
  return (rows || []).map((row, index) => ({
    key: row.label,
    label: row.label,
    tone: THEME_TONE_CYCLE[index % THEME_TONE_CYCLE.length],
    count: row.count || 0,
    share: Math.round(((row.count || 0) / total) * 100),
  }));
}

/**
 * 通用维度版块：与舆情维度版块同构——左栏「一句话总结 + 内容小结」，
 * 右栏自定义列表内容；供无舆情快照的行业（链驱动回落分支与通用行业分支）复用。
 */
function StatDimension({ tone, label, countLabel, summary, recap, children }) {
  return (
    <section className={`readout-dimension tone-${tone}`}>
      <header className="dimension-head">
        <b>{label}</b>
        {countLabel ? <span>{countLabel}</span> : null}
      </header>
      <div className="dimension-body">
        <div className="dimension-aside">
          <p className="dimension-summary">{summary}</p>
          <p className="dimension-recap">
            <span>内容小结</span>
            {recap}
          </p>
        </div>
        <div className="dimension-news">{children}</div>
      </div>
    </section>
  );
}

/** 上市企业观察行：画像摘要样式与舆情条目对齐。 */
function CompanyListRow({ item }) {
  return (
    <article className="news-row tone-gray">
      <i className="news-dot" style={{ background: '#5a6b7b' }} />
      <div className="news-body">
        <span className="news-title">{item.name}</span>
        {item.highlight ? <p className="news-summary">{item.highlight}</p> : null}
        <div className="news-meta">
          {item.tierLabel ? <span className="news-tag tag-blue">{item.tierLabel}</span> : null}
          {item.detail ? <span>{item.detail}</span> : null}
        </div>
      </div>
    </article>
  );
}

/** 上市企业观察维度：左栏总结 + 右栏企业行（默认 4 条，「更多」展开）。 */
function CompaniesDimension({ tone, summary, recap, items, visible = 4 }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, visible);
  return (
    <StatDimension
      tone={tone}
      label="上市企业观察"
      countLabel={`${items.length} 家`}
      summary={summary}
      recap={recap}
    >
      <div className="news-list">
        {shown.length ? (
          shown.map((item) => <CompanyListRow item={item} key={item.id || item.name} />)
        ) : (
          <span className="report-empty-inline">当前行业暂无可展示企业。</span>
        )}
      </div>
      <MoreButton
        total={items.length}
        shown={visible}
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
      />
    </StatDimension>
  );
}

/** 重点企业胶囊行：舆情命中企业与观察名单共用。 */
function CompanyChips({ companies, emptyText = '暂无命中企业。' }) {
  if (!companies.length) {
    return <p className="report-empty-inline">{emptyText}</p>;
  }
  return (
    <div className="company-chips">
      {companies.map((company) => (
        <span className="company-chip" key={company.id || company.name} title={company.title}>
          <b>{company.name}</b>
          {company.tierLabel ? (
            <em className={`tier-chip tier-${company.tier}`}>{company.tierLabel}</em>
          ) : null}
          {company.count != null ? <i>{company.count}</i> : null}
        </span>
      ))}
    </div>
  );
}

/* ---------------- 本周研判：行业舆情研判报告 ---------------- */

const SENTIMENT_BY_KEY = new Map(SENTIMENT_META.map((item) => [item.key, item]));
const CATEGORY_BY_KEY = new Map(CATEGORY_META.map((item) => [item.key, item]));

function sentimentOf(key) {
  return SENTIMENT_BY_KEY.get(key) || SENTIMENT_BY_KEY.get('neutral');
}

function shortDate(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${Number(match[2])}月${Number(match[3])}日` : '本期';
}

/**
 * 本周研判的资讯维度：名称与 sentimentModel 的 CATEGORY_META 对应，
 * 顺序即版面顺序；资本运作（capital）并入「企业动态」，避免漏新闻。
 */
const READOUT_DIMENSIONS = [
  { key: 'policy', label: '政策机制' },
  { key: 'bidding', label: '招投标' },
  { key: 'safety', label: '安全风险' },
  { key: 'price', label: '价格成本' },
  { key: 'overseas', label: '出海海外' },
  { key: 'capacity', label: '产能项目' },
  { key: 'company', label: '企业动态' },
  { key: 'tech', label: '技术产品' },
];

function latestFirst(items) {
  return [...(items || [])].sort((a, b) =>
    String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')),
  );
}

/** 维度的一句话总结：条数 + 最新报道标题；安全风险直接用风险提示文案。 */
function dimensionSummary(items, fallback = '') {
  if (fallback) return fallback;
  if (!items.length) return '本期该维度暂无有效条目。';
  const latest = latestFirst(items)[0];
  const sources = new Set(items.map((item) => item.source).filter(Boolean)).size;
  const title = String(latest?.title || '')
    .replace(/^《|》$/g, '')
    .slice(0, 32);
  return `本期 ${items.length} 条${title ? `，最新《${title}》（${shortDate(latest.publishedAt)}）` : ''}${
    sources > 1 ? `，来自 ${sources} 个来源` : ''
  }。`;
}

/**
 * 维度内容小结：规则化聚合各条新闻的关键词、涉及企业与代表报道，
 * 放在每个维度版块新闻列表的下方，概括本期该维度的内容而非仅报条数。
 */
function dimensionRecap(items) {
  if (!items.length) return '本期该维度暂无有效条目。';

  const keywordCount = new Map();
  items.forEach((item) => {
    (item.keywords || []).forEach((word) => {
      if (word && word.length >= 2) keywordCount.set(word, (keywordCount.get(word) || 0) + 1);
    });
  });
  const topKeywords = [...keywordCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([word]) => `「${word}」`);

  const companyCount = new Map();
  items.forEach((item) => {
    (item.companies || []).forEach((name) => {
      if (name) companyCount.set(name, (companyCount.get(name) || 0) + 1);
    });
  });
  const topCompanies = [...companyCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([name]) => name);

  const parts = [];
  if (topKeywords.length) parts.push(`内容围绕${topKeywords.join('、')}等主题展开`);
  if (topCompanies.length) {
    parts.push(
      `涉及${topCompanies.join('、')}${
        companyCount.size > topCompanies.length ? `等 ${companyCount.size} 家企业` : ''
      }`,
    );
  }
  if (!parts.length) {
    // 关键词与企业均缺位时，退回用最新两条标题作代表。
    const titles = latestFirst(items)
      .slice(0, 2)
      .map(
        (item) =>
          `《${String(item.title || '')
            .replace(/^《|》$/g, '')
            .slice(0, 24)}》`,
      );
    parts.push(`主要报道${titles.join('、')}`);
  }
  parts.push(`共 ${items.length} 条报道`);
  return `${parts.join('，')}。`;
}

/** 单条舆情。标题可直接跳转原文，便于核实。 */
function NewsRow({ item, withSummary = false }) {
  const meta = sentimentOf(item.sentiment);
  const category = CATEGORY_BY_KEY.get(item.category);
  return (
    <article className={`news-row tone-${meta.tone}`}>
      <i className="news-dot" style={{ background: meta.color }} title={meta.label} />
      <div className="news-body">
        <a className="news-title" href={item.url} target="_blank" rel="noreferrer">
          {item.title}
        </a>
        {withSummary && item.summary ? <p className="news-summary">{item.summary}</p> : null}
        <div className="news-meta">
          <span className={`news-tag tag-${category?.tone || 'gray'}`}>
            {category?.label || '行业动态'}
          </span>
          <span>{item.source}</span>
          <span>{shortDate(item.publishedAt)}</span>
          {item.channel ? <span>{item.channel}</span> : null}
          <span className={`news-sentiment tone-${meta.tone}`}>{meta.label}</span>
        </div>
      </div>
    </article>
  );
}

/** 主题热度：按分类条目数排列，条宽表达占比。 */
function ThemeBars({ categories, total }) {
  const max = Math.max(1, ...categories.map((row) => row.count));
  return (
    <div className="theme-list">
      {categories.map((row) => (
        <div className="theme-row" key={row.key} title={row.hint}>
          <span className={`theme-name tag-${row.tone}`}>{row.label}</span>
          <span className="theme-bar" aria-label={`${row.label} ${row.count} 条，占 ${row.share}%`}>
            <i
              className={`bar-${row.tone}`}
              style={{ width: `${Math.max(8, (row.count / max) * 100)}%` }}
            />
          </span>
          <b>{row.count}</b>
          <em>{Math.round((row.count / Math.max(1, total)) * 100)}%</em>
        </div>
      ))}
    </div>
  );
}

/** 舆情维度版块：左侧一句话总结，右侧该维度新闻（默认 4 条，可展开），底部内容小结。 */
function DimensionBlock({ row, visible = 4 }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? row.items : row.items.slice(0, visible);
  return (
    <section className={`readout-dimension tone-${row.tone}`}>
      <header className="dimension-head">
        <b>{row.label}</b>
        <span>{row.count} 条</span>
        <small>{row.hint}</small>
        <MoreButton
          total={row.items.length}
          shown={visible}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
        />
      </header>
      <div className="dimension-body">
        <div className="dimension-aside">
          <p className="dimension-summary">{row.summary}</p>
          <p className="dimension-recap">
            <span>内容小结</span>
            {row.recap}
          </p>
        </div>
        <div className="dimension-news">
          <div className="news-list">
            {shown.length ? (
              shown.map((item) => <NewsRow item={item} key={item.id} />)
            ) : (
              <span className="report-empty-inline">本期该维度暂无有效条目。</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * 模块 01：本周研判（行业舆情研判报告）。
 * 有舆情快照时以舆情为主线、链上结构为印证；没有快照时回落到纯链上研判。
 */
function WeeklyReadout({ model, sentiment, industry = '储能产业' }) {
  const industryShort = String(industry).replace(/产业$/, '');

  if (!sentiment || !sentiment.meta.itemCount) {
    // 与储能同款版式：链数据充当主题分布与维度内容（舆情快照未接入的行业）。
    const scanRows = (model.scan?.rows || []).map((row) => ({
      ...row,
      topSector: row.topChild?.label || '',
    }));
    const scanTotal = scanRows.reduce((sum, row) => sum + (row.companyCount || 0), 0);
    const productTokens = model.signals?.productTokens || [];
    const watch = model.watch || [];
    const insights = model.readout?.insights || [];
    const listedTotal = model.masthead?.stats?.find((stat) => stat.key === 'listed')?.value ?? '—';

    return (
      <article className="report-panel report-brief report-readout">
        <SectionHeading
          eyebrow="01 / WEEKLY READOUT"
          title="本周研判"
          chip={`${industryShort}链数据摘要`}
          tone="green"
        />

        <div className="readout-top">
          <div className="report-brief-lead">
            <h2>{model.readout.headline}</h2>
            <p>{model.readout.lead}</p>
          </div>
          <div className="signal-block">
            <span className="signal-block-label">
              主题分布（{scanRows.length} 个一级环节 · 覆盖 {scanTotal} 家次）
            </span>
            <ThemeBars
              categories={toThemeRows(
                scanRows.map((row) => ({ label: row.label, count: row.companyCount })),
              )}
              total={scanTotal}
            />
          </div>
        </div>

        <div className="signal-block readout-companies">
          <span className="signal-block-label">重点关注上市企业（{watch.length} 家）</span>
          <CompanyChips
            companies={watch.map((item) => ({
              id: item.id,
              name: item.name,
              tier: item.tier,
              tierLabel: item.tierLabel,
              count: item.relationCount,
              title: `${item.level1} · ${item.region}`,
            }))}
            emptyText="暂无观察名单。"
          />
        </div>

        <div className="dimension-list">
          <CompaniesDimension
            tone="blue"
            summary={`按画像完整度与关系数优先排序，共 ${listedTotal} 家上市企业在链，适合作为拜访名单起点。`}
            recap={`涉及${watch
              .slice(0, 3)
              .map((item) => item.name)
              .join('、')}等企业；画像信息越完整，越适合优先走访。`}
            items={watch}
          />

          <StatDimension
            tone="orange"
            label="环节与梯队结构"
            countLabel={`${scanRows.length} 个一级环节`}
            summary={insights[0]?.title}
            recap={insights[1]?.title}
          >
            <div className="chain-scan-list">
              {scanRows.map((row) => (
                <ChainScanRow stat={row} maxCount={model.scan?.maxCompanyCount || 1} key={row.id} />
              ))}
            </div>
          </StatDimension>

          <StatDimension
            tone="teal"
            label="技术与产品信号"
            countLabel={`${productTokens.length} 个高频词`}
            summary={
              productTokens.length
                ? `「${productTokens[0].label}」是当前最高频的技术/产品词（${productTokens[0].count} 家企业提及），可作为客户沟通前的快速预判。`
                : '技术与产品字段待补充，补充后可形成字段热词与环节分布信号。'
            }
            recap={
              productTokens.length
                ? `高频词包括${productTokens
                    .slice(0, 3)
                    .map((token) => `「${token.label}」`)
                    .join('、')}等，结合环节分布可定位重点企业。`
                : '暂无可用技术信号。'
            }
          >
            <div className="report-signal-cloud">
              {(productTokens.length ? productTokens : [{ label: '待补技术字段', count: 0 }]).map(
                (token, index) => (
                  <span
                    className="report-signal-pill"
                    style={{ '--signal-accent': model.accent }}
                    key={`${token.label}-${index}`}
                  >
                    {token.label}
                    <b>{token.count}</b>
                  </span>
                ),
              )}
            </div>
          </StatDimension>
        </div>

        <footer className="readout-source">
          <span>
            数据来源：{industryShort}链入链数据（{scanRows.length} 个一级环节 ·{' '}
            {model.signals?.childNodeTotal ?? '—'} 个二级环节 · {listedTotal} 家上市企业）
          </span>
          <span>
            舆情快照未就绪（可执行 <code>pnpm prepare:sentiment</code>{' '}
            生成），当前以链上结构研判为主。
          </span>
        </footer>
      </article>
    );
  }

  const { meta, categories, byCategory, signals, riskNote, companies } = sentiment;

  // 八个维度：全量条目按分类分组；技术产品并入原「技术与产品信号」的信号条目，
  // 企业动态并入资本运作条目，避免漏新闻。
  const signalItems = (signals || []).flatMap((column) => column.items);
  const dimensionRows = READOUT_DIMENSIONS.map(({ key, label }) => {
    const categoryMeta = CATEGORY_BY_KEY.get(key);
    let items = [...(byCategory?.[key] || [])];
    if (key === 'tech') {
      const seen = new Set(items.map((item) => item.id));
      items = [...items, ...signalItems.filter((item) => !seen.has(item.id))];
    }
    if (key === 'company') items = [...items, ...(byCategory?.capital || [])];
    items = latestFirst(items);
    return {
      key,
      label,
      tone: categoryMeta?.tone || 'gray',
      hint: categoryMeta?.hint || '',
      count: items.length,
      summary: key === 'safety' ? dimensionSummary(items, riskNote) : dimensionSummary(items),
      recap: dimensionRecap(items),
      items,
    };
  });

  return (
    <article className="report-panel report-brief report-readout">
      <SectionHeading
        eyebrow="01 / WEEKLY READOUT"
        title="本周研判"
        chip={`行业舆情 · ${meta.itemCount} 条 · ${meta.windowLabel}`}
        tone="green"
      />

      <div className="readout-top">
        <div className="report-brief-lead">
          <h2>{sentiment.headline}</h2>
          <p>{sentiment.lead}</p>
        </div>
        <div className="signal-block">
          <span className="signal-block-label">
            主题分布（{categories.length} 类 · 舆情共 {meta.itemCount} 条）
          </span>
          <ThemeBars categories={categories} total={meta.itemCount} />
        </div>
      </div>

      <div className="signal-block readout-companies">
        <span className="signal-block-label">舆情涉及产业链上的企业（{companies.length} 家）</span>
        <div className="company-chips">
          {companies.length ? (
            companies.map((company) => (
              <span className="company-chip" key={company.name} title={company.level1}>
                <b>{company.name}</b>
                {company.tierLabel ? (
                  <em className={`tier-chip tier-${company.tier}`}>{company.tierLabel}</em>
                ) : null}
                <i>{company.count}</i>
              </span>
            ))
          ) : (
            <p className="report-empty-inline">本期舆情未命中链上上市企业简称。</p>
          )}
        </div>
      </div>

      <div className="dimension-list">
        {dimensionRows.map((row) => (
          <DimensionBlock row={row} key={row.key} />
        ))}
      </div>

      <footer className="readout-source">
        <span>
          数据来源：{meta.sources.map((source) => `${source.name} ${source.count} 条`).join('、')}
          （共 {meta.sources.length} 家 · 抓取于{' '}
          {meta.generatedAt ? meta.generatedAt.slice(0, 10) : '本期'}）
        </span>
        <span>
          规则化分类与情绪判定，仅作行业舆情方向参考，不构成投资或授信建议；原文链接可点击核对。
        </span>
      </footer>
    </article>
  );
}

function StorageReport({ model, sentiment }) {
  const { masthead, footer } = model;

  return (
    <>
      <section className="report-masthead">
        <div className="report-masthead-main">
          <div className="report-kicker">本周产业链周报</div>
          <div className="report-title-row">
            <div>
              <h1>{masthead.industry}</h1>
              <p>{masthead.subtitle}</p>
            </div>
          </div>
          <div className="report-stat-strip">
            {masthead.stats.map((stat) => (
              <div className="report-stat" key={stat.key}>
                <span>{stat.label}</span>
                <b>
                  {stat.value}
                  <em>{stat.unit}</em>
                </b>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="report-band">
        <WeeklyReadout model={model} sentiment={sentiment} industry={masthead.industry} />
      </section>

      <footer className="report-footer">
        <span>{sentiment ? footer.scope : footer.scopeChain || footer.scope}</span>
        <span>{footer.note}</span>
      </footer>
    </>
  );
}

/* ---------------- 页面 ---------------- */

export default function WeeklyReportPage({ data, selectedIndustry = '集成电路' }) {
  // 走链驱动分支的行业：储能产业与算力产业（其余行业仍走通用的行业快照分支）。
  const isChainReport = Boolean(CHAIN_URL_BY_INDUSTRY[selectedIndustry]);
  const model = useMemo(
    () => buildIndustrySnapshot(data, selectedIndustry),
    [data, selectedIndustry],
  );
  const weekRange = useMemo(() => getWeekRange(), []);
  const { chain: storageChain, error: storageError } = useChainData(
    selectedIndustry,
    isChainReport,
  );
  // 三个链驱动行业都有各自的舆情快照，共用储能的 8 维度研判版式。
  const sentimentPayload = useIndustrySentimentData(selectedIndustry, isChainReport);
  const storageModel = useMemo(
    () =>
      isChainReport ? buildStorageWeeklyModel(storageChain, weekRange, selectedIndustry) : null,
    [isChainReport, storageChain, weekRange, selectedIndustry],
  );
  // 舆情条目里的企业识别依赖链上企业清单，因此等链数据到位后再聚合研判。
  const sentimentDigest = useMemo(
    () =>
      sentimentPayload
        ? buildSentimentDigest(sentimentPayload, { companies: storageChain?.companies || [] })
        : null,
    [sentimentPayload, storageChain],
  );

  if (isChainReport && !storageModel) {
    return (
      <main className="insight-page report-page">
        <section className="report-masthead">
          <div className="report-masthead-main">
            <div className="report-kicker">本周产业链周报</div>
            <div className="report-title-row">
              <div>
                <h1>{model.label}</h1>
                <p>
                  {weekRange} <b>·</b> 正在加载{selectedIndustry}入链数据
                </p>
              </div>
            </div>
          </div>
        </section>
        <section className="report-panel">
          <div className="report-empty">
            {storageError
              ? `${selectedIndustry}数据加载失败：${storageError}`
              : `正在加载${selectedIndustry}入链数据…`}
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="insight-page report-page">
      {storageModel ? (
        <StorageReport model={storageModel} sentiment={sentimentDigest} />
      ) : (
        <GenericReport model={model} weekRange={weekRange} />
      )}
    </main>
  );
}
