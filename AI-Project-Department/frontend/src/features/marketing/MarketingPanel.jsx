import {
  MARKETING_EVENT_TYPES,
  MARKETING_STATUSES,
  MARKETING_STATUS_ORDER,
} from './marketingModel';
import './marketing.css';

// 企业详情 · 营销记录模块（客户营销点亮）。
// 只读展示营销基本信息 + 阶段 + 营销日志：营销数据以《企业营销信息表》为唯一来源，
// 页面内不再提供「新增营销记录」表单，避免两套口径打架。
// 「未营销」是表里查不到该企业的底态，不作为标记展示 —— 阶段清单里已经全是「未达成」。
// 「中收」同样不进详情卡：与地图图例、筛选下拉的口径保持一致，阶段清单只保留存款 / 贷款这类
// 有金额级别的里程碑，避免一个常年「未达成」的灰胶囊占位（表里的「存在中收」仍照常解析、落库）。

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

export default function MarketingPanel({ profile }) {
  if (!profile) return null;

  const status = MARKETING_STATUSES[profile.status] || MARKETING_STATUSES.none;
  // 未营销是底态、中收不进详情卡，两者都不展示标记（徽章 + 标题后缀都去掉），
  // 避免与「全是未达成」的阶段清单重复。
  const showStatus = status.key !== 'none' && status.key !== 'fee';
  const events = profile.events || [];
  const stages = MARKETING_STATUS_ORDER.filter((key) => key !== 'none' && key !== 'fee');
  const levels = profile.levels || {};
  const reachedStatuses = Array.isArray(profile.statuses) ? profile.statuses : [];
  // 阶段对应的级别（存款 / 贷款 / 中收才有级别，其他阶段不展示级别）。
  const levelFor = (key) => levels[key] || '';
  const primaryManager = profile.managers[0] || '—';
  const branchText = profile.branches.length ? profile.branches.join('、') : '—';
  const productText = profile.products.length ? profile.products.join('、') : '—';
  // 营销日志：一行一条（Excel 单元格内换行保留），单行长文本整体一处展示。
  const logLines = String(profile.log || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const titleMeta = [
    showStatus ? status.label : '',
    profile.fromTable ? '企业营销信息表' : '',
    profile.paused ? '已暂停' : '',
    profile.lost ? '已流失' : '',
    events.length ? `${events.length} 条` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section className="marketing-panel detail-section" aria-label="营销状态">
      <div className="section-title">
        <span>营销状态</span>
        {titleMeta && <em>{titleMeta}</em>}
      </div>
      {showStatus && (
        <div
          className="marketing-status-badge"
          style={{ '--marketing-color': status.color }}
          data-status={profile.status}
        >
          <i aria-hidden="true" />
          {status.label}
        </div>
      )}
      {profile.fromTable && (
        <ul className="marketing-stage-list" data-testid="company-marketing-stages">
          {stages.map((key) => {
            const reached = reachedStatuses.includes(key);
            const level = levelFor(key);
            return (
              <li
                key={key}
                className={reached ? 'reached' : ''}
                style={{ '--marketing-color': MARKETING_STATUSES[key].color }}
              >
                <i aria-hidden="true" />
                <b>{MARKETING_STATUSES[key].label}</b>
                <span>{reached ? (level ? `${level} 级` : '已达成') : '未达成'}</span>
              </li>
            );
          })}
        </ul>
      )}
      {logLines.length > 0 && (
        <div className="marketing-log" data-testid="company-marketing-log">
          <div className="marketing-log-head">
            <span>营销日志</span>
            <em>{profile.fromTable ? '取自《企业营销信息表》' : ''}</em>
          </div>
          {logLines.map((line, index) => (
            <p key={`${index}-${line.slice(0, 12)}`}>{line}</p>
          ))}
        </div>
      )}
      {events.length > 0 && (
        <>
          <div className="marketing-facts">
            <div>
              <span>首次营销</span>
              <b>{formatDateTime(profile.firstTime)}</b>
            </div>
            <div>
              <span>最近营销</span>
              <b>{formatDateTime(profile.lastTime)}</b>
            </div>
            <div>
              <span>主要客户经理</span>
              <b>{primaryManager}</b>
            </div>
            <div>
              <span>所属分支机构</span>
              <b>{branchText}</b>
            </div>
            <div className="wide">
              <span>营销产品</span>
              <b>{productText}</b>
            </div>
          </div>
          <ol className="marketing-timeline">
            {events.map((event) => {
              const type = MARKETING_EVENT_TYPES[event.eventType];
              return (
                <li key={event.eventId}>
                  <div className="marketing-event-head">
                    <b>{type?.label || event.eventType}</b>
                    <time>{formatDateTime(event.eventTime)}</time>
                    <span className="marketing-event-meta">
                      {event.managerName} · {event.branchName}
                    </span>
                  </div>
                  <p className="marketing-event-content">{event.marketingContent}</p>
                  <p className="marketing-event-result">
                    结果：{event.marketingResult}
                    {event.marketingProduct ? ` · 产品：${event.marketingProduct}` : ''}
                    {event.nextPlan ? ` · 计划：${event.nextPlan}` : ''}
                  </p>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {!logLines.length && !events.length && (
        <p className="marketing-empty">
          {profile.fromTable
            ? '企业营销信息表里暂无该企业的营销日志。'
            : '该企业暂未查询到有效营销记录。'}
        </p>
      )}
    </section>
  );
}
