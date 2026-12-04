import {
  MARKETING_EVENT_TYPES,
  MARKETING_STATUSES,
  MARKETING_STATUS_ORDER,
} from './marketingModel';
import './marketing.css';

// 企业详情 · 营销记录模块（客户营销点亮）。
// 只读展示营销基本信息 + 阶段 + 事件时间轴：营销数据以《企业营销信息表》为唯一来源，
// 页面内不再提供「新增营销记录」表单，避免两套口径打架。

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

export default function MarketingPanel({ profile }) {
  if (!profile) return null;

  const status = MARKETING_STATUSES[profile.status] || MARKETING_STATUSES.none;
  const events = profile.events || [];
  const stages = MARKETING_STATUS_ORDER.filter((key) => key !== 'none');
  const levels = profile.levels || {};
  const reachedStatuses = Array.isArray(profile.statuses) ? profile.statuses : [];
  // 阶段对应的级别（存款 / 贷款 / 中收才有级别，其他阶段不展示级别）。
  const levelFor = (key) => levels[key] || '';
  const primaryManager = profile.managers[0] || '—';
  const branchText = profile.branches.length ? profile.branches.join('、') : '—';
  const productText = profile.products.length ? profile.products.join('、') : '—';

  return (
    <section className="marketing-panel detail-section" aria-label="营销状态">
      <div className="section-title">
        <span>营销状态</span>
        <em>
          {status.label}
          {profile.fromTable ? ' · 企业营销信息表' : ''}
          {profile.paused ? ' · 已暂停' : ''}
          {profile.lost ? ' · 已流失' : ''}
          {events.length ? ` · ${events.length} 条` : ''}
        </em>
      </div>
      <div
        className="marketing-status-badge"
        style={{ '--marketing-color': status.color }}
        data-status={profile.status}
      >
        <i aria-hidden="true" />
        {status.label}
      </div>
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
      {events.length ? (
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
      ) : (
        <p className="marketing-empty">
          {profile.fromTable
            ? '营销状态以《企业营销信息表》为准，暂无营销过程事件。'
            : '该企业暂未查询到有效营销记录。'}
        </p>
      )}
      {events.length > 0 && (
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
      )}
    </section>
  );
}
