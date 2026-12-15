// 政策分析 · 政策库。跟随右上角产业链切换，展示对应链政策；解读提前做好，点开看原文。
// 数据源：优先读后端 policy.db，后端不可用时回落到内置 policyNewData.js。
import { useEffect, useMemo, useRef, useState } from 'react';
import { LEVELS, POLICIES as BUILTIN_POLICIES } from './policyNewData';
import { fetchPolicies, fetchFocusConfig, policyPdfUrl } from './policyBackend';
import PdfViewer from './PdfViewer';
import './policyNew.css';

const NATURES = ['支持鼓励', '准入约束', '市场机制', '安全监管', '金融工具'];
const USAGES = ['合规底线', '现金流测算', '绿色认定', '风险缓释'];
// 右上角产业链 → 政策链。无对应政策的产业链留空态。
const CHAIN_BY_INDUSTRY = {
  '储能产业': '储能',
  '电力装备（含储能）': '储能',
  '算力产业': '算力',
  '集成电路': '集成电路',
};
const PAGE_SIZE = 10;

// 重点省市/城市排序：优先从后端配置读取（整包携带 focus.json，改口径只换包不改代码）；
// 后端不可用或未配置时回落到下列内置默认，保证展示不受影响。
// 各链重点省市依头部企业分布 + 政策支持力度 + 产业体系综合评估得出。
const DEFAULT_FOCUS_PROVINCES = {
  '储能': ['广东', '江苏', '浙江', '福建'],
  '算力': ['广东', '北京', '江苏', '上海'],
  '集成电路': ['上海', '北京', '广东', '江苏'],
};

// 地级市重点排名：依头部企业与产业集群分布，按链、按省列出重点城市。
// 用于 03 组内城市下拉顺序，以及政策卡片的城市成组排序。
const DEFAULT_FOCUS_CITIES = {
  '储能': {
    '广东': ['深圳', '惠州', '东莞', '广州'],
    '江苏': ['常州', '盐城', '南京', '苏州'],
    '浙江': ['杭州', '宁波', '温州', '湖州'],
    '福建': ['宁德', '厦门', '福州'],
  },
  '算力': {
    '广东': ['韶关', '深圳', '广州'],
    '江苏': ['南京', '苏州', '无锡'],
  },
  '集成电路': {
    '广东': ['深圳', '广州', '珠海', '东莞'],
    '江苏': ['无锡', '苏州', '南京'],
    '浙江': ['杭州', '宁波', '绍兴'],
    '福建': ['厦门'],
  },
};

// 组内排序：国家总纲（十五五纲要）置顶；02 层重点区域（长三角）置顶；其余按年份由新到旧；同年保持稳定。
const FIVE_YEAR_PLAN = /国民经济和社会发展第十五个五年规划纲要/;
// 02 层长三角重点区域政策置顶（集成电路 G60、算力创新联合体与枢纽批复），避免被年份挤后。
const PINNED_L2 = new Set(['R05', 'C26', 'C39']);
const byRecency = (a, b) => {
  const ap = FIVE_YEAR_PLAN.test(a.title || '') ? 1 : 0;
  const bp = FIVE_YEAR_PLAN.test(b.title || '') ? 1 : 0;
  if (ap !== bp) return bp - ap;
  if (a.level === 2 && b.level === 2) {
    const aPin = PINNED_L2.has(a.id) ? 1 : 0;
    const bPin = PINNED_L2.has(b.id) ? 1 : 0;
    if (aPin !== bPin) return bPin - aPin;
  }
  return (Number(b.year) || 0) - (Number(a.year) || 0);
};

// 02/03 层按重点省市排名成组：先取政策命中的最高重点省市排名，重点省市之间按排名，
// 非重点省市排在重点之后并按主省市中文收敛，避免同一省市/区域的政策被年份打散。
// 组内仍用 byRecency（十五五置顶 + 年份由新到旧）。
const focusRankOf = (policy, focus) => {
  let best = Number.MAX_SAFE_INTEGER;
  (policy.regions || []).forEach((r) => {
    const i = focus.indexOf(r);
    if (i >= 0 && i < best) best = i;
  });
  return best;
};
const primaryRegionOf = (policy, focus) => {
  const regs = policy.regions || [];
  return regs.find((r) => focus.includes(r)) || regs[0] || '';
};
const byFocusThenRecency = (focus) => (a, b) => {
  const ra = focusRankOf(a, focus), rb = focusRankOf(b, focus);
  if (ra !== rb) return ra - rb;
  if (ra === Number.MAX_SAFE_INTEGER) {
    const pa = primaryRegionOf(a, focus), pb = primaryRegionOf(b, focus);
    if (pa !== pb) return pa.localeCompare(pb, 'zh');
  }
  return byRecency(a, b);
};

const str = (v) => (v == null ? '' : String(v).trim());

// 03 组专用：先按重点省市成组（省级政策），同组内地级市政策按重点城市排名排列。
// 省级政策（无 city）优先于该省的地级市政策；地级市之间按重点城市配置排名，其余按中文。
const byProvinceThenCity = (focus, cityMap) => (a, b) => {
  const ra = focusRankOf(a, focus), rb = focusRankOf(b, focus);
  if (ra !== rb) return ra - rb;
  // 同一省内：省级政策（无 city）排在前面，地级市政策随后。
  const ca = str(a.city), cb = str(b.city);
  if (!ca && cb) return -1;
  if (ca && !cb) return 1;
  if (ca && cb) {
    const provinces = a.regions || b.regions || [];
    let ordered = [];
    for (const pv of provinces) { const list = cityMap[pv]; if (list) { ordered = list; break; } }
    const ia = ordered.indexOf(ca), ib = ordered.indexOf(cb);
    const ka = ia < 0 ? Number.MAX_SAFE_INTEGER : ia;
    const kb = ib < 0 ? Number.MAX_SAFE_INTEGER : ib;
    if (ka !== kb) return ka - kb;
    if (ka === Number.MAX_SAFE_INTEGER && ca !== cb) return ca.localeCompare(cb, 'zh');
  }
  return byRecency(a, b);
};

// 原文统一走后端接口（PDF 存于 policy.db），文件名中含中文与 / 由接口逐段处理。
const pdfUrl = (name) => policyPdfUrl(name);

function Chip({ children, tone = '' }) {
  return <span className={`pn-chip ${tone}`}>{children}</span>;
}

function PolicyCard({ policy, onOpen }) {
  return (
    <li className="pn-policy-card">
      <button type="button" className="pn-policy-main" onClick={() => onOpen(policy)}>
        <span className="pn-policy-head">
          <b>{policy.title}</b>
          <span className="pn-pdf-flag">原文附件</span>
        </span>
        <span className="pn-policy-meta">{policy.issuer} · {policy.docNo} · {policy.year}{(policy.regions || []).length ? ` · ${policy.regions.join('、')}` : ' · 全国适用'}{policy.city ? ` · ${policy.city}市` : ''}</span>
        <span className="pn-policy-brief">{policy.brief}</span>
        <span className="pn-policy-tags">
          <Chip tone="nature">{policy.nature}</Chip>
          <Chip tone="usage">{policy.usage}</Chip>
        </span>
      </button>
      <a className="pn-open-pdf" href={pdfUrl(policy.pdf)} target="_blank" rel="noreferrer" title="在新标签打开政策原文">
        查看原文
      </a>
    </li>
  );
}

function DetailPanel({ policy, onClose }) {
  if (!policy) return null;
  return (
    <div className="pn-detail-backdrop" onClick={onClose} role="presentation">
      <aside className="pn-detail" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="政策详情">
        <header className="pn-detail-head">
          <div>
            <span className="pn-detail-eyebrow">{LEVELS.find((l) => l.key === policy.level)?.label}</span>
            <h2>{policy.title}</h2>
            <p>{policy.issuer} · {policy.docNo} · {policy.year}</p>
          </div>
          <button type="button" className="pn-detail-close" onClick={onClose} aria-label="关闭">×</button>
        </header>
        <div className="pn-detail-tags">
          <Chip tone="nature">{policy.nature}</Chip>
          <Chip tone="usage">{policy.usage}</Chip>
        </div>
        <section className="pn-detail-section pn-detail-brief">
          <h3>简要解读</h3>
          <p>{policy.brief}</p>
        </section>
        <section className="pn-detail-section">
          <h3>政策要点</h3>
          <ul>{policy.points.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </section>
        <section className="pn-detail-section">
          <h3>授信提示</h3>
          <p>{policy.credit}</p>
        </section>
        <section className="pn-detail-section">
          <h3>适用业务场景</h3>
          <div className="pn-scenes">{policy.scenes.map((s, i) => <Chip key={i}>{s}</Chip>)}</div>
        </section>
        <section className="pn-detail-section">
          <h3>口径与边界</h3>
          <p>{policy.clauses}</p>
        </section>
        <section className="pn-detail-section pn-detail-source">
          <h3>原文与来源</h3>
          <PdfViewer url={pdfUrl(policy.pdf)} fileName={policy.title} />
          {policy.source && !String(policy.source).startsWith('待') && (
            <p className="pn-pdf-name">来源：{policy.source}</p>
          )}
        </section>
      </aside>
    </div>
  );
}

// 层级分组：组内超过一页时显示翻页器，仅换本组卡片，整页仍连续下滚。
// 省市切换放在「03 省市落地配套」分组头部，只作用于这一组。
function LevelGroup({ group, province, city, setProvince, setCity, provinceOptions, cityOptions }) {
  const [page, setPage] = useState(1);
  const total = Math.max(1, Math.ceil(group.items.length / PAGE_SIZE));
  const current = Math.min(page, total);
  const items = group.items.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  // 筛选导致条数变化时，把页码收敛回有效范围。
  useEffect(() => { if (page > total) setPage(total); }, [page, total]);

  return (
    <div className="pn-level-group">
      <div className="pn-level-head">
        <b>{group.key.toString().padStart(2, '0')} {group.label}</b>
        <span>{group.sub} · {group.items.length} 份</span>
        {group.key === 3 && (
          <div className="pn-level-region">
            <span>落地省市</span>
            <select
              className="pn-level-region-select"
              aria-label="落地省份"
              value={province}
              onChange={(e) => { setProvince(e.target.value); setCity(''); }}
            >
              <option value="">全部省市</option>
              {provinceOptions.map((r) => <option value={r} key={r}>{r}</option>)}
            </select>
            <select
              className="pn-level-region-select"
              aria-label="落地地市"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              disabled={!province || !cityOptions.length}
              title={province ? `${province} · 地级市` : '请先选择省份'}
            >
              <option value="">{province ? '全省（全部）' : '全部地市'}</option>
              {cityOptions.map((c) => <option value={c} key={c}>{c}</option>)}
            </select>
          </div>
        )}
      </div>
      <ul className="pn-policy-list">
        {items.map((p) => <PolicyCard key={p.id} policy={p} onOpen={group.onOpen} />)}
      </ul>
      {total > 1 && (
        <div className="pn-group-pager">
          <button type="button" disabled={current <= 1} onClick={() => setPage(current - 1)}>上一页</button>
          <span>第 <b>{current}</b> / {total} 页</span>
          <button type="button" disabled={current >= total} onClick={() => setPage(current + 1)}>下一页</button>
        </div>
      )}
    </div>
  );
}

export default function PolicyNewPage({ selectedIndustry = '' }) {
  const chain = CHAIN_BY_INDUSTRY[selectedIndustry] || '';
  // 政策数据：先用内置数据即时渲染，再由后端数据覆盖；后端失败保持内置数据。
  const [policies, setPolicies] = useState(BUILTIN_POLICIES);
  const [reloadKey, setReloadKey] = useState(0);
  // 排序配置：先用内置默认，再由后端配置覆盖（整包携带 focus.json）。
  const [focusProvinces, setFocusProvinces] = useState(DEFAULT_FOCUS_PROVINCES);
  const [focusCities, setFocusCities] = useState(DEFAULT_FOCUS_CITIES);

  useEffect(() => {
    let alive = true;
    fetchPolicies()
      .then((rows) => { if (alive && Array.isArray(rows) && rows.length) setPolicies(rows); })
      .catch(() => { /* 后端不可用，保留内置数据 */ });
    return () => { alive = false; };
  }, [reloadKey]);

  useEffect(() => {
    let alive = true;
    fetchFocusConfig()
      .then((res) => {
        if (!alive || !res || !res.configured || !res.config) return;
        const cfg = res.config;
        if (cfg.provinces && typeof cfg.provinces === 'object') setFocusProvinces(cfg.provinces);
        if (cfg.cities && typeof cfg.cities === 'object') setFocusCities(cfg.cities);
      })
      .catch(() => { /* 后端不可用，保留内置排序 */ });
    return () => { alive = false; };
  }, [reloadKey]);

  // 顶栏管理面板改动政策后广播事件，这里重新拉取，保证页面与管理结果一致。
  useEffect(() => {
    const onChange = () => setReloadKey((k) => k + 1);
    window.addEventListener('policy-changed', onChange);
    return () => window.removeEventListener('policy-changed', onChange);
  }, []);

  const chainPolicies = useMemo(() => policies.filter((p) => p.chain === chain), [chain, policies]);
  const provinceOptions = useMemo(() => {
    const set = new Set();
    chainPolicies.filter((p) => p.level === 3).forEach((p) => (p.regions || []).forEach((r) => set.add(r)));
    // 统一口径：重点省市按评估排名从上到下，非重点省市按中文排在后面。
    // 1218 精简版只有重点省市 → 全部按排名展示；全量版含其它省市 → 重点在前、其余在后，两版兼容。
    const focus = focusProvinces[chain] || [];
    const rank = (r) => { const i = focus.indexOf(r); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    return [...set].sort((a, b) => {
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.localeCompare(b, 'zh');
    });
  }, [chainPolicies, chain, focusProvinces]);

  const [level, setLevel] = useState('all');
  const [nature, setNature] = useState('');
  const [usage, setUsage] = useState('');
  const [province, setProvince] = useState('');
  const [city, setCity] = useState('');
  const [keyword, setKeyword] = useState('');

  // 省份选中后，地市下拉只列该省有政策的地级市，按重点城市排名排序。
  const cityOptions = useMemo(() => {
    if (!province) return [];
    const set = new Set();
    chainPolicies.filter((p) => p.level === 3 && p.city && (p.regions || []).includes(province))
      .forEach((p) => set.add(p.city));
    const focus = (focusCities[chain] || {})[province] || [];
    const rank = (c) => { const i = focus.indexOf(c); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    return [...set].sort((a, b) => {
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.localeCompare(b, 'zh');
    });
  }, [chainPolicies, chain, province, focusCities]);
  const [selected, setSelected] = useState(null);
  const pageRef = useRef(null);

  // 产业链切换：清掉旧链的筛选，回到列表顶部。
  useEffect(() => {
    setLevel('all'); setNature(''); setUsage(''); setProvince(''); setCity('');
    setKeyword(''); setSelected(null);
    if (pageRef.current) pageRef.current.scrollTop = 0;
  }, [chain]);

  const pdfCount = chainPolicies.filter((p) => p.pdf).length;

  const filtered = useMemo(() => {
    const kw = keyword.trim();
    return chainPolicies.filter((p) => {
      if (level !== 'all' && p.level !== Number(level)) return false;
      if (nature && p.nature !== nature) return false;
      if (usage && p.usage !== usage) return false;
      // 省市切换只收窄 03 省市落地配套；国家顶层、区域监管、金融工具不受影响。
      if (province && p.level === 3 && !(p.regions || []).includes(province)) return false;
      // 选了具体地级市：只保留该市的地级市政策；选省不选市 = 全省全部（含省级与各地市）。
      if (province && city && p.level === 3 && str(p.city) !== city) return false;
      if (kw && !`${p.title}${p.docNo}${p.issuer}${p.brief}${str(p.city)}`.includes(kw)) return false;
      return true;
    });
  }, [chainPolicies, level, nature, usage, province, city, keyword]);

  const grouped = useMemo(() => {
    const focus = focusProvinces[chain] || [];
    const cityMap = focusCities[chain] || {};
    return LEVELS
      .map((l) => {
        // 02 区域监管细则按重点省市排名；03 省市落地配套按省排名 + 地级市重点排名；
        // 01 国家层、04 金融层维持年份排序。
        let sorter = byRecency;
        if (l.key === 2) sorter = byFocusThenRecency(focus);
        if (l.key === 3) sorter = byProvinceThenCity(focus, cityMap);
        return { ...l, items: filtered.filter((p) => p.level === l.key).sort(sorter), onOpen: setSelected };
      })
      .filter((g) => g.items.length);
  }, [filtered, chain, focusProvinces, focusCities]);

  const resetFilters = () => {
    setLevel('all'); setNature(''); setUsage(''); setProvince(''); setCity(''); setKeyword('');
  };
  const changeFilter = (setter, value) => setter(value);

  return (
    <main className="pn-page" ref={pageRef}>
      <header className="pn-toolbar">
        <div className="pn-title-lockup">
          <span className="pn-canvas-eyebrow">POLICY LIBRARY</span>
          <strong>政策分析</strong>
        </div>
      </header>

      <div className="pn-canvas">
        <div className="pn-canvas-head">
          <div className="pn-canvas-headline">
            <div className="pn-canvas-title">
              <span className="pn-canvas-eyebrow">POLICY LIBRARY</span>
              <h2>{chain ? `${chain}政策库` : '政策库'}</h2>
              <p>覆盖国家顶层、区域监管、省市配套与金融工具四类政策，逐条附授信解读与原文附件。</p>
            </div>
            <div className="pn-canvas-metrics">
              <div><span>政策总量</span><b>{chainPolicies.length}</b></div>
              <div><span>层级</span><b>{LEVELS.length}</b></div>
              <div><span>原文附件</span><b>{pdfCount}</b></div>
            </div>
          </div>
        </div>

        <div className="pn-canvas-body">
          <section id="pn-library" className="pn-panel pn-library">
            {!chain ? (
              <div className="pn-empty pn-chain-empty">当前产业链暂无政策收录。</div>
            ) : (
              <>
                <div className="pn-filters">
                  <input
                    className="pn-search"
                    type="search"
                    placeholder="检索政策名称 / 文号 / 发文机构"
                    value={keyword}
                    onChange={(e) => changeFilter(setKeyword, e.target.value)}
                  />
                  <div className="pn-filter-group">
                    <span>层级</span>
                    <button type="button" className={String(level) === 'all' ? 'is-active' : ''} onClick={() => changeFilter(setLevel, 'all')}>全部</button>
                    {LEVELS.map((l) => <button type="button" key={l.key} className={Number(level) === l.key ? 'is-active' : ''} onClick={() => changeFilter(setLevel, l.key)}>{l.label}</button>)}
                  </div>
                  <div className="pn-filter-group">
                    <span>性质</span>
                    {NATURES.map((n) => <button type="button" key={n} className={nature === n ? 'is-active' : ''} onClick={() => changeFilter(setNature, nature === n ? '' : n)}>{n}</button>)}
                  </div>
                  <div className="pn-filter-group">
                    <span>用途</span>
                    {USAGES.map((u) => <button type="button" key={u} className={usage === u ? 'is-active' : ''} onClick={() => changeFilter(setUsage, usage === u ? '' : u)}>{u}</button>)}
                  </div>
                  <button type="button" className="pn-reset" onClick={resetFilters}>清除筛选</button>
                </div>

                <div className="pn-result-count">检索结果 <b>{filtered.length}</b> 份</div>

                {grouped.map((g) => (
                  <LevelGroup
                    key={g.key}
                    group={g}
                    province={province}
                    city={city}
                    setProvince={setProvince}
                    setCity={setCity}
                    provinceOptions={provinceOptions}
                    cityOptions={cityOptions}
                  />
                ))}
                {!grouped.length && <p className="pn-empty">当前筛选条件下暂无匹配政策，请调整筛选条件。</p>}
              </>
            )}
          </section>
        </div>
      </div>

      <DetailPanel policy={selected} onClose={() => setSelected(null)} />
    </main>
  );
}
