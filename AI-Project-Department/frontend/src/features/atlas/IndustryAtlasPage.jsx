import { useEffect, useMemo, useState } from 'react';
import { INDUSTRY_OPTIONS } from '../../chainPalette';
import { normalize } from '../../shared/text';
import CompanyDetailRail from '../company/CompanyDetailRail';
import { buildIndustryAtlasModel } from '../insights/industryModel';
import './atlas.css';

function regionLabelFor(company) {
  return (
    [company.region?.province, company.region?.city, company.region?.district]
      .filter(Boolean)
      .join(' · ') || '区域待补'
  );
}

function AtlasTertiaryNode({ node, index, active, showCompanies, onOpen, onOpenCompany }) {
  const pending = node.listedPending;
  // 每个二级环节默认只展示 20 家企业；超过 20 家时通过「更多 / 收起」局部展开。
  const [expanded, setExpanded] = useState(false);
  const companyLimit = 20;
  const hasMore = node.companies.length > companyLimit;
  const visibleCompanies = expanded ? node.companies : node.companies.slice(0, companyLimit);
  return (
    <div
      className={`ic-atlas-node-wrap ${active ? 'is-active' : ''} ${pending ? 'is-pending' : ''}`}
    >
      <button
        type="button"
        className="ic-atlas-node"
        style={{ '--atlas-node-color': node.color }}
        aria-expanded={active}
        aria-label={
          pending
            ? `${node.label}，暂无上市企业，${node.customerCount}家客户池企业，查看详情`
            : `${node.label}，${node.count}家上市企业，查看详情`
        }
        onClick={() => onOpen(node)}
      >
        <span className="ic-atlas-node-code">{String(index + 1).padStart(2, '0')}</span>
        <span className="ic-atlas-node-label">{node.label}</span>
        <span className="ic-atlas-node-count">
          <b>{node.count}</b>
          <small>家</small>
          {pending && <em>暂无上市样本</em>}
        </span>
      </button>
      {showCompanies && node.companies.length > 0 && (
        <div className="ic-atlas-company-list">
          <div className="ic-atlas-company-chips">
            {visibleCompanies.map((company) => (
              <button
                type="button"
                className="ic-atlas-company-chip"
                key={company.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenCompany(node, company);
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
              aria-expanded={expanded}
              onClick={(event) => {
                event.stopPropagation();
                setExpanded((value) => !value);
              }}
            >
              {expanded ? '收起' : '更多'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AtlasStageCard({ group, selectedNodeId, showCompanies, onOpen, onOpenCompany }) {
  return (
    <article className="ic-atlas-stage-card" style={{ '--atlas-stage-color': group.color }}>
      <header className="ic-atlas-stage-head">
        <span className="ic-atlas-stage-number">{group.code}</span>
        <div className="ic-atlas-stage-title">
          <small>{group.note}</small>
          <h3>{group.label}</h3>
        </div>
        <div className="ic-atlas-stage-total">
          <b>{group.count}</b>
          <span>家</span>
        </div>
      </header>
      <div className="ic-atlas-stage-meta">
        <span>{group.tertiary.length} 个二级环节</span>
      </div>
      <div className="ic-atlas-node-list">
        {group.tertiary.map((node, index) => (
          <AtlasTertiaryNode
            key={node.id}
            node={node}
            index={index}
            active={selectedNodeId === node.id}
            showCompanies={showCompanies}
            onOpen={onOpen}
            onOpenCompany={onOpenCompany}
          />
        ))}
      </div>
    </article>
  );
}

function AtlasStageRow({ groups, selectedNodeId, showCompanies, onOpen, onOpenCompany }) {
  // 列数 = 一级环节数量（集成电路 6、储能 7、生物医药 4…），全部并排一行；
  // 宽度由 CSS 等分，不做最小宽度限制，窄屏只压缩列宽而不横向溢出。
  return (
    <div className="ic-atlas-stage-row" style={{ '--atlas-cols': groups.length }}>
      {groups.map((group) => (
        <AtlasStageCard
          key={group.id}
          group={group}
          selectedNodeId={selectedNodeId}
          showCompanies={showCompanies}
          onOpen={onOpen}
          onOpenCompany={onOpenCompany}
        />
      ))}
    </div>
  );
}

function AtlasDetailDrawer({
  node,
  industryLabel,
  totalCompanies,
  onClose,
  onSelectCompany,
  onViewAnalysis,
}) {
  return (
    <aside
      className="ic-atlas-drawer"
      role="dialog"
      aria-modal="false"
      aria-label={`${node.label}详情`}
    >
      <div className="ic-atlas-drawer-top detail-header">
        <div className="ic-atlas-drawer-context">
          <span className="eyebrow">SECONDARY / 二级环节</span>
          <small>{node.secondaryLabel}</small>
        </div>
        <div className="ic-atlas-drawer-actions">
          {onViewAnalysis && (
            <button type="button" className="ic-atlas-analysis-button" onClick={onViewAnalysis}>
              查看行业分析
            </button>
          )}
          <button type="button" className="close-detail" aria-label="关闭详情" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
      <div className="ic-atlas-drawer-heading">
        <span>DETAIL VIEW / 详细信息</span>
        <h2>{node.label}</h2>
        <p>
          {node.listedPending
            ? `暂无上市企业样本 · ${node.customerCount} 家客户池企业（非上市）`
            : `${node.count} 家上市企业 · ${node.mappedCount} 家已落图`}
        </p>
      </div>
      <div className="ic-atlas-node-detail">
        <div className="ic-atlas-detail-metrics">
          <div>
            <b>{node.count}</b>
            <span>企业</span>
          </div>
          <div>
            <b>{node.mappedCount}</b>
            <span>已落图</span>
          </div>
        </div>
        <p className="ic-atlas-drawer-note">
          {node.listedPending
            ? `该环节在${industryLabel}清单中共 ${node.customerCount} 家企业，目前均为非上市主体，未纳入图谱的上市样本口径；授信与客户清单中可直接查看。`
            : `企业名单来自 ${industryLabel} 调研表，仅展示这 ${totalCompanies} 家上市企业研究对象；供应商、经销商和关联外部企业不会作为图谱节点出现。`}
        </p>
        <div className="ic-atlas-list-heading">
          <span>企业清单</span>
          <small>{node.listedPending ? '暂无上市样本' : '点击企业查看技术与产品'}</small>
        </div>
        <div className="ic-atlas-company-listing">
          {node.companies.length ? (
            node.companies.map((item) => (
              <button
                type="button"
                className="ic-atlas-company-row"
                key={item.id}
                onClick={() => onSelectCompany(item)}
              >
                <span>
                  <b>{item.name}</b>
                  <small>{regionLabelFor(item)}</small>
                </span>
                <strong>查看</strong>
              </button>
            ))
          ) : (
            <p className="ic-atlas-company-empty">该环节暂无可展示的上市企业。</p>
          )}
        </div>
      </div>
    </aside>
  );
}

export default function IndustryAtlasPage({
  data,
  selectedIndustry = INDUSTRY_OPTIONS[0],
  companyDetailPropsFor,
  focusLevel2,
  onViewAnalysis,
  followed,
  regionScope,
}) {
  const model = useMemo(
    () => buildIndustryAtlasModel(data, selectedIndustry),
    [data, selectedIndustry],
  );
  const [selectedNodeId, setSelectedNodeId] = useState('');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [showCompanies, setShowCompanies] = useState(true);
  const selectedNode = useMemo(
    () => model.tertiary.find((node) => node.id === selectedNodeId) || null,
    [model.tertiary, selectedNodeId],
  );
  const selectedCompany = useMemo(
    () => selectedNode?.companies.find((company) => company.id === selectedCompanyId) || null,
    [selectedCompanyId, selectedNode],
  );
  const selectedCompanyRelations = useMemo(() => {
    if (!selectedCompany) return [];
    const selectedName = normalize(selectedCompany.name);
    return (data.relations || []).filter(
      (relation) =>
        normalize(relation.from) === selectedName || normalize(relation.to) === selectedName,
    );
  }, [data.relations, selectedCompany]);

  useEffect(() => {
    if (selectedNodeId && !selectedNode) {
      setSelectedNodeId('');
      setSelectedCompanyId('');
    }
  }, [selectedNode, selectedNodeId]);

  useEffect(() => {
    setSelectedNodeId('');
    setSelectedCompanyId('');
  }, [selectedIndustry]);

  // 从「分析」页跳转过来时，定位到对应的二级环节节点。
  useEffect(() => {
    if (!focusLevel2) return;
    const target = model.tertiary.find((node) => node.label === focusLevel2);
    if (!target) return;
    setSelectedNodeId(target.id);
    setSelectedCompanyId('');
  }, [focusLevel2, model.tertiary]);

  useEffect(() => {
    if (!selectedNodeId) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setSelectedNodeId('');
      setSelectedCompanyId('');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedNodeId]);

  const openNode = (node) => {
    setSelectedNodeId(node.id);
    setSelectedCompanyId('');
  };
  const openCompany = (node, company) => {
    setSelectedNodeId(node.id);
    setSelectedCompanyId(company.id);
  };
  const closeDrawer = () => {
    setSelectedNodeId('');
    setSelectedCompanyId('');
  };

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
            <b>{model.secondary.length}</b> 个一级环节，
            <b>{model.tertiary.length}</b> 个二级环节
          </span>
        </div>
        <button
          type="button"
          className={`ic-atlas-toggle ${showCompanies ? 'active' : ''}`}
          aria-pressed={showCompanies}
          onClick={() => setShowCompanies((visible) => !visible)}
        >
          {showCompanies ? '收起企业名称' : '展开企业名称'}
        </button>
      </header>
      <section className="ic-atlas-graph-shell">
        <div className="ic-atlas-graph-scroll">
          <div className="ic-atlas-graph">
            <AtlasStageRow
              groups={model.secondary}
              selectedNodeId={selectedNodeId}
              showCompanies={showCompanies}
              onOpen={openNode}
              onOpenCompany={openCompany}
            />
          </div>
        </div>
        {selectedNode && !selectedCompany && (
          <AtlasDetailDrawer
            node={selectedNode}
            industryLabel={model.label}
            totalCompanies={model.companies.length}
            onClose={closeDrawer}
            onSelectCompany={(company) => setSelectedCompanyId(company.id)}
            onViewAnalysis={
              onViewAnalysis
                ? () => onViewAnalysis(selectedNode.secondaryLabel, selectedNode.label)
                : undefined
            }
          />
        )}
        {selectedNode && selectedCompany && (
          <CompanyDetailRail
            entity={selectedCompany}
            detailProps={{
              ...companyDetailPropsFor?.(selectedCompany, selectedCompanyRelations),
              // 关注状态由 App 级 useFollowedCompanies 统一管理，与授信卡 / 生态经营版面互通。
              follow: followed
                ? {
                    followed: followed.has(selectedCompany),
                    onToggle: () => followed.toggle(selectedCompany),
                  }
                : undefined,
            }}
            onClearSelection={closeDrawer}
            className="company-detail-rail--atlas ic-atlas-company-detail-rail"
          />
        )}
      </section>
    </main>
  );
}
