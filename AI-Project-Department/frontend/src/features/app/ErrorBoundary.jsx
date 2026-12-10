import { Component } from 'react';

/**
 * 页面级错误边界。
 *
 * 数据来自外部上传的 Excel，即使做了整形，仍可能有没预料到的字段组合让某个
 * 页面在渲染时抛错。React 一旦在渲染中抛错会卸载整棵树，用户看到的是纯白屏、
 * 没有任何线索。这里接住错误：保留顶栏与页签，正文区给出可操作的提示
 * （重试 / 去数据管理核对），并把错误信息留给排查。
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, info: '' };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.setState({ info: info?.componentStack || '' });
    // 开发态留一份控制台记录，生产环境不额外上报（内网部署无外部端点）。
    if (import.meta.env.DEV) {
      console.error('[atlas] 页面渲染失败', error, info?.componentStack);
    }
  }

  componentDidUpdate(prevProps) {
    // 切页签 / 切产业 / 数据源版本变化时自动复位，避免一次报错卡死整个会话。
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, info: '' });
    }
  }

  handleRetry = () => {
    this.setState({ error: null, info: '' });
  };

  handleReload = () => {
    if (typeof window !== 'undefined') window.location.reload();
  };

  render() {
    const { error, info } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="page-crash" role="alert" data-testid="page-crash">
        <div className="page-crash-card">
          <h2>这个页面加载出错了</h2>
          <p>
            当前数据源里有格式不符合预期的内容，页面在渲染时中断。数据本身没有被修改，可以重试或先到
            「数据管理」核对该产业链的上传表。
          </p>
          <pre className="page-crash-detail">
            {String(error?.message || error || '未知错误')}
            {info ? `\n${info.split('\n').slice(0, 4).join('\n')}` : ''}
          </pre>
          <div className="page-crash-actions">
            <button type="button" className="page-crash-primary" onClick={this.handleRetry}>
              重试渲染
            </button>
            <button type="button" className="page-crash-ghost" onClick={this.handleReload}>
              重新加载页面
            </button>
            {this.props.onOpenAdmin && (
              <button type="button" className="page-crash-ghost" onClick={this.props.onOpenAdmin}>
                去数据管理
              </button>
            )}
          </div>
          {this.props.fallbackHint && <p className="page-crash-hint">{this.props.fallbackHint}</p>}
        </div>
      </div>
    );
  }
}
