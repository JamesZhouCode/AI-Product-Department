import { useEffect, useState } from 'react';
import { fetchUploadHistory } from './atlasBackend';

// 管理页底部「本地存储」入口的二级口令：验证后查看四类数据每次上传的时间记录。
export const UPLOAD_HISTORY_PASSWORD = 'DGZNT';

function formatUploadTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/** 第一步：输入查看密码。 */
export function UploadHistoryAuthModal({ onCancel, onVerified }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  const submit = (event) => {
    event.preventDefault();
    if (value === UPLOAD_HISTORY_PASSWORD) {
      onVerified();
      return;
    }
    setError('密码错误，请重新输入');
    setValue('');
  };

  return (
    <div
      className="admin-sub-overlay"
      onMouseDown={(event) => event.target === event.currentTarget && onCancel()}
    >
      <section
        className="admin-sub-panel is-compact"
        role="dialog"
        aria-modal="true"
        aria-label="验证上传记录查看密码"
        data-testid="upload-history-auth"
      >
        <header className="admin-sub-head">
          <h3>查看数据上传记录</h3>
          <button type="button" className="admin-close" aria-label="关闭" onClick={onCancel}>
            ×
          </button>
        </header>
        <form className="upload-history-auth-form" onSubmit={submit}>
          <label htmlFor="upload-history-password">请输入查看密码</label>
          <input
            id="upload-history-password"
            data-testid="upload-history-password"
            type="password"
            autoComplete="off"
            placeholder="请输入密码"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              if (error) setError('');
            }}
            autoFocus
          />
          {error && (
            <p className="admin-error" role="alert">
              {error}
            </p>
          )}
          <div className="upload-history-actions">
            <button type="button" className="admin-ghost" onClick={onCancel}>
              取消
            </button>
            <button type="submit" className="admin-primary" data-testid="upload-history-confirm">
              确认
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

/** 第二步：展示上传类型 + 时间两列记录。 */
export default function UploadHistoryModal({ onClose }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    fetchUploadHistory()
      .then((rows) => {
        if (alive) setItems(rows);
      })
      .catch((failure) => {
        if (alive) setError(`读取上传记录失败：${failure?.message || String(failure)}`);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div
      className="admin-sub-overlay"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        className="admin-sub-panel"
        role="dialog"
        aria-modal="true"
        aria-label="数据上传记录"
        data-testid="upload-history-modal"
      >
        <header className="admin-sub-head">
          <div>
            <h3>数据上传记录</h3>
            <small>产业图谱数据 / 财报分析数据 / 政策库 / 行业报告 · 按时间倒序</small>
          </div>
          <button type="button" className="admin-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="upload-history-body">
          {loading ? (
            <p className="upload-history-empty">正在读取上传记录…</p>
          ) : error ? (
            <p className="admin-error" role="alert">
              {error}
            </p>
          ) : items.length === 0 ? (
            <p className="upload-history-empty">暂无上传记录</p>
          ) : (
            <div className="upload-history-table-wrap">
              <table className="upload-history-table">
                <thead>
                  <tr>
                    <th>上传类型</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id ?? `${item.type}-${item.uploadedAt}`}>
                      <td>{item.type}</td>
                      <td>{formatUploadTime(item.uploadedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
