import { useEffect, useState } from 'react';
import {
  MARKETING_EVENT_TYPES,
  MARKETING_STATUSES,
  MARKETING_STATUS_ORDER,
} from './marketingModel';
import './marketing.css';

// 企业详情 · 营销记录模块（客户营销点亮）。
// 展示营销基本信息 + 事件时间轴 + 新增营销记录表单；
// 新增后状态/地图光环/顶部统计由 useMarketingData → useMapWorkspace 自动联动。
// 营销状态来自「企业营销信息表」时（profile.fromTable），只读展示各阶段与级别，
// 不再提供「新增营销记录」表单 —— 表是唯一数据源，避免两套口径打架。

const EVENT_TYPE_OPTIONS = Object.values(MARKETING_EVENT_TYPES).filter(
  (type) => type.minStatus !== null,
);

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export default function MarketingPanel({ companyId, profile, onSubmit }) {
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(() => ({
    eventType: 'phone_call',
    eventTime: todayIso(),
    marketingResult: '',
    marketingContent: '',
    marketingProduct: '',
    nextPlan: '',
  }));
  useEffect(() => {
    setFormOpen(false);
    setError('');
  }, [companyId]);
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

  const handleSubmit = (event) => {
    event.preventDefault();
    const result = onSubmit(draft);
    if (!result?.ok) {
      setError(result?.error || '保存失败');
      return;
    }
    setError('');
    setFormOpen(false);
    setDraft((current) => ({
      ...current,
      marketingResult: '',
      marketingContent: '',
      marketingProduct: '',
      nextPlan: '',
    }));
  };

  return (
    <section className="marketing-panel detail-section" aria-label="营销记录">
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
      {!profile.fromTable &&
        (!formOpen ? (
          <button type="button" className="marketing-add-button" onClick={() => setFormOpen(true)}>
            ＋ 新增营销记录
          </button>
        ) : (
          <form className="marketing-form" onSubmit={handleSubmit}>
            <div className="marketing-form-row">
              <label>
                <span>营销方式 *</span>
                <select
                  value={draft.eventType}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, eventType: event.target.value }))
                  }
                >
                  {EVENT_TYPE_OPTIONS.map((type) => (
                    <option key={type.key} value={type.key}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>营销时间 *</span>
                <input
                  type="date"
                  value={draft.eventTime}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, eventTime: event.target.value }))
                  }
                />
              </label>
            </div>
            <label>
              <span>营销内容 *</span>
              <textarea
                rows={2}
                value={draft.marketingContent}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, marketingContent: event.target.value }))
                }
                placeholder="本次营销沟通的主要内容"
              />
            </label>
            <label>
              <span>营销结果 *</span>
              <input
                value={draft.marketingResult}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, marketingResult: event.target.value }))
                }
                placeholder="如：客户认可方案，约定二次拜访"
              />
            </label>
            <div className="marketing-form-row">
              <label>
                <span>涉及产品</span>
                <input
                  value={draft.marketingProduct}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, marketingProduct: event.target.value }))
                  }
                  placeholder="选填"
                />
              </label>
              <label>
                <span>下一步计划</span>
                <input
                  value={draft.nextPlan}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, nextPlan: event.target.value }))
                  }
                  placeholder="选填"
                />
              </label>
            </div>
            {error && <p className="marketing-form-error">{error}</p>}
            <div className="marketing-form-actions">
              <button type="submit" className="marketing-submit">
                保存并更新状态
              </button>
              <button
                type="button"
                className="marketing-cancel"
                onClick={() => {
                  setFormOpen(false);
                  setError('');
                }}
              >
                取消
              </button>
            </div>
          </form>
        ))}
    </section>
  );
}
