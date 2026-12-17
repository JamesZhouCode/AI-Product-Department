import { useEffect, useMemo, useState } from 'react';
import { INDUSTRY_OPTIONS, industryGroupFor } from '../../chainPalette';
import { normalize } from '../../shared/text';
import CompanyDetailRail from '../company/CompanyDetailRail';
import { useOffChainRelations } from '../map/useOffChainRelations';
import { buildIndustryAtlasModel } from '../insights/industryModel';
import './atlas.css';

function AtlasTertiaryNode({ node, code, expanded, onToggle, onOpenCompany }) {
  const pending = node.listedPending;
  // 展开后默认只展示 20 家企业；超过 20 家时通过「更多 / 收起」局部拉起剩余名单。
  const [showAll, setShowAll] = useState(false);
  const companyLimit = 20;
  const hasMore = node.companies.length > companyLimit;
  const visibleCompanies = showAll ? node.companies : node.companies.slice(0, companyLimit);
  const canExpand = node.companies.length > 0;
  return (
    <div
      className={`ic-atlas-node-wrap ${expanded ? 'is-expanded' : ''} ${pending ? 'is-pending' : ''}`}
    >
      <button
        type="button"
        className="ic-atlas-node"
        style={{ '--atlas-node-color': node.color }}
        aria-expanded={expanded}
        aria-label={
          pending
            ? `${node.label}，暂无上市企业，${node.customerCount}家客户池企业，点击展开`
            : `${node.label}，${node.count}家上市企业，点击${expanded ? '收起' : '展开'}企业名单`
        }
        onClick={() => onToggle(node)}
      >
        <span className="ic-atlas-node-caret" aria-hidden="true">
          {canExpand ? (expanded ? '▾' : '▸') : ''}
        </span>
        <span className="ic-atlas-node-code">{code}</span>
        <span className="ic-atlas-node-label">{node.label}</span>
        <span className="ic-atlas-node-count">
          <b>{node.count}</b>
          <small>家</small>
          {pending && <em>暂无上市样本</em>}
        </span>
      </button>
      {expanded && (
        <div className="ic-atlas-company-list">
          {canExpand ? (
            <>
              <div className="ic-atlas-company-chips">
                {visibleCompanies.map((company) => (
                  <button
                    type="button"
                    className="ic-atlas-company-chip"
                    key={company.id}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenCompany(company);
                    }}
                  >
                    {company.name}
                  </button>
                ))}
              </div>
              {hasMore && (
                <button
                  type="button"
                  className="ic-atlas-company-more"
                  aria-expanded={showAll}
                  onClick={(event) => {
                    event.stopPropagation();
                    setShowAll((value) => !value);
                  }}
                >
                  {showAll ? '收起' : '更多'}
                </button>
              )}
            </>
          ) : (
            <p className="ic-atlas-company-empty">
              该环节暂无上市样本，仅 {node.customerCount} 家客户池企业
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function AtlasStageCard({ group, collapsedNodeIds, onToggleNode, onOpenCompany }) {
  // 有三级环节的产业（集成电路）：按二级环节分组，组内列三级节点；
  // 没有三级的产业仍是一层节点列表，不额外包分组头。
  const nodeGroups = useMemo(() => {
    const nodes = group.tertiary || [];
    const hasTertiary = nodes.some((node) => node.tertiaryLabel);
    if (!hasTertiary) return [{ label: '', nodes, index: 0, pendingGroup: false }];
    // 按二级环节归组：同名二级即使中间被过滤掉几个三级节点也合并到同一组，
    // 组顺序取第一次出现的位置（即骨架表的二级顺序）。
    const buckets = new Map();
    const loose = [];
    nodes.forEach((node) => {
      if (!node.secondaryLabel) {
        loose.push(node);
        return;
      }
      if (!buckets.has(node.secondaryLabel)) buckets.set(node.secondaryLabel, []);
      buckets.get(node.secondaryLabel).push(node);
    });
    const groups = Array.from(buckets, ([label, groupNodes], index) => ({
      label,
      nodes: groupNodes,
      index,
      pendingGroup: false,
    }));
    // 没有三级环节的企业（挂在二级下）：统一放到最后，不单独占一个二级分组头。
    if (loose.length) {
      groups.push({ label: '', nodes: loose, index: groups.length, pendingGroup: true });
    }
    return groups;
  }, [group.tertiary]);
  const hasTertiary = nodeGroups.some((nodeGroup) => nodeGroup.label);
  // 环节计数按「二级分组 + 三级节点」两层分别统计：
  // 二级环节 = 有名字的分组数 + 直接挂在二级下的散点节点数（每个散点本身就是一个二级环节）；
  // 三级环节 = 真正细分到三级的节点数。
  const secondaryGroupCount = nodeGroups.filter((nodeGroup) => nodeGroup.label).length;
  const looseNodeCount = nodeGroups
    .filter((nodeGroup) => nodeGroup.pendingGroup)
    .reduce((total, nodeGroup) => total + nodeGroup.nodes.length, 0);
  const tertiaryNodeCount = (group.tertiary || []).filter((node) => node.tertiaryLabel).length;
  return (
    <article className="ic-atlas-stage-card" style={{ '--atlas-stage-color': group.color }}>
      <header className="ic-atlas-stage-head">
        <span className="ic-atlas-stage-number">{group.code}</span>
        <div className="ic-atlas-stage-title">
          <h3>{group.label}</h3>
        </div>
        <div className="ic-atlas-stage-total">
          <b>{group.count}</b>
          <span>家</span>
        </div>
      </header>
      {group.note && <p className="ic-atlas-stage-note">包含：{group.note}</p>}
      <div className="ic-atlas-stage-meta">
        {hasTertiary ? (
          <>
            <span>
              <b>{secondaryGroupCount + looseNodeCount}</b> 个二级环节
            </span>
            <span>
              <b>{tertiaryNodeCount}</b> 个三级环节
            </span>
          </>
        ) : (
          <span>
            <b>{group.tertiary.length}</b> 个二级环节
          </span>
        )}
      </div>
      {nodeGroups.map((nodeGroup, groupIndex) => (
        <section
          className={`ic-atlas-subgroup ${nodeGroup.pendingGroup ? 'is-pending-group' : ''}`}
          key={nodeGroup.label || `loose-${groupIndex}`}
        >
          {nodeGroup.label && (
            <header className="ic-atlas-subgroup-head">
              <span className="ic-atlas-subgroup-index">{nodeGroup.index + 1}</span>
              <b>{nodeGroup.label}</b>
            </header>
          )}
          {!nodeGroup.label && nodeGroup.pendingGroup && (
            <header className="ic-atlas-subgroup-head is-loose">
              <span>未细分到三级环节</span>
            </header>
          )}
          <div className="ic-atlas-node-list">
            {nodeGroup.nodes.map((node, nodeIndex) => (
              <AtlasTertiaryNode
                key={node.id}
                node={node}
                // 三级节点用「二级序号.三级序号」编号（1.1、1.2…）；
                // 直接挂在二级下的散点节点本身就是二级环节，接着分组序号往后编；
                // 没有三级环节的产业（储能 / 算力）仍用两位流水号。
                code={
                  !hasTertiary
                    ? String(nodeIndex + 1).padStart(2, '0')
                    : nodeGroup.pendingGroup
                      ? String(secondaryGroupCount + nodeIndex + 1)
                      : `${nodeGroup.index + 1}.${nodeIndex + 1}`
                }
                expanded={!collapsedNodeIds.has(node.id)}
                onToggle={onToggleNode}
                onOpenCompany={onOpenCompany}
              />
            ))}
          </div>
        </section>
      ))}
    </article>
  );
}

function AtlasStageRow({ groups, collapsedNodeIds, onToggleNode, onOpenCompany }) {
  // 列数 = 一级环节数量（集成电路 6、储能 7、生物医药 4…），全部并排一行；
  // 宽度由 CSS 等分，不做最小宽度限制，窄屏只压缩列宽而不横向溢出。
  return (
    <div className="ic-atlas-stage-row" style={{ '--atlas-cols': groups.length }}>
      {groups.map((group) => (
        <AtlasStageCard
          key={group.id}
          group={group}
          collapsedNodeIds={collapsedNodeIds}
          onToggleNode={onToggleNode}
          onOpenCompany={onOpenCompany}
        />
      ))}
    </div>
  );
}

export default function IndustryAtlasPage({
  data,
  loading = false,
  selectedIndustry = INDUSTRY_OPTIONS[0],
  companyDetailPropsFor,
  focusLevel2,
  followed,
  regionScope,
}) {
  const model = useMemo(
    () => buildIndustryAtlasModel(data, selectedIndustry),
    [data, selectedIndustry],
  );
  // 环节点击改为就地展开 / 收起企业名单：只记「已收起」的节点，
  // 默认全部展开，与之前的初始状态一致。
  const [collapsedNodeIds, setCollapsedNodeIds] = useState(() => new Set());
  const [selectedCompany, setSelectedCompany] = useState(null);
  const allExpanded = collapsedNodeIds.size === 0;
  const selectedCompanyRelations = useMemo(() => {
    if (!selectedCompany) return [];
    const selectedName = normalize(selectedCompany.name);
    return (data.relations || []).filter(
      (relation) =>
        normalize(relation.from) === selectedName || normalize(relation.to) === selectedName,
    );
  }, [data.relations, selectedCompany]);
  // 首屏 trim 包只带链内关系，链外客户 / 供应商按选中企业单独拉取，避免信息卡漏掉链外对端。
  const offChain = useOffChainRelations({
    industryId: industryGroupFor(selectedIndustry),
    companyName: selectedCompany?.name || '',
  });

  useEffect(() => {
    setCollapsedNodeIds(new Set());
    setSelectedCompany(null);
  }, [selectedIndustry]);

  // 从「分析」页跳转过来时，展开并高亮对应的二级环节节点。
  useEffect(() => {
    if (!focusLevel2) return;
    const target = model.tertiary.find((node) => node.label === focusLevel2);
    if (!target) return;
    setCollapsedNodeIds((previous) => {
      if (!previous.has(target.id)) return previous;
      const next = new Set(previous);
      next.delete(target.id);
      return next;
    });
    setSelectedCompany(null);
  }, [focusLevel2, model.tertiary]);

  useEffect(() => {
    if (!selectedCompany) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedCompany(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCompany]);

  const toggleNode = (node) => {
    setCollapsedNodeIds((previous) => {
      const next = new Set(previous);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };
  // 顶部按钮：任一环节收起时一键全部展开，否则一键全部收起。
  const toggleAllNodes = () => {
    setCollapsedNodeIds(allExpanded ? new Set(model.tertiary.map((node) => node.id)) : new Set());
  };
  const openCompany = (company) => setSelectedCompany(company);
  const closeCompany = () => setSelectedCompany(null);

  // 切产业时数据还在路上：此时 data 是空对象，直接渲染会先显示「0 家企业 / 0 个环节」，
  // 看起来像数据被清空。这里用骨架屏顶住，等 loading 结束再出真实内容。
  if (loading) {
    return (
      <main className="ic-atlas-page">
        <div className="ic-atlas-loading" role="status" aria-live="polite">
          <div className="ic-atlas-loading-head">
            <i className="ic-atlas-loading-spinner" aria-hidden="true" />
            <b>{selectedIndustry}数据加载中…</b>
            <span>正在读取企业信息表与产业链骨架表，首次切换约需数秒</span>
          </div>
          <div className="ic-atlas-loading-row" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, index) => (
              <div className="ic-atlas-loading-card" key={index}>
                <span className="ic-atlas-skeleton is-title" />
                <span className="ic-atlas-skeleton" />
                <span className="ic-atlas-skeleton is-short" />
                <span className="ic-atlas-skeleton" />
                <span className="ic-atlas-skeleton is-short" />
                <span className="ic-atlas-skeleton" />
              </div>
            ))}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="ic-atlas-page">
      {regionScope?.scope && (
        <div className="ic-atlas-region-notice" role="status">
          <b>区域筛选：{regionScope.scope}</b>
          <span>
            仅展示该区域企业 <b>{regionScope.matched}</b> 家 / 共 {regionScope.total} 家
          </span>
          {regionScope.missingScope ? (
            <em className="is-warning">当前数据源缺少「省」字段，无法按区域判断，已展示全部企业</em>
          ) : (
            regionScope.unknown > 0 && (
              <em className="is-warning">
                有 {regionScope.unknown} 家企业省份数据缺失，无法判断所属区域，未纳入本次筛选
              </em>
            )
          )}
          {regionScope.matched === 0 && !regionScope.missingScope && <em>该区域暂无可展示企业</em>}
        </div>
      )}
      <header className="ic-atlas-toolbar">
        <div className="ic-atlas-toolbar-summary">
          <b>{model.totalCompanies}</b> 家企业：
          {model.positionCounts.upstream +
            model.positionCounts.midstream +
            model.positionCounts.downstream >
          0 ? (
            <>
              上游 <b>{model.positionCounts.upstream}</b>，中游{' '}
              <b>{model.positionCounts.midstream}</b>，下游 <b>{model.positionCounts.downstream}</b>
            </>
          ) : (
            <>
              头部 <b>{model.tierCounts.leader}</b>，中部 <b>{model.tierCounts.core}</b>，尾部{' '}
              <b>{model.tierCounts.tail}</b>
            </>
          )}
          <span className="ic-atlas-summary-levels">
            <b>{model.secondary.length}</b> 个一级环节，<b>{model.sectorCount}</b> 个二级环节
            {model.hasTertiary && (
              <>
                ，<b>{model.tertiary.length}</b> 个三级环节
              </>
            )}
          </span>
        </div>
        <div className="ic-atlas-toolbar-actions">
          <button
            type="button"
            className={`ic-atlas-toggle ${allExpanded ? 'active' : ''}`}
            aria-pressed={allExpanded}
            onClick={toggleAllNodes}
          >
            {allExpanded ? '收起企业名称' : '展开企业名称'}
          </button>
        </div>
      </header>
      <section className="ic-atlas-graph-shell">
        <div className="ic-atlas-graph-scroll">
          <div className="ic-atlas-graph">
            <AtlasStageRow
              groups={model.secondary}
              collapsedNodeIds={collapsedNodeIds}
              onToggleNode={toggleNode}
              onOpenCompany={openCompany}
            />
          </div>
        </div>
        {selectedCompany && (
          <CompanyDetailRail
            entity={selectedCompany}
            detailProps={{
              ...companyDetailPropsFor?.(selectedCompany, selectedCompanyRelations, offChain.relations),
              // 关注状态由 App 级 useFollowedCompanies 统一管理，与授信卡 / 生态经营版面互通。
              follow: followed
                ? {
                    followed: followed.has(selectedCompany),
                    onToggle: () => followed.toggle(selectedCompany),
                  }
                : undefined,
            }}
            onClearSelection={closeCompany}
            className="company-detail-rail--atlas ic-atlas-company-detail-rail"
          />
        )}
      </section>
    </main>
  );
}
