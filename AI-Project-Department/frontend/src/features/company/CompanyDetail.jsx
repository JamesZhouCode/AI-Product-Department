import { useEffect, useState } from 'react';
import { chainColorFor, chainLabelFor } from '../../chainPalette';
import MarketingPanel from '../marketing/MarketingPanel';
import { relationDirection, relationPeer, isSupplyRelation } from '../map/mapFeatures';
import { isListedCompany, tagLabelFor } from '../map/mapTags';
import { companyQualificationTags } from '../../shared/qualifications.js';
import CompanyRelationsPanel from './CompanyRelationsPanel';
import CompanyTagEditor from './CompanyTagEditor';
import { formatMarketingTime, normalize } from '../../shared/text';
import './CompanyDetail.css';

function EmptyDetail({ total }) {
  return (
    <div className="empty-detail">
      <div className="empty-orbit">◎</div>
      <h3>未选择企业</h3>
      <p>点击地图点位或企业关系，查看企业详情与上下游。</p>
      <div className="detail-hint">
        <span>{total}</span> 家企业已进入图谱数据层
      </div>
    </div>
  );
}

function MarketingLogPanel({ entity, records = [], onAdd, onDelete }) {
  const [draft, setDraft] = useState('');

  useEffect(() => setDraft(''), [entity?.name]);

  const handleSubmit = (event) => {
    event.preventDefault();
    const value = draft.trim();
    if (!value || !entity?.name) return;
    onAdd?.(entity.name, value);
    setDraft('');
  };

  return (
    <section className="marketing-log detail-section">
      <div className="section-title">
        <span>营销记录</span>
        <em>{records.length} 条 · 自动保存</em>
      </div>
      <form className="marketing-log-form" onSubmit={handleSubmit}>
        <textarea
          className="marketing-log-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="记录本次营销进展、沟通内容或下一步动作"
          aria-label="输入营销记录"
        />
        <div className="marketing-log-actions">
          <small>仅保存在当前浏览器</small>
          <button type="submit" disabled={!draft.trim()}>
            保存记录
          </button>
        </div>
      </form>
      {records.length ? (
        <div className="marketing-log-list">
          {records.map((record) => (
            <article className="marketing-log-item" key={record.id}>
              <div className="marketing-log-item-head">
                <time dateTime={record.createdAt}>{formatMarketingTime(record.createdAt)}</time>
                <button
                  type="button"
                  aria-label={`删除 ${formatMarketingTime(record.createdAt)} 的营销记录`}
                  onClick={() => onDelete?.(entity.name, record.id)}
                >
                  删除
                </button>
              </div>
              <p>{record.text}</p>
            </article>
          ))}
        </div>
      ) : (
        <p className="marketing-log-empty">还没有营销记录，保存后会在这里持续保留。</p>
      )}
    </section>
  );
}

const PROFILE_ROWS = [
  { key: 'companyProfile', label: '公司简介' },
  { key: 'mainBusiness', label: '主营业务' },
  { key: 'actualController', label: '实控人' },
  { key: 'executives', label: '高管任职情况' },
];

function CompanyProfileSection({ entity }) {
  const [expanded, setExpanded] = useState({});
  useEffect(() => setExpanded({}), [entity?.name]);
  const rows = PROFILE_ROWS.map((row) => ({
    ...row,
    value: String(entity?.[row.key] || '').trim(),
  }));
  const hasData = rows.some((row) => row.value);
  return (
    <section
      className="company-profile-card"
      data-testid="company-profile-card"
      aria-label="企业档案信息"
    >
      <div className="company-profile-head">
        <div className="company-profile-heading">
          <span className="eyebrow">COMPANY PROFILE</span>
          <strong>企业档案信息</strong>
        </div>
        {hasData && (
          <small>来源：{entity?.source === '管理员上传 Excel' ? '上传 Excel' : '企业数据'}</small>
        )}
      </div>
      <div className="company-profile-list">
        {rows.map((row) => (
          <div className="company-profile-row" key={row.key}>
            <span className="company-profile-label">{row.label}</span>
            <div
              className={`company-profile-value ${expanded[row.key] ? 'is-expanded' : ''}`}
              data-testid={`company-profile-${row.key}`}
            >
              {row.value || <em>待补充</em>}
            </div>
            {row.value.length > 90 && (
              <button
                type="button"
                className="company-profile-toggle"
                aria-expanded={Boolean(expanded[row.key])}
                onClick={() =>
                  setExpanded((current) => ({ ...current, [row.key]: !current[row.key] }))
                }
              >
                {expanded[row.key] ? '收起' : '展开'}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function formatSharePct(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return /[%％]$/.test(text) ? text : `${text}%`;
}

function formatCapitalAmount(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const number = Number(text);
  if (!Number.isFinite(number)) return text;
  return `${number.toFixed(2).replace(/\.00$/, '')} 亿元`;
}

// 资本市场波动（上传的资本市场波动表）：只在该企业有事件时出现，
// 位置在营销记录之上，便于营销前先看融资 / 并购进展。
function CapitalMarketSection({ events }) {
  if (!Array.isArray(events) || !events.length) return null;
  return (
    <section
      className="capital-market-card detail-section"
      data-testid="company-capital-market"
      aria-label="资本市场波动"
    >
      <div className="section-title">
        <span>资本市场波动</span>
        <em>{events.length} 条 · 来源：资本市场波动表</em>
      </div>
      <div className="capital-market-list">
        {events.map((event, index) => (
          <div
            className="capital-market-row"
            key={event.id || `${event.type || 'event'}-${event.acceptedAt || index}`}
          >
            <span className="capital-market-type">{event.type || '资本事件'}</span>
            <div className="capital-market-body">
              <b>
                {[event.exchange, formatCapitalAmount(event.amount)].filter(Boolean).join(' · ') ||
                  '金额待披露'}
              </b>
              <small>
                {[
                  event.acceptedAt ? `受理 ${event.acceptedAt}` : '',
                  event.stockCode ? `代码 ${event.stockCode}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '受理日期待补充'}
              </small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// 参与重大项目（上传的项目信息表）：只在该企业有项目时出现，位于营销记录之上。
// 展示「项目类型（国家级/省级/专项项目）+ 项目名称 + 开始时间 + 备注」。
function MajorProjectSection({ projects }) {
  if (!Array.isArray(projects) || !projects.length) return null;
  return (
    <section
      className="major-project-card detail-section"
      data-testid="company-major-project"
      aria-label="参与重大项目"
    >
      <div className="section-title">
        <span>参与重大项目</span>
        <em>{projects.length} 项 · 来源：项目信息表</em>
      </div>
      <div className="capital-market-list">
        {projects.map((project, index) => (
          <div
            className="capital-market-row"
            key={project.id || `${project.projectName || 'project'}-${index}`}
          >
            <span className="major-project-type">{project.type || '项目'}</span>
            <div className="capital-market-body">
              <b>{project.projectName || '项目名称待补充'}</b>
              <small>
                {[project.startedAt ? `开始 ${project.startedAt}` : '', project.note || '']
                  .filter(Boolean)
                  .join(' · ') || '时间与备注待补充'}
              </small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// 股东信息：来自关系数据（股东表 / 十大股东明细），按持股比例取前 10 条大股东。
// 地图关系线不画股东数据，股东信息只在详情卡展示。
function ShareholdersSection({ shareholders }) {
  if (!shareholders?.length) return null;
  return (
    <section className="shareholders-card" data-testid="company-shareholders" aria-label="股东信息">
      <div className="company-profile-head">
        <div className="company-profile-heading">
          <span className="eyebrow">TOP SHAREHOLDERS</span>
          <strong>股东信息</strong>
        </div>
        <small>前 {shareholders.length} 大股东</small>
      </div>
      <div className="shareholders-list">
        {shareholders.map((row, index) => (
          <div className="shareholder-row" key={`${row.name}-${index}`}>
            <span className="shareholder-rank">{index + 1}</span>
            <span className="shareholder-body">
              <b>{row.name}</b>
              <small>
                {[
                  row.sharePct ? `持股 ${formatSharePct(row.sharePct)}` : '',
                  row.amount ? `出资 ${row.amount}` : '',
                  row.relDate || '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '持股比例待补充'}
              </small>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function CompanyDetail({
  entity,
  relationList,
  shareholders = [],
  mappedNames,
  marketingEnabled,
  marketingProfile,
  onSubmitMarketingEvent,
  marketingRecords,
  onAddMarketingRecord,
  onDeleteMarketingRecord,
  onSelectRelation,
  onTagsChange,
  follow,
  total,
}) {
  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  useEffect(() => setTagEditorOpen(false), [entity?.name]);
  if (!entity) return <EmptyDetail total={total} />;
  const locationVerified =
    entity.locationStatus === '已复核' || entity.locationStatus === 'verified';
  const regionalReference = entity.locationStatus === '区域参考';
  const entityTags = Array.isArray(entity.tags) ? entity.tags : [];
  // 企业资质：来自企业信息表 7 个「（是/否）」列，与手工标签分开展示（不可离线编辑）。
  const qualificationTags = companyQualificationTags(entity);
  // evidence 兼容：分片数据里可能是数组、字符串或对象，统一转成数组展示
  const evidenceList = Array.isArray(entity.evidence)
    ? entity.evidence
    : typeof entity.evidence === 'string' && entity.evidence.trim()
      ? [entity.evidence]
      : entity.evidence && typeof entity.evidence === 'object'
        ? Object.values(entity.evidence).filter((v) => typeof v === 'string' && v.trim())
        : [];
  // 链上关系只展示供销数据（客户/供应商）；股东投资信息在下方「股东信息」区块展示。
  const supplyRelations = relationList.filter(isSupplyRelation);
  const relationGroups = Array.from(
    supplyRelations
      .reduce((groups, relation) => {
        const peer = relationPeer(relation, entity.name);
        const key = normalize(peer);
        if (!groups.has(key)) groups.set(key, { peer, relations: [] });
        groups.get(key).relations.push(relation);
        return groups;
      }, new Map())
      .values(),
  );
  return (
    <div className="detail-content">
      <div className="detail-kicker">
        企业档案 · {isListedCompany(entity) ? '上市企业' : '非上市企业'}
      </div>
      <h2>{entity.name}</h2>
      <div className="detail-title-row">
        <div
          className="detail-sector"
          style={{
            '--chain-color': chainColorFor(entity.chain, entity.primaryIndustry),
          }}
        >
          <span className="detail-sector-chain">
            {chainLabelFor(entity.chain, entity.primaryIndustry)}
          </span>
          <span className="detail-sector-divider">/</span>
          <span className="detail-sector-sector" data-empty={entity.sector ? 'false' : 'true'}>
            {entity.sector || '细分环节待补齐'}
          </span>
        </div>
        {/* 关注入口：由调用方传入 follow 才出现（图谱 / 授信），状态由
            useFollowedCompanies 统一管理，与「生态经营」版面互通。 */}
        {follow && (
          <button
            type="button"
            className={`detail-follow ${follow.followed ? 'is-followed' : ''}`}
            aria-pressed={Boolean(follow.followed)}
            title={
              follow.followed
                ? '取消关注（生态经营版面同步移除）'
                : '关注该企业，纳入生态经营营销名单'
            }
            onClick={follow.onToggle}
          >
            {follow.followed ? '★ 已关注' : '☆ 关注'}
          </button>
        )}
      </div>
      <div className="tag-editor-shell">
        <div className="tag-row">
          {entityTags.length ? (
            entityTags.map((tag) => (
              <span className="tag" key={tag}>
                {tagLabelFor(tag)}
              </span>
            ))
          ) : (
            <span className="tag empty">暂无标签</span>
          )}
          <button
            type="button"
            className="tag-edit-button"
            aria-expanded={tagEditorOpen}
            onClick={() => setTagEditorOpen((open) => !open)}
          >
            {tagEditorOpen ? '收起' : '编辑标签'}
          </button>
        </div>
        {tagEditorOpen && (
          <CompanyTagEditor
            tags={entityTags}
            onSave={(nextTags) => {
              onTagsChange?.(entity.id, nextTags);
              setTagEditorOpen(false);
            }}
            onCancel={() => setTagEditorOpen(false)}
          />
        )}
      </div>
      {qualificationTags.length > 0 && (
        <div className="qual-row">
          <span className="qual-row-label">企业资质</span>
          {qualificationTags.map((tag) => (
            <span className="qual-chip" key={tag.key} title={tag.fullLabel}>
              {tag.label}
            </span>
          ))}
        </div>
      )}
      <CompanyProfileSection entity={entity} />
      {/* 股东信息：上传 Excel 数据源的企业在这里展示前 10 大股东；
          默认算力数据已有独立的「股权与实控人」面板，避免重复。 */}
      {entity?.source === '管理员上传 Excel' && <ShareholdersSection shareholders={shareholders} />}
      {!locationVerified && (
        <div
          className="detail-location-note"
          title={entity.locationSource || '位置来源待补充'}
          aria-label="企业位置提示"
        >
          位置：
          {!entity.location
            ? '暂无坐标'
            : regionalReference
              ? '区域参考'
              : entity.locationStatus === '候选'
                ? '候选点位'
                : '待复核'}
        </div>
      )}
      <div className="kv-grid">
        <div>
          <span>地址</span>
          <b>{entity.address || '待补充'}</b>
        </div>
        <div>
          <span>行政区划</span>
          <b>
            {[
              entity.region?.province,
              entity.region?.city,
              entity.region?.district,
              entity.region?.street,
            ]
              .filter(Boolean)
              .join(' · ') || '待补充'}
          </b>
        </div>
        <div>
          <span>核心技术</span>
          <b>{entity.coreTechnology || '待补充'}</b>
        </div>
        <div>
          <span>主要采购品</span>
          <b>{entity.procurement || '待补充'}</b>
        </div>
        <div>
          <span>主要产品</span>
          <b>{entity.products || '待补充'}</b>
        </div>
      </div>
      {/* 资本市场波动 / 参与重大项目：上传表里有该企业时展示，排在营销记录之前。 */}
      <CapitalMarketSection events={entity.capitalEvents} />
      <MajorProjectSection projects={entity.projectEvents} />
      {marketingEnabled && (
        <MarketingPanel
          companyId={entity.id}
          profile={marketingProfile}
          onSubmit={(draft) => onSubmitMarketingEvent?.(entity.id, draft)}
        />
      )}
      <MarketingLogPanel
        entity={entity}
        records={marketingRecords}
        onAdd={onAddMarketingRecord}
        onDelete={onDeleteMarketingRecord}
      />
      <div className="detail-section">
        <div className="section-title">
          <span>链上关系</span>
          <em>
            {relationGroups.length} 家 · {supplyRelations.length} 条关系
          </em>
        </div>
        {relationGroups.length ? (
          <div className="relation-list">
            {relationGroups.map((group) => {
              const types = Array.from(
                new Set(group.relations.map((relation) => relation.relationType)),
              );
              const depths = Array.from(
                new Set(group.relations.map((relation) => relation.depth)),
              ).sort((a, b) => a - b);
              const directionText = group.relations
                .map((relation) => {
                  const direction = relationDirection(relation);
                  return `${direction.label}：${direction.from} → ${direction.to}`;
                })
                .join('；');
              const sourceText = Array.from(
                new Set(group.relations.map((relation) => relation.source || '来源待补')),
              ).join('、');
              const mapStatus = mappedNames.has(normalize(group.peer)) ? '地图已定位' : '位置待补';
              return (
                <button
                  className="relation-row"
                  key={normalize(group.peer)}
                  onClick={() => onSelectRelation(group.peer)}
                  title={`${directionText} · ${sourceText}`}
                  aria-label={`${types.join('、')} ${group.peer} 第 ${depths.join('/')} 层`}
                >
                  <span className="relation-kinds">
                    {types.map((type) => (
                      <i className={`relation-kind ${type}`} key={type}>
                        {type}
                      </i>
                    ))}
                  </span>
                  <span className="relation-body">
                    <b>{group.peer}</b>
                    <small>
                      {types.join(' / ')} · {group.relations.length} 条关系 · 第 {depths.join('/')}{' '}
                      层 · {mapStatus} · {sourceText}
                    </small>
                  </span>
                  <span className="arrow">↗</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="muted">暂无链上关系</div>
        )}
      </div>
      <CompanyRelationsPanel entity={entity} />
      <div className="detail-section">
        <div className="section-title">
          <span>数据证据</span>
          <em>{evidenceList.length} 项</em>
        </div>
        <div className="evidence-list">
          {evidenceList.slice(0, 5).map((item, index) => (
            <span key={`${item}-${index}`}>{item}</span>
          ))}
          {!evidenceList.length && <span className="muted">待补来源</span>}
        </div>
      </div>
    </div>
  );
}
