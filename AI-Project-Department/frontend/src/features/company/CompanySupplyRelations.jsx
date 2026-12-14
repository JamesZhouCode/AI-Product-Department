import { useEffect, useState } from 'react';
import { normalize } from '../../shared/text.js';
import { buildSupplyRelationGroups, RELATION_PEER_LIMIT } from './companyRelationPeers.js';

function ChainBadge({ onChain }) {
  return (
    <i className={`relation-chain-badge ${onChain ? '' : 'is-off'}`}>
      <span aria-hidden="true" />
      {onChain ? '链上' : '非链上'}
    </i>
  );
}

// 关系行主体：企业名 + 链上 / 非链上标识 + 一行摘要（条数、层级、定位状态、来源）。
// 方向（客户 / 供应商）由所在分组标题交代，行内不再重复。
function RelationBody({ peer, mappedNames }) {
  const located = mappedNames?.has(normalize(peer.peer));
  const meta = [
    `${peer.relations.length} 条关系`,
    ...(peer.onChain
      ? [
          peer.depths.length ? `第 ${peer.depths.join('/')} 层` : '',
          located ? '地图已定位' : '位置待补',
          peer.sources.join('、'),
        ]
      : ['链外企业 · 无坐标']),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span className="relation-body">
      <b>
        {peer.peer}
        <ChainBadge onChain={peer.onChain} />
      </b>
      <small>{meta}</small>
    </span>
  );
}

/**
 * 客户信息卡「供销关系」：客户 / 供应商两组分别展示。
 *
 * 每组内部链上对端在前、链外对端在后，默认各展示 10 条，超出后出现「更多」。
 * 链上对端点得开信息卡（与地图点位同一家企业）；链外对端没有经纬度、
 * 也不在链上企业清单里，只做只读展示，因此不用按钮渲染。
 */
export default function CompanySupplyRelations({
  entityName,
  relations = [],
  offChainRelations = [],
  mappedNames,
  onSelectRelation,
}) {
  // 每组各自记忆展开状态：客户展开后不影响供应商那一组。
  const [expanded, setExpanded] = useState({});
  useEffect(() => setExpanded({}), [entityName]);

  const { groups, summary } = buildSupplyRelationGroups({
    relations,
    offChainRelations,
    entityName,
  });

  return (
    <section
      className="detail-section supply-relations"
      data-testid="company-supply-relations"
      aria-label="供销关系"
    >
      <div className="section-title">
        <span>供销关系</span>
        <em>
          链上 {summary.onChainCount} 家 · 链外 {summary.offChainCount} 家 ·{' '}
          {summary.totalRelations} 条
        </em>
      </div>
      {summary.peerCount ? (
        <div className="relation-groups">
          {groups.map((group) => {
            const showAll = Boolean(expanded[group.key]);
            const visiblePeers = showAll ? group.peers : group.peers.slice(0, RELATION_PEER_LIMIT);
            return (
              <section className={`relation-group is-${group.key}`} key={group.key}>
                <div className="relation-group-head">
                  <b>{group.title}</b>
                  <span>{group.hint}</span>
                  <em>
                    {group.peers.length} 家 · {group.totalRelations} 条
                  </em>
                </div>
                {group.peers.length ? (
                  <>
                    <div
                      className={`relation-list relation-peer-list ${showAll ? 'is-expanded' : ''}`}
                    >
                      {visiblePeers.map((peer) => {
                        const metaText = `${peer.peer} · ${peer.relations.length} 条关系${
                          peer.sources.length ? ` · 来源：${peer.sources.join('、')}` : ''
                        }`;
                        const ariaLabel = `${group.title} ${peer.peer}（${
                          peer.onChain ? '链上企业' : '链外企业'
                        }）`;
                        return peer.onChain ? (
                          <button
                            type="button"
                            className={`relation-row is-onchain is-${group.key}`}
                            key={peer.key}
                            onClick={() => onSelectRelation?.(peer.peer)}
                            title={metaText}
                            aria-label={ariaLabel}
                            data-on-chain="true"
                          >
                            <RelationBody peer={peer} mappedNames={mappedNames} />
                            <span className="arrow" aria-hidden="true">
                              ↗
                            </span>
                          </button>
                        ) : (
                          <div
                            className={`relation-row is-offchain is-${group.key}`}
                            key={peer.key}
                            title={`${metaText} · 不在链上企业清单内，无法打开信息卡`}
                            data-on-chain="false"
                          >
                            <RelationBody peer={peer} mappedNames={mappedNames} />
                          </div>
                        );
                      })}
                    </div>
                    {group.peers.length > RELATION_PEER_LIMIT && (
                      <div className="relation-more">
                        <button
                          type="button"
                          className="relation-more-btn"
                          aria-expanded={showAll}
                          onClick={() =>
                            setExpanded((current) => ({
                              ...current,
                              [group.key]: !current[group.key],
                            }))
                          }
                        >
                          {showAll ? '收起' : `更多（共 ${group.peers.length} 家）`}
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  // 企业关系表里不少企业只披露了一个方向（有客户无供应商、或有经销商无客户），
                  // 这时不是「没有关系」，而是该方向的数据还在补充，因此不写「暂无」。
                  <div className="muted">数据搜集中</div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="muted">数据搜集中</div>
      )}
    </section>
  );
}
