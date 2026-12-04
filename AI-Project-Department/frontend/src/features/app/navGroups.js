// 顶部导航的两级分组数据（纯数据，可被单测直接 import）。
// v1.1 变更：
// - 「产业建链」去除「流程」页签；「图谱 / 地图」更名「产业图谱 / 地图拓客」。
// - 「智能决策」：「授信」更名「分层分类」；去除「行业」页签；新增「财报分析」页签。
// - 新增「政策与报告」分组，收拢「政策分析 / 每周汇报 / 行研报告」三个页签。
//   后续「每周汇报」页签下线，该分组只保留「政策分析 / 行研报告」。
// - goal：每个一级分组的目标语；为 'changelog' 时在二级页签栏渲染「变更说明」+ 感叹号弹窗入口。
// - 页签支持第三个元素 { disabled, tip }：置灰页签，不可点击。
export const NAV_GROUPS = [
  {
    key: 'data',
    label: '产业建链',
    goal: 'changelog',
    tabs: [
      ['fishbone', '产业图谱'],
      ['map', '地图拓客'],
    ],
  },
  {
    key: 'decision',
    label: '智能决策',
    goal: '企业分层分类与授信评价，支撑授信决策',
    tabs: [
      ['credit', '分层分类'],
      ['finreport', '财报分析'],
    ],
  },
  {
    key: 'policyReports',
    label: '政策与报告',
    goal: '政策解读与行业研究报告',
    // 「每周汇报」页签与页面组件已下线（数据依赖的舆情/周报源同步移除）。
    tabs: [
      ['policyNew', '政策分析'],
      ['analysis', '行研报告'],
    ],
  },
  {
    key: 'eco',
    label: '生态经营',
    goal: '沉淀关注企业，经营客户生态',
    // 功能尚在开发中：顶栏一级页签置灰、不可点击（页面本体保留，便于联调）。
    disabled: true,
    disabledTip: '开发中',
    tabs: [['eco', '关注企业']],
  },
];

// 页签是否置灰（group.disabled 或页签级 disabled 均算）。
export function tabDisabledOf(tab) {
  for (const group of NAV_GROUPS) {
    for (const entry of group.tabs) {
      if (entry[0] === tab) {
        return Boolean(group.disabled || (entry[2] && entry[2].disabled));
      }
    }
  }
  return false;
}

export function navGroupOf(tab) {
  const group = NAV_GROUPS.find((item) => item.tabs.some(([id]) => id === tab));
  return group ? group.key : NAV_GROUPS[0].key;
}
