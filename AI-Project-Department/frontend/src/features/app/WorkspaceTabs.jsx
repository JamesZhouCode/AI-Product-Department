import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { NAV_GROUPS, navGroupOf } from './navGroups';
import { PLATFORM_VERSION, DATA_UPDATED_AT } from './platformVersion';
import './WorkspaceTabs.css';

/**
 * 顶栏一级分组：只放「产业建链 / 智能决策 / 生态经营」三个一级标题。
 * 点击一级标题进入该组第一个页签（二级标题默认显示第一个）。
 * disabled 分组（如开发中的功能）置灰展示、不可点击、不参与激活高亮。
 */
export function WorkspaceGroupNav({ activeTab, onChange, ecoCount = 0 }) {
  const activeGroup = navGroupOf(activeTab);

  return (
    <nav className="tabbar" aria-label="产业链工作台分组" role="tablist">
      {NAV_GROUPS.map((group, groupIndex) => {
        const isDisabled = Boolean(group.disabled);
        const isActive = !isDisabled && activeGroup === group.key;

        return (
          <div className={`nav-group ${isActive ? 'is-active' : ''}`} key={group.key}>
            {groupIndex > 0 && <span className="nav-group-divider" aria-hidden="true" />}
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-disabled={isDisabled || undefined}
              disabled={isDisabled || undefined}
              className={`nav-group-label ${isDisabled ? 'is-disabled' : ''}`}
              title={
                isDisabled
                  ? `${group.label}（${group.disabledTip || '开发中'}）`
                  : `进入「${group.label}」`
              }
              onClick={isDisabled ? undefined : () => onChange(group.tabs[0][0])}
            >
              {group.label}
              {isDisabled ? (
                <span className="nav-group-coming">{group.disabledTip || '开发中'}</span>
              ) : (
                group.key === 'eco' &&
                ecoCount > 0 && (
                  <span className="nav-group-count">{ecoCount > 99 ? '99+' : ecoCount}</span>
                )
              )}
            </button>
          </div>
        );
      })}
    </nav>
  );
}

// v1.1 变更说明：与上一版本（v1.0）相比的功能变更与数据变更。
const CHANGELOG = {
  version: PLATFORM_VERSION,
  updatedAt: DATA_UPDATED_AT,
  features: [
    '品牌升级：平台更名为「百核千链（智能体）」，顶栏直接展示当前产业链与数据版本信息。',
    '左侧导航新增「工具箱」：聚合链知智答、访前报告、科技企业重点画像、产品推荐等小工具（陆续开放中）。',
    '「产业建链」页签调整：去除「流程」页签；「图谱 / 地图」更名「产业图谱 / 地图拓客」。',
    '「智能决策」页签调整：「授信」更名「分层分类」；去除「行业 / 政策 / 周报」页签；新增「财报分析」页签（四表 + 勾稽校验 + 同链对比）。',
    '新增「政策与报告」分组：聚合政策分析、行研报告两个页签（原「每周汇报」页签已下线）。',
    '产业图谱页头部改为全量企业统计：企业总数、上游 / 中游 / 下游分布、一级与二级环节数。',
    '地图拓客新增「营销插旗」模式（算力产业，以及上传了企业营销信息表的产业链）：不聚合、每个企业独立成点；以彩色旗子表示营销状态（蓝=已营销、绿=已开户、橙=已存款、红=已贷款、紫=中收），一个企业达成多个阶段时插多面旗（最高档旗插在企业点位上，低档旗向右依次展开）；插旗模式下企业点统一为蓝色，不再按环节分色。',
    '营销状态改为管理员上传的《企业营销信息表》驱动：已营销 / 已开户 / 已存款 / 已贷款 / 存在中收 + 各级别，表里没有的企业即未营销；原先按序号轮转的演示营销事件已全部移除。',
    '营销进度新增「有重点产品结算」一档（玫红旗）：企业营销信息表补上「有重点产品结算」列后自动插旗并可筛选，当前表里还没有该列，选项中先以 0 家置灰显示。',
    '企业信息表列名兼容「客户分层」「上市标识」：算力等行业的表用这两列名时，产业图谱的头部 / 中部 / 尾部与上市企业数也能正常统计（历史已上传的表由 tools/backfill_atlas_columns.py 回填）。',
    '新增《产业链骨架表》（行业 / 序号 / 一级环节）：上传后一级环节按表里的序号排列，不再受企业信息表行序影响；调色板、图谱编号与地图配色跟着环节一起重排，骨架表没列到的环节排在最后。',
    '《产业链骨架表》新增「二级环节」列：一级、二级环节统一按表里的序号排列，图谱展开与调色板 sectors 不再受企业信息表行序影响；名称差一两个字的写法（如「电源与铜连接」对「电源与供配电」）自动对齐序号。',
    '企业营销信息表兼容「营销中 / 有存款 / 有贷款 / 存款档位 / 贷款档位 / 重点结算产品类型」等列名；「重点结算产品类型」填了具体产品（如「云跨行」）即视为已重点产品结算。上传了营销表的算力产业改为以表为准，不再被内置演示营销事件覆盖。',
    '地图拓客样式统一：集成电路等只认上传数据源的产业也改用新版蓝点地图（不聚合、每个企业独立成点，不再按环节配色画聚合气泡）；还没上传企业营销信息表的产业同样保留「营销进度」下拉与营销统计，统计按未营销展示并提示上传入口。',
    '集成电路支持「三级环节」：企业信息表 / 产业链骨架表新增三级环节列后，产业图谱按「二级环节分组 → 三级节点」展开，企业优先挂在三级环节下，没填三级的企业才挂到二级环节；企业详情与搜索里也能看到三级环节名称。',
    '产业图谱的集成电路卡片补全环节编号：每张一级环节卡片同时标注二级环节数与三级环节数；二级环节前加序号（1、2、3…），三级环节按「1.1、1.2」两级编号，与所在二级环节一一对应。头部二级环节数改为按一级环节分别计数（6 个一级 / 72 个二级 / 228 个三级），与各卡片合计一致。',
    '产业图谱的环节改为就地展开 / 收起：点击环节直接展开该环节下的企业名单、再点收起，不再弹出环节信息卡；顶部「展开 / 收起企业名称」改为批量控制全部环节；图谱页不再提供「查看行业分析」入口，行研报告统一从「政策与报告 → 行研报告」进入。',
    '切换产业链时新增加载遮罩：屏幕居中一张加载卡片，进度条带悬浮百分比气泡，进度未到 100% 期间页面所有按钮与左侧导航都不可点（数据没落地前不接受操作）；产业图谱同步改为骨架屏，地图筛选栏的上市 / 全部企业数与营销统计在加载中显示「—」，等数据落地再换成真实数字。',
    '地图拓客的筛选标签统一：原「公司资质」更名为「科技资质」；「营销契机」在没有资本市场波动表 / 项目信息表的产业（如集成电路）也保留入口，按钮置灰并在下拉里提示先上传对应表。',
    '「分层分类」改为按上传的企业信息表实时计算，不再使用内置演示授信数据：口径为《通用分层分类模型 V20261201》——一票否决（注销 / 吊销 / 停业 / 清算）打「禁入」标记 + 七维加权 100 分。企业总数、环节归属与表内「分层」列（龙头 / 骨干 / 长尾）与地图拓客、产业图谱同源；每家企业可查看七维得分、判定依据与数据完整度。',
    '地图关系线配色与图例统一：上传表里的「供应商 / 客户」两种关系此前都画成灰色，现在按图例上色——供应（供应商 → 企业）蓝、经销（企业 → 经销商 / 客户）橙，地图线与图例共用同一份色值；同时去掉「股权：股东 → 企业」图例，股东关系不再上图画线，改为在企业信息卡的「股东信息」里展示前 10 大股东（按持股比例从高到低，出资额保留两位小数）。',
    '分层分类的档位与上传数据对齐：头部 / 腰部 / 尾部直接取企业信息表的「分层」列（龙头 → 头部、骨干 → 腰部、长尾 → 尾部），数量与 Excel 逐户一致（储能 91 / 438 / 1,860），一票否决不再单占一档、改为尾部上的「禁入」标记；七维权重改为分产业配置（储能偏规模与份额 20 / 18，算力偏客户与环节 20 / 14，集成电路偏技术 26），得分只用于同档内排序与授信复核，并在规则说明里给出三个产业的权重对照表。',
    '地图拓客左侧的「营销统计」改为「统计概览」：企业总数旁边并列头部 / 腰部 / 尾部三档分层；「重大营销线索」按企业去重统计三类来源——重大项目 + 营销契机（资本市场波动表的 IPO / 并购重组 / 再融资）+ 招投标（招投标信息表的招标方 / 中标方企业），三个来源在下方分列显示，同一家企业命中多项只算一条线索；再下方只保留已开户 / 有存款 / 有贷款三项营销阶段，去掉了已营销、未营销与营销覆盖率。全部数字随省市与各下拉筛选实时联动。',
    '地图插旗口径调整：「营销中」不再插旗、也不再进图例，旗子从「已开户」起显示（已开户 / 已存款 / 已贷款 / 重点产品结算）；「营销中」仍保留在「营销进度」筛选、统计概览与企业详情卡里。',
    '「营销契机」下拉新增「招投标」：与 IPO / 并购重组 / 再融资 同组、组内取并集；数据来自管理员上传的招投标信息表，上传后自动可筛，企业详情卡同时展示该企业的招标 / 中标公告。',
    '分层分类改为以企业信息表为唯一分数口径：直接读取「行业地位 / 市场份额 / 技术壁垒 / 环节价值 / 规模盈利 / 主业纯度 / 客户结构 / 总分」列，页面不再按行业权重重算（思源电气 63.4 → 81）；三个产业全量逐户对齐 Excel，表内「—」显示「—」，禁入企业保留表内分数与禁入标记。',
    '全站企业数据不再有内置静态分片：储能产业原先自带的 companies-storage.json 默认清单已停用，算力 / 集成电路 / 储能统一为「上传后才显示」；地图拓客、产业图谱、分层分类、产业链流程与企业详情的空状态一致提示上传数据管理入口，流程页与企业详情卡不再读取静态 JSON 快照。',
    '分层分类的统计随客户清单筛选联动：企业总数、头部 / 腰部 / 尾部、一票否决与规则说明中的数量都按当前筛选结果重算；分层分布档位数量按除档位外的筛选条件统计，便于切换档位。去除顶部「七维均分」卡与右侧维度均分面板，逐户分数与分层仍直接取自上传表格。',
    '分层分类客户清单去除「环节价值」列及其筛选下拉：该列原为模型按企业所属环节映射的档位（核心 / 关键配套 / 辅助 / 边缘），不是上传表格字段；表格里的「七维得分」仍包含上传表「环节价值」分数列。',
    '算力产业接入《算力_招投标信息表_20261207》（4,201 条参与记录，覆盖 1,083 家企业）：地图「营销契机 → 招投标」显示 1,083 家并可勾选筛选，统计概览的「招投标」同步计数，企业详情卡展示中标 / 招标公告；营销契机红色标记的口径同样包含招投标企业。',
    '统计概览的「重大营销线索」口径收窄为「重大项目 + 招投标」，按企业去重取并集；IPO / 并购重组 / 再融资 仍在「营销契机」筛选里可用，但不再计入线索。统计卡只列「重大项目 / 招投标」两个来源分项，不再展示线索总数。',
    '地图拓客顶部筛选条在「产业集群（开发中）」右侧新增置灰入口「海外拓展（开发中）」，与产业集群同形、不可点，为后续海外客户拓展筛选预留位置。',
    '分层分类客户清单在「七维得分」右侧新增「建议授信额度」列：按参考分层给基准（头部 5,000 万 / 腰部 2,000 万 / 尾部 500 万），再按七维得分在 ±20% 内调节（60 分 0.8 → 100 分 1.2，表内「—」按 1.0），封顶 1 亿、向下取整到 10 万；命中一票否决显示 0（禁入）。参考值，不构成授信审批结论，企业详情抽屉同步展示额度与测算口径。',
    '统计概览在「重大营销线索」下方新增资本市场三项分列统计（IPO / 并购重组 / 再融资），与营销契机下拉里的三个选项一一对应、随筛选联动；同时把「营销契机」下拉里的「招投标」提到第一位，与当前数据量最大的来源对齐。',
    '地图底图体积优化：OSM 街道底图由 z0–z14（3.9GB）裁剪为 z0–z12（1.1GB，省 72%），z13 以上由地图引擎按 z12 瓦片放大渲染，路网与地名保持连续；同时移除前端从未渲染的建筑轮廓图层，并把地图最大缩放停在 16，避免过度放大后出现空白画布。企业点位、营销旗子与筛选统计不受影响。',
    '分层分类客户清单的「建议授信额度」列更名为「主动授信」，企业详情抽屉与测算口径说明同步更名；额度算法不变（分层基准 × 七维得分系数，封顶 1 亿、向下取整到 10 万，禁入按 0 计），仍为参考值、不构成授信审批结论。',
    '统计概览的「重大营销线索」恢复总数展示，口径扩为五类来源按企业去重的并集（重大项目 / 招投标 / IPO / 并购重组 / 再融资），数字放在标题右侧，下方仍分列「重大项目 / 招投标」两项来源、再下方为资本市场三项；同一家企业命中多项只算一条线索，随省市与各下拉筛选实时联动。',
    '统计概览的「重大营销线索」标题字号收小到 11px（半粗），与上方「企业总数」等小标签同级，不再压过右侧的线索总数数字。',
    '「营销契机」下拉新增「发行债券」（排第二，紧跟招投标）：数据来自管理员上传的债券信息表（交易所 / 交易商协会受理的公司债 / ABS / 公募 REITs 等发行项目），按发行人挂到企业；统计概览的线索分项同步增加「发行债券」，企业详情卡新增「债券发行记录」区块（品种 / 规模 / 状态 / 受理日期 / 承销商）。储能已接入该表：全市场 4,287 只债券，命中链内 16 家企业、18 只。',
    '项目授信分析面板的「建议授信额度」KPI 与项目规则说明同口径更名为「主动授信」：KPI、项目详情弹窗字段、分档结论文案、测算公式（主动授信 = 申请授信 × DSCR 系数 × 结论系数）与免责声明全部统一，算法不变；客户清单与项目授信至此共用「主动授信」一个称呼。',
    '数据管理新增「最近删除」回收站：删除的表格不再直接销毁，而是连原件与解析结果整份归档，30 天内可在面板里一键恢复（同名文件已存在时，新上传的那份自动转存进回收站，不会冲突）；面板同时给出「彻底删除」与「清空回收站」。删除 / 恢复后前台会显示「正在同步前台数据…」，同步完成再报剩余规模，避免把「同步中」误当成「没删掉」。',
    '上传数据的容错加固：外部表格字段缺失或类型错乱（分数写成文本、标签写成单个字符串、经纬度为空或越界）不再导致页面整屏白屏——数据进入视图前统一整形（列表补成数组、坐标校验、丢弃两端缺失的关系与无名企业），任意页面渲染异常时保留顶栏与页签并给出「重试 / 重新加载」的提示，而不是卸载整棵组件树。',
    '数据管理接口提速：文件清单与各产业组统计改为在写入时算好条数存库，不再每次把每份文件的解析数据整包读出来数一遍——储能（含 22.5 万条关系的关系表）的文件清单从约 5.9 秒降到 0.37 秒，健康探测不再被大请求拖住而误报「数据服务未连接」。',
  ],
  data: [
    '数据更新日期 2026-11-20：储能产业链全量 2,457 家企业（上市 376 家、非上市 2,081 家）。',
    `数据更新日期 ${DATA_UPDATED_AT}：算力产业在链企业按客户池 v2.7 基准更新——2,124 家全量入链（上市 390 家、非上市 1,734 家），较上一版 3,475 家精简；下游段非上市、算力基础设施非上市、L3 线索级小体量企业移出，上市企业全部保留；原无环节归属的 258 家已按业务关键词判归环节并入链。`,
    `去除「算力需求方」环节：16 家需求侧企业移出在链并归档（含科大讯飞、启明星辰、拓尔思等），在链企业调整为 2,108 家（上市 386 家、非上市 1,722 家），链骨架为 4 个一级环节 / 17 个二级环节；涉及需求侧企业的 6 条链内关系同步剔除，移出企业共 1,695 家归档，不再进入地图 / 图谱 / 授信。`,
    `算力在链关系 1,454 条（供应 1,389、同一集团 39、股权 23、同一实控人 3），覆盖 456 家企业；移出的 1,695 家企业归档于链文件，不再进入地图 / 图谱 / 授信。`,
    `产业地图算力企业全量上图：在链 2,108 家中已定位落点 2,086 家（1,921 家原「待补」企业按城市质心兜底 + 公开资料核实补齐坐标，标「区域参考」）；22 家境外主体 / 占位条目 / 名称待核验暂不定位。`,
    '环节口径升级：原「二级 / 三级环节」更名为「一级 / 二级环节」，储能产业链为 7 个一级环节、24 个二级环节（上中下游分段不再计入环节编号）。',
    '头部企业分档：龙头 70 家、骨干 464 家、长尾 1,923 家。',
    '链内企业关系 2,966 条（供应 2,905 条、同一实控人 20 条、股权 41 条），覆盖 906 家企业。',
  ],
};

function ChangelogModal({ onClose }) {
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // 变更说明挂到 body 上：二级页签栏在顶栏（z-index 5）的层叠上下文里，
  // 直接就地渲染会被地图左栏（z-index 12）和筛选条（z-index 6/7）压住，
  // 表现为弹窗上「透出」地图的筛选标签。Portal 出来后按根层叠比较，遮罩才盖得住地图。
  return createPortal(
    <div className="changelog-overlay" role="presentation" onClick={onClose}>
      <div
        className="changelog-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${CHANGELOG.version} 变更说明`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="changelog-head">
          <h3>
            {CHANGELOG.version} 变更说明
            <span className="changelog-date">数据更新日期 {CHANGELOG.updatedAt}</span>
          </h3>
          <button type="button" className="changelog-close" aria-label="关闭" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="changelog-body">
          <section>
            <h4>功能变更（与上一版本 v1.0 对比）</h4>
            <ul>
              {CHANGELOG.features.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
          <section>
            <h4>数据变更</h4>
            <ul>
              {CHANGELOG.data.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * 顶栏下方的二级页签栏：目标语居左、页签居右，整条与下方内容区合成一体。
 * goal 为 'changelog' 时，左侧显示「变更说明」+ 感叹号图标，点击弹出版本变更弹窗。
 * 页签支持 { disabled, tip }：置灰展示、不可点击、带「开发中」标记。
 */
export function WorkspaceSubTabs({ activeTab, onChange }) {
  const activeGroup = navGroupOf(activeTab);
  const currentGroup = NAV_GROUPS.find((group) => group.key === activeGroup) || NAV_GROUPS[0];
  const [changelogOpen, setChangelogOpen] = useState(false);

  return (
    <nav className="subbar" aria-label={`${currentGroup.label}功能页签`}>
      <div className="subbar-inner">
        <p className={`subbar-goal ${currentGroup.goal === 'changelog' ? 'is-changelog' : ''}`}>
          {currentGroup.goal === 'changelog' ? (
            <>
              <span className="changelog-label">变更说明</span>
              <button
                type="button"
                className="changelog-trigger"
                aria-label="查看版本变更说明"
                title="查看版本变更说明"
                onClick={() => setChangelogOpen(true)}
              >
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle cx="12" cy="12" r="9.2" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M12 7.4v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <circle cx="12" cy="16.4" r="1.15" fill="currentColor" />
                </svg>
              </button>
            </>
          ) : (
            <>
              <b>{currentGroup.label}</b>
              {currentGroup.goal}
            </>
          )}
        </p>
        <div className="subbar-tabs">
          {currentGroup.tabs.map(([tab, label, opts]) => {
            const isDisabled = Boolean(opts && opts.disabled) || Boolean(currentGroup.disabled);
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={!isDisabled && activeTab === tab}
                aria-disabled={isDisabled || undefined}
                className={`tab-button ${!isDisabled && activeTab === tab ? 'active' : ''} ${
                  isDisabled ? 'is-disabled' : ''
                }`}
                title={isDisabled ? `${label}（${(opts && opts.tip) || '开发中'}）` : undefined}
                onClick={isDisabled ? undefined : () => onChange(tab)}
              >
                <span>{label}</span>
                {isDisabled && <i className="tab-coming">{(opts && opts.tip) || '开发中'}</i>}
              </button>
            );
          })}
        </div>
      </div>
      {changelogOpen && <ChangelogModal onClose={() => setChangelogOpen(false)} />}
    </nav>
  );
}
