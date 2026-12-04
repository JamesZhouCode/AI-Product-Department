// 对公智能经营生态平台 —— 首页（UI 还原，静态演示）。
// 交互约定：仅左侧目录栏「产业链」可点击，点击后进入产业链工作台；
// 其余内容（目录项、驱动链、顶部按钮、对话输入、会话卡片等）均为样式演示，不接真实功能。
import './LandingHub.css';

// 三条驱动链：均仅作展示，节点不可点击。
const CHAINS = [
  {
    key: 'industry',
    label: '产业驱动链',
    nodes: ['智能管理', '地图链接', '技术战研判', '客户分层', '销售准入', '策略展现', '经营策略'],
  },
  {
    key: 'marketing',
    label: '营销经营链',
    nodes: ['引流客户', '客户识别', '需求挖掘', '产品匹配', '赋能客户', '智能运营', '智能风控'],
  },
  {
    key: 'government',
    label: '政府级监管',
    nodes: ['政府招商Agent', '公积金Agent', '军队资金流量支付风险监测Agent', '政务事业局Agent'],
  },
];

// 左侧目录栏：仅「产业链」为真实入口，其余为静态展示。
const RAIL_ITEMS = [
  { key: 'workbench', label: '信息工作台' },
  { key: 'middle', label: '信息中台' },
  { key: 'scenario', label: '场景价值看' },
  { key: 'tools', label: '常用工具箱' },
];

// 右侧会话卡片（静态展示数据）。
const SESSIONS = [
  {
    date: '今天, 2026-10-30',
    items: [
      {
        title: '储能产业链智能图谱',
        time: '10:19:23',
        body: '储能产业链分为上游一个环节、24 个二级环节，一级环节分别为：矿产资源与化工原料、储能电池本体、储能系统集成、储能变流器与 BMS、运维与回收等，其中电池与系统集成为核心。',
        tags: ['进行中', '客户分层洞察', '需求挖掘', '新研报告.pdf'],
      },
      {
        title: '储能政策迭代智能解读',
        time: '10:19:23',
        body: '储能政策已从"强制配储"转向"市场驱动"：2025 年 1 月，国家发改委、能源局发布《关于深化新能源上网电价市场化改革的通知》，取消将配置储能作为新能源项目核准、并网的前置条件。',
        tags: ['进行中', '客户分层洞察', '需求挖掘', '新研报告.pdf'],
      },
    ],
  },
  {
    date: '2026-11-19',
    items: [
      {
        title: '储能企业准入智能筛查',
        time: '10:19:23',
        body: '储能行业主平台收入 1-10 月，其中 9-10 月客户数占 1/8（信号有限）。准入端应结合人行征信信息从企业特征与准入名单（1）主要生产工艺、技术、产品或提供服务列入《产业结构调整指导目录（2024 年本）》鼓励类。',
        tags: ['进行中', '客户分层洞察', '需求挖掘', '新研报告.pdf'],
      },
    ],
  },
];

// 目录栏图标（纯装饰）。
function RailIcon({ type }) {
  const paths = {
    workbench: (
      <>
        <rect x="4" y="4" width="7" height="7" rx="1.4" />
        <rect x="13" y="4" width="7" height="7" rx="1.4" />
        <rect x="4" y="13" width="7" height="7" rx="1.4" />
        <rect x="13" y="13" width="7" height="7" rx="1.4" />
      </>
    ),
    middle: (
      <>
        <path d="M12 3.5 21 8l-9 4.5L3 8l9-4.5Z" />
        <path d="M3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5" />
      </>
    ),
    scenario: (
      <>
        <path d="M4 19.5V13M9.3 19.5V8.5M14.7 19.5v-7M20 19.5V4.5" />
      </>
    ),
    tools: (
      <>
        <path d="M14.6 4.6a4.6 4.6 0 0 0-5.8 5.8L4.7 14.5a2 2 0 0 0 2.8 2.8l4.1-4.1a4.6 4.6 0 0 0 5.8-5.8l-2.6 2.6-2.4-.4-.4-2.4 2.6-2.6Z" />
      </>
    ),
    industry: (
      <>
        <path d="M12 3.8 5.6 7.5v9L12 20.2l6.4-3.7v-9L12 3.8Z" />
        <path d="M5.6 7.5 12 11.3l6.4-3.8M12 11.3v8.9" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      {paths[type]}
    </svg>
  );
}

function ChainRow({ chain }) {
  return (
    <div className="hub-chain">
      <span className="hub-chain-label">{chain.label}</span>
      <span className="hub-chain-nodes">
        {chain.nodes.map((node, index) => (
          <span className="hub-node" key={`${chain.key}-${node}`}>
            {index > 0 && (
              <span className="hub-node-arrow" aria-hidden="true">
                →
              </span>
            )}
            <span className="hub-node-pill">{node}</span>
          </span>
        ))}
      </span>
    </div>
  );
}

export default function LandingHub({ onEnterIndustry }) {
  return (
    <div className="landing-hub">
      {/* 顶部工具栏 */}
      <header className="hub-topbar">
        <div className="hub-top-left">
          <span className="hub-version">GUOWIAT-V12.2.140</span>
          <span className="hub-top-title">对公智能经营生态平台 X</span>
          <button type="button" className="hub-top-text-btn">
            <i aria-hidden="true">☰</i> 菜单
          </button>
          <button type="button" className="hub-top-text-btn">
            <i aria-hidden="true">⌕</i> 搜索
          </button>
        </div>
        <div className="hub-top-meta">
          <span>用户：周一(3242436)</span>
          <span>机构名称：公司总部</span>
          <span>机构号：0132006999</span>
          <span>会计日期：2026-10-28</span>
        </div>
        <div className="hub-top-actions">
          <button type="button" className="hub-top-pill">
            T日晚上报
          </button>
          <button type="button" className="hub-top-pill is-primary">
            业务看板
          </button>
          <button type="button" className="hub-top-pill">
            公告信息
            <i className="hub-top-dot" aria-hidden="true" />
          </button>
          <span className="hub-top-icons" aria-hidden="true">
            <i>@</i>
            <i>⚙</i>
            <i>◎</i>
            <i>?</i>
            <i>♙</i>
          </span>
        </div>
      </header>

      <div className="hub-body">
        {/* 左侧目录栏 */}
        <aside className="hub-rail" aria-label="平台目录">
          <div className="hub-rail-group">
            {RAIL_ITEMS.map((item) => (
              <button type="button" className="hub-rail-item" key={item.key} title={item.label}>
                <span className="hub-rail-icon">
                  <RailIcon type={item.key} />
                </span>
                <span className="hub-rail-label">{item.label}</span>
              </button>
            ))}
          </div>
          <div className="hub-rail-sep" />
          <button
            type="button"
            className="hub-rail-item hub-rail-industry"
            data-testid="hub-rail-industry"
            title="进入产业链工作台（试用版）"
            onClick={onEnterIndustry}
          >
            <span className="hub-rail-icon">
              <RailIcon type="industry" />
            </span>
            <span className="hub-rail-label hub-rail-label-trial">产业链(试用版)</span>
          </button>
        </aside>

        {/* 中央主区 */}
        <main className="hub-main">
          <div className="hub-content-head">
            <b>对公智能经营生态平台</b>
            <button type="button" className="hub-schedule">
              <i aria-hidden="true">▦</i> 日程
            </button>
          </div>
          <div className="hub-breadcrumb">
            <i aria-hidden="true">⌂</i> 产业智能体首页
          </div>

          <section className="hub-chain-panel" aria-label="节点营销体">
            {CHAINS.map((chain) => (
              <ChainRow key={chain.key} chain={chain} />
            ))}
          </section>

          <h1 className="hub-hero-title">说一句经营目标，智能体立刻开始工作</h1>

          <section className="hub-composer" aria-label="智能体输入框">
            <textarea
              className="hub-input"
              rows={2}
              placeholder={'今天帮你做什么？说一句经营目标，直接说"生成储能客户营销行动日报"…'}
              aria-label="经营目标输入框"
            />
            <div className="hub-composer-bar">
              <button type="button" className="hub-attach" aria-label="添加附件">
                ＋
              </button>
              <div className="hub-composer-tools">
                <button type="button" className="hub-tool-select">
                  选择工作空间 <i aria-hidden="true">▾</i>
                </button>
                <button type="button" className="hub-tool-select">
                  风权限 <i aria-hidden="true">▾</i>
                </button>
              </div>
              <div className="hub-composer-right">
                <button type="button" className="hub-model">
                  DeepSeek <i aria-hidden="true">▾</i>
                </button>
                <button type="button" className="hub-send" aria-label="发送">
                  ➤
                </button>
              </div>
            </div>
          </section>
        </main>

        {/* 右侧：会话与记忆 */}
        <aside className="hub-side" aria-label="会话与记忆">
          <div className="hub-side-head">
            <b>会话与记忆</b>
            <button type="button" className="hub-new-chat">
              ＋ 新建指令
            </button>
          </div>
          <div className="hub-side-tabs" role="tablist" aria-label="会话与记忆切换">
            <button
              type="button"
              className="hub-side-tab is-active"
              role="tab"
              aria-selected="true"
            >
              会话
            </button>
            <button type="button" className="hub-side-tab" role="tab" aria-selected="false">
              记忆
            </button>
          </div>
          <div className="hub-session-scroll">
            {SESSIONS.map((group) => (
              <div className="hub-session-group" key={group.date}>
                <div className="hub-session-date">
                  <span>{group.date}</span>
                  <i aria-hidden="true">−</i>
                </div>
                {group.items.map((item) => (
                  <article className="hub-session-card" key={item.title}>
                    <div className="hub-card-head">
                      <b>{item.title}</b>
                      <span>{item.time}</span>
                    </div>
                    <p className="hub-card-body">{item.body}</p>
                    <div className="hub-card-tags">
                      {item.tags.map((tag) => (
                        <span key={tag}>{tag}</span>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
