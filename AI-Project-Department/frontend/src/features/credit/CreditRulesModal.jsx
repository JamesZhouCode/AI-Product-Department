import { useEffect } from 'react';
import {
  DATA_SOURCES,
  MODEL_NAME,
  MODEL_UPDATED_AT,
  MODEL_VERSION,
  TIERING_DIMENSIONS,
  TIER_META,
  VETO_RULES,
  weightComparisonTable,
} from './tieringModel';

const DIM_TONE = Object.fromEntries(TIERING_DIMENSIONS.map((dim) => [dim.key, dim.tone]));

const PARAM_ROWS = [
  ['行业名称', '【行业名称】', '__label__'],
  ['权威榜单（综合）', '【权威榜单】', '权威榜单'],
  ['技术榜单', '【技术榜单】', '技术榜单'],
  ['企业地位清单', '【企业地位清单】', '企业地位清单'],
  ['产业链环节枚举', '【环节枚举】', '环节枚举'],
  ['环节价值分层', '【环节价值分层】', '环节价值分层'],
  ['环节技术档', '【环节技术档】', '环节技术档'],
  ['头部客户名单', '【头部客户名单】', '头部客户名单'],
  ['目标业务属性词', '【目标业务】', '目标业务'],
  ['准入口径编码', '【准入口径编码】', '准入口径编码'],
  ['市占率区间', '【市占率区间】', '市占率区间'],
  ['注册资本档位', '【注册资本档位】', '注册资本档位'],
  ['分层阈值', '【H】/【M】', '分层阈值'],
];

export default function CreditRulesModal({ open, onClose, industryLabel, profile, stats }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const params = profile?.params || {};
  const tierCounts = stats?.tierCounts || { head: 0, waist: 0, tail: 0 };
  const vetoCount = stats?.vetoCount || 0;
  const dimensions = stats?.dimensions || TIERING_DIMENSIONS;
  const thresholds = stats?.thresholds || { head: 75, waist: 55, calibrated: false };
  const totalWeight = dimensions.reduce((sum, dim) => sum + dim.weight, 0);
  const weightTable = weightComparisonTable();

  return (
    <div className="credit-modal-overlay" onClick={onClose} role="presentation">
      <div
        className="credit-modal tier-rules-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI评分规则说明"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="credit-modal-head">
          <div>
            <h2>AI 评分规则说明</h2>
            <p className="muted">
              {industryLabel} · {MODEL_NAME} {MODEL_VERSION}（{MODEL_UPDATED_AT}）· 一票否决 +
              七维加权 100 分 · 头部 / 腰部 / 尾部三档
            </p>
          </div>
          <button type="button" className="credit-modal-close" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>

        <div className="credit-modal-body">
          <section className="credit-rule-block">
            <h3>一、模型定位与通用骨架</h3>
            <p className="muted">
              对企业按「头部 / 腰部 / 尾部」分层，用于产业链图谱建档、准入筛选与客户分层经营。
              档位直接取企业信息表「分层」列（龙头 → 头部、骨干 → 腰部、长尾 → 尾部）， 与上传 Excel
              逐户、逐档一致；七维得分与总分同样直接取上传表格的七个维度列与「总分」列，页面不再重新测算，
              逐户与 Excel 一致。仅当历史数据没有分数列时，才回落到模型按规则测算。
            </p>
            <div className="credit-rule-formula">
              满分 100 = 一票否决层（第 0 层，命中打「禁入」标记）+ 七维得分（直接取上传表格）
            </div>
            <ul className="credit-rule-flow">
              <li>第 0 层 · 主体筛查：注销 / 吊销 / 停业 / 清算，以及准入口径 P5、P6</li>
              <li>
                第 1 层 · 档位映射：表内「分层」龙头 → 头部、骨干 → 腰部、长尾 → 尾部（逐户对齐）
              </li>
              <li>
                第 2 层 · 维度打分：直接取上传表格的七维分与总分（满分合计 {totalWeight}{' '}
                分），不重新测算
              </li>
              <li>第 3 层 · 结果输出：档位 + 七维得分与判定依据 + 禁入标记，可逐条追溯</li>
            </ul>
            <p className="muted">
              分数口径以业务上传的企业信息表为准：七个维度列与「总分」列直接采用，满分合计 100。
              表中填「—」的维度显示「—」，不做推断填补。下方「入榜 / 未入榜」路径与产业权重
              仅用于没有分数列的历史数据的兜底测算，不影响当前表格口径。
            </p>
          </section>

          <section className="credit-rule-block">
            <h3>二、一票否决（第 0 层）</h3>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table">
                <thead>
                  <tr>
                    <th>否决类型</th>
                    <th>判定规则</th>
                    <th>处理逻辑</th>
                    <th>数据来源</th>
                  </tr>
                </thead>
                <tbody>
                  {VETO_RULES.map((rule) => (
                    <tr key={rule.key}>
                      <th>
                        {rule.label}
                        {!rule.available && <span className="credit-rule-tag">待接入</span>}
                      </th>
                      <td>{rule.rule}</td>
                      <td>{rule.action}</td>
                      <td>{rule.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">
              否决逻辑三类为通用骨架，不得删除。当前企业信息表只有主体状态可判定（
              {stats?.filtered ? '当前筛选范围' : industryLabel}已命中 {vetoCount.toLocaleString()}{' '}
              家）；准入路径 P5 / P6
              需在表内增加「准入路径」列后启用，未接入前不做推断。命中否决的企业仍保留表内档位、
              计入对应档位数量，并打「禁入」标记；表内已有的分数照常展示，不改分。
            </p>
          </section>

          <section className="credit-rule-block">
            <h3>三、七维打分（表格口径，满分合计 {totalWeight} 分）</h3>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table credit-rule-weight-table">
                <thead>
                  <tr>
                    <th>维度（本行业权重）</th>
                    <th>判定依据</th>
                    <th>入榜分档</th>
                    <th>未入榜分档</th>
                    <th>数据来源</th>
                  </tr>
                </thead>
                <tbody>
                  {dimensions.map((dim) => (
                    <tr key={dim.key}>
                      <th>
                        <i className="credit-rule-dot" style={{ background: DIM_TONE[dim.key] }} />
                        {dim.name}
                        <span className="credit-rule-weight">{dim.weight}</span>
                      </th>
                      <td>{dim.basis}</td>
                      <td>{dim.listedRule}</td>
                      <td>{dim.unlistedRule}</td>
                      <td>{dim.source}</td>
                    </tr>
                  ))}
                  <tr className="total">
                    <th>合计</th>
                    <td colSpan={4}>{totalWeight} 分（表格满分口径，逐户分数直接采用）</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="muted">
              「维度」列展示的是表格口径的满分档（合计 100，18 / 18 / 15 / 14 / 13 / 12 / 10），
              页面上逐户分数直接取上传表格同名列。「入榜 / 未入榜」分档与下方各产业权重对照
              仅作模型兜底说明（无分数列的历史数据使用），当前上传数据不参与这套折算。
              企业发展阶段只影响指标解释与阈值，不修改分层档位与一票否决。
            </p>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table credit-rule-weight-table credit-rule-compare-table">
                <thead>
                  <tr>
                    <th>各产业权重对照</th>
                    {weightTable.map((item) => (
                      <th key={item.key} className="num">
                        {item.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dimensions.map((dim) => (
                    <tr key={`cmp-${dim.key}`}>
                      <th>{dim.name}</th>
                      {weightTable.map((item) => (
                        <td key={`${item.key}-${dim.key}`} className="num">
                          {item.weights[dim.key]}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr className="total">
                    <th>合计</th>
                    {weightTable.map((item) => (
                      <td key={`${item.key}-total`} className="num">
                        {Object.values(item.weights).reduce((sum, value) => sum + value, 0)}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            <ul className="credit-rule-flow">
              {weightTable.map((item) => (
                <li key={`note-${item.key}`}>
                  <b>{item.label}</b>：{item.note}
                </li>
              ))}
            </ul>
          </section>

          <section className="credit-rule-block">
            <h3>四、分层档位（表内分层 → 头部 / 腰部 / 尾部）</h3>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table">
                <thead>
                  <tr>
                    <th>层级</th>
                    <th>对齐口径</th>
                    <th>判定规则</th>
                    <th>输出含义</th>
                    <th className="num">
                      {stats?.filtered ? '当前筛选实际' : `${industryLabel}实际`}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {['head', 'waist', 'tail', 'veto'].map((key) => {
                    const meta = TIER_META[key];
                    return (
                      <tr key={key}>
                        <th>
                          <i className="credit-rule-dot" style={{ background: meta.color }} />
                          {meta.label}
                        </th>
                        <td>
                          {key === 'head'
                            ? '表内「分层」= 龙头'
                            : key === 'waist'
                              ? '表内「分层」= 骨干'
                              : '表内「分层」= 长尾'}
                        </td>
                        <td>
                          {key === 'veto'
                            ? '在长尾企业上叠加：命中任一否决项即打「禁入」标记，表内分数照常展示'
                            : '逐户映射，不做二次调整'}
                        </td>
                        <td>{meta.note}</td>
                        <td className="num">
                          {key === 'veto'
                            ? `${vetoCount.toLocaleString()} 家（含在尾部）`
                            : `${(tierCounts[key] || 0).toLocaleString()} 家`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted">
              头部 / 腰部 / 尾部数量与上传 Excel 的龙头 / 骨干 /
              长尾完全一致；一票否决是尾部上的标记，
              不单独占一档。表内没有「分层」列的企业才走分数兜底：按本产业表内龙头、骨干的最低分校准
              阈值（当前 H = {thresholds.head}，M = {thresholds.waist}
              {thresholds.calibrated ? '，已由表内分布校准' : '，表内分层不足，暂用通用阈值'}
              ）。{stats?.filtered ? '当前筛选范围' : industryLabel}共{' '}
              {(stats?.total ?? 0).toLocaleString()} 家，已评价{' '}
              {(stats?.evaluated ?? 0).toLocaleString()} 家；以上数量随客户清单筛选条件联动。
            </p>
          </section>

          <section className="credit-rule-block">
            <h3>五、数据来源（联网核实 + 表内数据）</h3>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table">
                <thead>
                  <tr>
                    <th>来源类别</th>
                    <th>具体来源</th>
                    <th>用途</th>
                  </tr>
                </thead>
                <tbody>
                  {DATA_SOURCES.map((source) => (
                    <tr key={`${source.type}-${source.name}`}>
                      <th>{source.type}</th>
                      <td>{source.name}</td>
                      <td>{source.usage}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted">
              两类来源互为校验：联网核实用于外部榜单、市占率与客户绑定，表内数据用于主体资格、
              企业地位与规模指标；两者冲突时以可核验的原始凭证为准，并记录冲突说明。
            </p>
          </section>

          <section className="credit-rule-block">
            <h3>六、参数字典（{industryLabel}填写值）</h3>
            <div className="credit-rule-table-wrap">
              <table className="credit-rule-table credit-rule-param-table">
                <thead>
                  <tr>
                    <th>参数</th>
                    <th>占位符</th>
                    <th>{industryLabel}取值</th>
                  </tr>
                </thead>
                <tbody>
                  {PARAM_ROWS.map(([name, token, key]) => (
                    <tr key={token}>
                      <th>{name}</th>
                      <td>
                        <code>{token}</code>
                      </td>
                      <td>
                        {key === '__label__' ? profile?.label || industryLabel : params[key] || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="credit-rule-block">
            <h3>七、当前落地口径与边界</h3>
            <ul className="credit-rule-flow">
              <li>
                权威榜单、技术榜单、市占率、中标次数尚未接入，相关维度统一走「未入榜」路径，不虚构榜单名次。
              </li>
              <li>
                企业地位取企业信息表的「分层」列（龙头 / 骨干 /
                长尾）；缺失时按最低档计，并提示补齐清单。
              </li>
              <li>
                注册资本与成立年份取企业画像文本（「注册资本约 X 亿元」「成立于 Y
                年」），覆盖率不足时按中性档计并计入数据完整度。
              </li>
              <li>
                环节价值按一级环节归入核心 / 关键配套 / 辅助 /
                边缘，二级环节可单独覆盖（见参数字典）。
              </li>
              <li>主业纯度按企业实际经营的二级环节数递减计分，跨环节经营不重复计分。</li>
              <li>
                分层档位取企业信息表「分层」列（龙头 / 骨干 /
                长尾），七维得分只用于同档内排序与授信复核， 不回改档位，因此各档数量与上传 Excel
                完全一致。
              </li>
              <li>
                七维权重按产业配置：储能偏规模与份额、算力偏客户与环节、集成电路偏技术；
                同一家企业换产业后得分会变，档位仍以表内分层为准。
              </li>
              <li>
                分层结果随上传数据实时重算，不落库、不复用上一版结果，保证与地图拓客、产业图谱同源。
              </li>
              <li>
                科技型企业“1+N”综合评级 /
                综合评分取自上传的《科技型企业评级》表，主动授信取自上传的《
                普惠授信额度》表（普惠主动授信，单位万元）：三列都按表内原值展示，页面不做测算；表里没有的
                企业显示「—」，不再按分层基准与七维得分推断额度。
              </li>
            </ul>
          </section>

          <section className="credit-rule-block">
            <h3>八、版本管理与免责</h3>
            <p className="muted">
              当前版本 {MODEL_NAME} {MODEL_VERSION}（{MODEL_UPDATED_AT}）。
              阈值、权重、参数字典任何调整都须留存版本号与调整记录；
              历史样本不足时明确标注为试运行口径，不宣称已验证授信通过率预测能力。
            </p>
            <p className="muted">
              分层结果为参考值，需结合人工尽调与行内准入政策使用，不构成授信审批结论。
            </p>
          </section>

          <p className="credit-rule-disclaimer">
            AI 辅助分析结果，不替代银行正式授信审批；分层分类、主动授信均不构成授信结论。
          </p>
        </div>
      </div>
    </div>
  );
}
