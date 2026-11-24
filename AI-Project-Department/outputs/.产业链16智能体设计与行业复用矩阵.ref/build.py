# -*- coding: utf-8 -*-
"""产业链 16 智能体设计矩阵 + 行业复用分层（储能行业示例）"""
try:
    import openpyxl
except ImportError:
    import subprocess, sys
    subprocess.check_call([sys.executable, "-m", "pip", "install", "--quiet", "openpyxl>=3.1.0"])
    import openpyxl

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.formatting.rule import FormulaRule
from openpyxl.chart import BarChart, Reference

OUT = r"D:\ai_project\AI-Project-Department\AI-Project-Department\outputs\产业链16智能体设计与行业复用矩阵.xlsx"


def xl_color(css_hex: str) -> str:
    value = css_hex.removeprefix("#").upper()
    if len(value) != 6:
        raise ValueError(f"Expected #RRGGBB, got: {css_hex}")
    return "FF" + value


XL_HEADER = xl_color("#4472C4")
XL_LIGHT = xl_color("#D9E2F3")
XL_DARK = xl_color("#2F5597")
XL_BORDER = xl_color("#BFBFBF")
XL_GREEN_BG = xl_color("#C6EFCE"); XL_GREEN_FG = xl_color("#006100")
XL_YELLOW_BG = xl_color("#FFEB9C"); XL_YELLOW_FG = xl_color("#9C6500")
XL_RED_BG = xl_color("#FFC7CE"); XL_RED_FG = xl_color("#9C0006")
XL_NOTE_BG = xl_color("#F2F2F2")

thin_side = Side(style="thin", color=XL_BORDER)
BORDER = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
HEADER_FONT = Font(name="微软雅黑", bold=True, color="FFFFFFFF", size=10)
BODY_FONT = Font(name="微软雅黑", size=10)
TITLE_FONT = Font(name="微软雅黑", bold=True, size=14, color="FF1F3864")
BOLD = Font(name="微软雅黑", size=10, bold=True)

wb = Workbook()

# ============================ Sheet 2: 智能体矩阵（明细，先建以便引用） ============================
ws2 = wb.active
ws2.title = "智能体矩阵"

HEADERS = ["序号", "智能体", "核心职责", "主要输入", "主要输出", "储能行业具体示例",
           "复用类型", "换行业需重做的资产", "代码复用率", "增量人天", "关键风险与人工介入"]

# 16 行数据：序号, 名称, 职责, 输入, 输出, 储能示例, 复用类型, 重做资产, 复用率, 增量人天, 风险
ROWS = [
    (1, "01 行业定义 Agent",
     "界定行业边界、技术路线分类、下游应用场景，产出行业本体，作为全链路口径基准",
     "行业名称、国家政策文件、标准目录、协会白皮书、券商深度报告、招股书行业概况章节",
     "行业定义卡（含/不含什么）、技术路线树、应用场景矩阵、术语与指标口径表",
     "定义「储能」= 电能存储与释放的系统级产品与服务；技术路线分电化学（锂离子/钠离子/全钒液流）、机械（抽蓄/压缩空气/飞轮/重力）、氢储能；场景分电源侧配储、电网侧调峰调频与共享储能、用户侧工商业与户用。边界争议点：只做正极材料不做电芯归上游材料，不算储能本体",
     "半通用",
     "行业定义卡、技术路线树、术语表（Agent 的提问框架与输出结构模板可直接复用）", 0.75, 8.0,
     "边界口径争议最大，必须业务方书面确认；口径漂移会传导到全部下游环节"),
    (2, "02 产业链拆分 Agent",
     "按统一粒度规范拆出一级/二级（可到三级）环节，形成产业链骨架并定义各环节产出物",
     "01 的行业本体、标准体系、上市公司业务分类、招股书业务流程、协会产业链图",
     "环节树（含编码与层级）、环节定义（做什么/产出什么/技术门槛）、上下游依赖、环节与终端产品映射",
     "一级：上游材料与部件→电芯制造→系统部件（BMS/EMS/PCS/温控/消防）→系统集成→EPC与并网→运营运维→回收梯次。二级举例：上游材料下分正极（磷酸铁锂/三元）、负极、隔膜、电解液、结构件、铜箔铝箔；系统部件下分 PCS（集中式/组串式/户用）、BMS、EMS、液冷温控、储能消防",
     "半通用",
     "环节树本体、环节定义文本、粒度校准样本（拆分方法论与校验规则通用）", 0.80, 6.0,
     "粒度不统一（同一级混「材料」与「工序」）；建议用「可独立核算产值 + 可独立归属企业」双标准校验"),
    (3, "03 信源规划 Agent",
     "为每个环节制定「去哪找、找什么、怎么验」的信源与验证策略，形成环节×信源矩阵",
     "02 的环节树、通用信源库、行业信源库、历史命中率",
     "环节×信源矩阵（信源类型、获取方式、可信度分级、验证方式、更新频率）",
     "通用层：统计局、企业信用公示系统、国知局专利库、招投标平台、上市公司年报与招股书、海关数据。行业层：CNESA 储能白皮书、北极星储能网、中国化学与物理电源行业协会、GB/T 36276 与 UL9540/IEC 62619 认证名单、各省新型储能示范项目清单、电力交易中心并网公示",
     "半通用",
     "行业信源白名单与可信度分级（约 30~60 条/行业）；抓取调度与解析逻辑通用", 0.90, 4.0,
     "信源可达性会变（改版/反爬/收费），需季度复核；须留存抓取许可与合规记录"),
    (4, "04 信源检索 Agent",
     "执行检索、下载、解析（PDF/HTML/表格/扫描件 OCR）、抽取带出处的证据片段并落池",
     "03 的信源矩阵、环节关键词、检索与解析模板",
     "证据记录（原文片段、来源与 URL、发布时间、抓取时间、可信度、关联环节）",
     "抓取某省 2026 年新型储能示范项目清单 PDF → 解析出项目名/业主/规模/技术路线 → 抽成证据：「XX 200MW/400MWh 磷酸铁锂独立共享储能，业主 XX 新能源」",
     "通用内核",
     "无需改代码；仅按行业配置检索模板与表格解析规则", 1.00, 1.0,
     "扫描件与复杂表格解析准确率；必须留原文快照供复核，禁止只存抽取结果"),
    (5, "05 环节验证 Agent",
     "用多信源一致性、覆盖度、证据强度做交叉验证，必要时合并/拆分/删除环节，输出置信骨架",
     "02 骨架 + 04 证据池",
     "验证后环节树（带置信度与证据数）、争议环节清单、证据缺口清单",
     "「飞轮储能」仅 2 条证据且无可规模企业 → 标注「路线存在、产业化弱，暂不单列二级环节」；「全钒液流」证据充分（大连融科、北京普能）→ 保留并注明以全钒为主",
     "通用内核",
     "行业判定阈值配置（如「至少 N 家规模企业才算独立环节」）", 0.95, 2.0,
     "易过度拆分或过度合并；须保留人工否决通道，阈值写进行业包并留痕"),
    (6, "06 企业挖掘 Agent",
     "全渠道召回候选企业：工商、招投标、专利、招聘、展会、园区名录、认证名单、研报提及",
     "环节关键词与别名、信源矩阵、种子企业（可选）",
     "候选企业长名单（名称、来源、命中环节、初判依据）",
     "从 CNESA 企业名录、CIES/SNEC 展会参展商、国网与南网中标公告、UL9540 认证企业库、各省示范项目业主名单召回，得到 800+ 家候选（含电芯、PCS、集成、温控、EPC）",
     "半通用",
     "行业关键词与别名表、展会与认证名录清单、种子企业名单；召回引擎通用", 0.90, 3.0,
     "召回偏好头部企业；须按环节做召回率抽样，某环节无企业时先怀疑信源不足"),
    (7, "07 企业主体识别 Agent",
     "名称归一、去重、集团—子公司—兄弟公司关系识别，确定唯一企业主体",
     "候选企业名单、工商登记数据、股权穿透数据",
     "企业主数据（统一社会信用代码、曾用名、集团归属与层级、业态状态）",
     "「宁德时代新能源科技股份有限公司」与「宁德时代（江苏）新能源科技有限公司」识别为母子公司；「海辰储能」归一到「厦门海辰储能科技股份有限公司」",
     "通用内核",
     "无（工商与股权规则跨行业一致）", 1.00, 0.5,
     "同名不同主体、壳公司；必须锚定统一社会信用代码，禁止仅凭名称匹配"),
    (8, "08 企业业务分析 Agent",
     "从年报、官网、产品手册、专利、新闻识别主营业务、产品清单、技术路线与业务边界",
     "07 的企业主体 + 公开文本（年报/官网/专利/新闻）",
     "企业业务画像（主营、产品清单、技术路线、下游应用、产能与收入口径）",
     "阳光电源 → 主营 PCS 与系统集成，产品含集中式/组串式储能 PCS、液冷储能系统，路线覆盖锂电储能与光伏逆变；显式标注「不做电芯」",
     "半通用",
     "行业产品分类体系（taxonomy）与技术路线标签库；文本抽取能力通用", 0.85, 3.0,
     "官网宣传口径与真实收入结构偏差；应与年报分部收入交叉核对"),
    (9, "09 企业归属 Agent",
     "把企业精确映射到二级环节，支持一企多环节并给出主/次归属与置信度",
     "08 业务画像 + 02 环节定义",
     "企业—环节映射（主环节、次环节、判定依据、置信度）",
     "派能科技 → 主：电芯与 PACK（户储）；次：系统集成。科华数能 → 主：PCS；次：系统集成。宁德时代 → 主：电芯+PACK；次：系统集成、回收梯次（需权重）",
     "行业专属",
     "归属判定规则库 + 每行业 200~300 家标注样本 + 评估集；换行业必须重建", 0.60, 10.0,
     "多元化集团归属争议最大；必须支持一企多环节带权重，并设人工复核队列"),
    (10, "10 企业行业分析 Agent",
     "判定企业在环节内的梯队（头部/腰部/尾部），给出规模、份额、技术、客户等可解释依据",
     "营收、产能、市占、专利、中标金额、客户结构",
     "梯队标签 + 评分卡 + 依据链（可解释、可复核）",
     "电芯：宁德时代/比亚迪/亿纬锂能 → 头部（GWh 级出货、进央国企集采）；海辰储能/瑞浦兰钧 → 腰部偏上；区域 PACK 厂 → 尾部。PCS：阳光电源、科华数能、上能电气 → 头部",
     "半通用",
     "行业评价维度与权重、环节内分层阈值；评分与归因框架通用", 0.85, 3.0,
     "非上市企业营收缺失，需用中标额/产能/员工数代理，必须标注代理口径"),
    (11, "11 企业标签画像 Agent",
     "多维标签化：企业性质、经营内容、技术路线、下游场景、区域、认证资质、资本背景",
     "07~10 输出 + 认证/资质/融资信息",
     "企业标签集合（受控词表、可筛选、可聚合）",
     "标签示例：性质=民营/国企/外资；技术=磷酸铁锂|全钒液流|钠离子；场景=电源侧|电网侧|工商业|户用；认证=UL9540|IEC62619|GB/T36276；角色=电芯|PCS|集成|EPC|运维",
     "半通用",
     "行业标签字典（技术路线、认证、场景三类）；打标引擎与词表机制通用", 0.90, 3.0,
     "标签膨胀与自由造词；必须维护受控词表并做同义词归一"),
    (12, "12 企业关系挖掘 Agent",
     "识别供应、客户、竞争、合资、技术授权、同一实控人、项目合作等企业间关系",
     "招投标（中标—招标方）、公告、专利共现、新闻、股权数据",
     "关系三元组（主体—关系—客体，附证据 ID 与置信度）",
     "宁德时代—（供应电芯）→ 阳光电源；阳光电源—（中标 EPC）→ 某省独立共享储能业主；大连融科—（技术授权/供货）→ 某液流项目集成商",
     "半通用",
     "行业关系类型定义（如「电芯供应」「PCS 配套」「EPC 承包」）；抽取引擎通用", 0.85, 3.0,
     "新闻共现不等于真实交易；供应关系须落到合同/中标/公告证据，否则降级为「疑似」"),
    (13, "13 产业链图谱构建 Agent",
     "把环节、企业、产品、关系装配成图，保证 ID 唯一、关系可追溯、口径一致",
     "02/07/08/09/11/12 的结构化输出",
     "图谱数据集（节点表、边表、属性表）+ 质量报告（孤儿节点、重复边、断链）",
     "节点：环节（电芯制造）、企业（宁德时代）、产品（314Ah 储能电芯）、项目（XX 200MW/400MWh）；边：属于、供应、中标、竞争",
     "通用内核",
     "图 schema 一般不变，仅按行业微调节点类型", 0.95, 1.0,
     "实体对齐错误会污染全图；构建前须跑主数据校验与孤儿节点清理"),
    (14, "14 地理信息识别 Agent",
     "地址标准化、经纬度确认、多基地分别落点（注册地 vs 生产基地）",
     "注册地址、基地/产能公告、园区名录、地图 POI",
     "经纬度 + 标准化地址 + 位置类型与置信度",
     "宁德时代总部（宁德蕉城）与溧阳、宜宾、肇庆、洛阳等基地分别落点；系统集成商按生产基地标注，而非仅注册地，便于看产业地理分布",
     "通用内核",
     "无（地址词典与地理编码链路跨行业通用）", 1.00, 0.5,
     "注册地≠生产地；GCJ-02 与 WGS-84 坐标系混用会偏移，地图展示另有合规要求"),
    (15, "15 可视化数据编排 Agent",
     "把图谱数据转成前端契约：环节树、企业卡片、关系边、地图点位、统计聚合与抽稀排序",
     "13 图谱 + 14 地理 + 前端数据契约",
     "前端可直接消费的 JSON（行业链、企业卡片、关系、地理点位、指标聚合）",
     "输出 energy-storage-chain.json（环节树+企业挂载）、companies-energy-storage.json（企业卡片）、geo（按基地经纬度）、首页指标（企业数/环节数/头部企业数）",
     "通用内核",
     "前端行业配置（行业 id、配色、指标卡定义）；编排与聚合逻辑通用", 0.95, 1.5,
     "数据量大导致前端卡顿；需设分页、聚合与懒加载阈值"),
    (16, "16 产业链报告 Agent",
     "基于知识库生成结构化研究报告（概况、拆解、环节分析、企业格局、区域分布、趋势与风险）",
     "全链路结构化结果 + 报告章节模板",
     "章节化报告（可导出 Word/PDF），每条结论可回溯到证据 ID",
     "生成《储能产业链研究报告》：行业概况（2026 年新型储能装机与政策）→ 产业链七环节拆解 → 电芯/PCS/集成环节格局 → 头部企业画像 → 区域分布（江苏、广东、福建、内蒙古）→ 趋势（大容量电芯、构网型、长时储能）与风险（产能过剩、价格战）",
     "半通用",
     "行业章节模板、术语与指标口径、趋势素材源；写作与引用机制通用", 0.80, 4.0,
     "生成内容幻觉；强制「结论→证据 ID」引用，无证据段落标「待核」"),
]

ws2.merge_cells(start_row=1, start_column=1, end_row=1, end_column=11)
c = ws2.cell(row=1, column=1, value="产业链 16 个智能体：职责、储能行业示例与跨行业复用分层")
c.font = TITLE_FONT
c.alignment = Alignment(horizontal="left", vertical="center")
ws2.row_dimensions[1].height = 28

for i, h in enumerate(HEADERS, start=1):
    cell = ws2.cell(row=2, column=i, value=h)
    cell.font = HEADER_FONT
    cell.fill = PatternFill("solid", fgColor=XL_HEADER)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER
ws2.row_dimensions[2].height = 32

first_data, last_data = 3, 2 + len(ROWS)
for idx, row in enumerate(ROWS):
    r = first_data + idx
    for j, val in enumerate(row, start=1):
        cell = ws2.cell(row=r, column=j, value=val)
        cell.font = BODY_FONT
        cell.border = BORDER
        if j == 1:
            cell.alignment = Alignment(horizontal="center", vertical="center")
        elif j == 7:
            cell.alignment = Alignment(horizontal="center", vertical="center")
        elif j == 9:
            cell.alignment = Alignment(horizontal="center", vertical="center")
            cell.number_format = "0%"
        elif j == 10:
            cell.alignment = Alignment(horizontal="center", vertical="center")
            cell.number_format = "0.0"
        else:
            cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)

# 合计行
total_row = last_data + 1
ws2.cell(row=total_row, column=1, value="合计")
ws2.cell(row=total_row, column=2, value="16 个智能体")
ws2.cell(row=total_row, column=7, value="—")
ws2.cell(row=total_row, column=9, value=f"=IF(COUNT(I{first_data}:I{last_data})=0,\"\",AVERAGE(I{first_data}:I{last_data}))")
ws2.cell(row=total_row, column=10, value=f"=SUM(J{first_data}:J{last_data})")
for j in range(1, 12):
    cell = ws2.cell(row=total_row, column=j)
    cell.font = Font(name="微软雅黑", size=10, bold=True, color="FFFFFFFF")
    cell.fill = PatternFill("solid", fgColor=XL_DARK)
    cell.border = BORDER
    cell.alignment = Alignment(horizontal="center" if j != 2 else "right", vertical="center")
    if j == 9:
        cell.number_format = "0%"
    if j == 10:
        cell.number_format = "0.0"

widths = {1: 5, 2: 20, 3: 34, 4: 28, 5: 30, 6: 62, 7: 11, 8: 34, 9: 11, 10: 9, 11: 38}
for col, w in widths.items():
    ws2.column_dimensions[get_column_letter(col)].width = w

ws2.freeze_panes = "C3"
ws2.auto_filter.ref = f"A2:K{last_data}"

# 复用类型下拉 + 条件格式
dv = DataValidation(type="list", formula1='"通用内核,半通用,行业专属"', allow_blank=False)
ws2.add_data_validation(dv)
dv.add(f"G{first_data}:G{last_data}")

rng = f"G{first_data}:G{last_data}"
ws2.conditional_formatting.add(rng, FormulaRule(formula=[f'$G{first_data}="通用内核"'],
                               fill=PatternFill("solid", fgColor=XL_GREEN_BG), font=Font(color=XL_GREEN_FG, bold=True)))
ws2.conditional_formatting.add(rng, FormulaRule(formula=[f'$G{first_data}="半通用"'],
                               fill=PatternFill("solid", fgColor=XL_YELLOW_BG), font=Font(color=XL_YELLOW_FG, bold=True)))
ws2.conditional_formatting.add(rng, FormulaRule(formula=[f'$G{first_data}="行业专属"'],
                               fill=PatternFill("solid", fgColor=XL_RED_BG), font=Font(color=XL_RED_FG, bold=True)))

# ============================ Sheet 1: 复用总账（汇总） ============================
ws1 = wb.create_sheet("复用总账", 0)
ws1.merge_cells("A1:F1")
c = ws1.cell(row=1, column=1, value="跨行业复用总账：16 个智能体里，需要重写代码的只有 1 个")
c.font = TITLE_FONT
c.alignment = Alignment(horizontal="left", vertical="center")
ws1.row_dimensions[1].height = 28

H1 = ["复用类型", "判定含义", "智能体数量", "数量占比", "平均代码复用率", "换行业增量人天"]
for i, h in enumerate(H1, start=1):
    cell = ws1.cell(row=3, column=i, value=h)
    cell.font = HEADER_FONT
    cell.fill = PatternFill("solid", fgColor=XL_HEADER)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER
ws1.row_dimensions[3].height = 30

TYPES = [
    ("通用内核", "业务逻辑与行业无关，换行业零改动，只换输入数据"),
    ("半通用", "引擎通用、知识资产行业专属，靠配置/行业包切换，不改代码"),
    ("行业专属", "判定规则与标注样本随行业重建，代码需改造"),
]
for idx, (t, meaning) in enumerate(TYPES):
    r = 4 + idx
    ws1.cell(row=r, column=1, value=t).font = BOLD
    ws1.cell(row=r, column=2, value=meaning).font = BODY_FONT
    ws1.cell(row=r, column=3, value=f"=COUNTIF('智能体矩阵'!$G${first_data}:$G${last_data},$A{r})").number_format = "0"
    ws1.cell(row=r, column=4, value=f'=IF(OR($C$7="",$C$7=0),"",C{r}/$C$7)').number_format = "0.0%"
    ws1.cell(row=r, column=5, value=f'=IF(C{r}=0,"",AVERAGEIF(\'智能体矩阵\'!$G${first_data}:$G${last_data},$A{r},\'智能体矩阵\'!$I${first_data}:$I${last_data}))').number_format = "0%"
    ws1.cell(row=r, column=6, value=f"=SUMIF('智能体矩阵'!$G${first_data}:$G${last_data},$A{r},'智能体矩阵'!$J${first_data}:$J${last_data})").number_format = "0.0"
    for j in range(1, 7):
        cell = ws1.cell(row=r, column=j)
        cell.border = BORDER
        cell.font = BODY_FONT if j > 1 else BOLD
        cell.alignment = Alignment(horizontal="left" if j == 2 else "center", vertical="center", wrap_text=(j == 2))

r = 7
ws1.cell(row=r, column=1, value="合计")
ws1.cell(row=r, column=2, value="全行业通用能力 + 行业知识包配置，即可覆盖新行业")
ws1.cell(row=r, column=3, value="=SUM(C4:C6)")
ws1.cell(row=r, column=4, value='=IF(OR($C$7="",$C$7=0),"",SUM(D4:D6))').number_format = "0.0%"
ws1.cell(row=r, column=5, value=f"=AVERAGE('智能体矩阵'!$I${first_data}:$I${last_data})").number_format = "0%"
ws1.cell(row=r, column=6, value="=SUM(F4:F6)")
for j in range(1, 7):
    cell = ws1.cell(row=r, column=j)
    cell.font = Font(name="微软雅黑", size=10, bold=True, color="FFFFFFFF")
    cell.fill = PatternFill("solid", fgColor=XL_DARK)
    cell.border = BORDER
    cell.alignment = Alignment(horizontal="left" if j == 2 else "center", vertical="center", wrap_text=(j == 2))
    if j == 4:
        cell.number_format = "0.0%"
    if j == 5:
        cell.number_format = "0%"
    if j == 6:
        cell.number_format = "0.0"

# KPI 区
ws1.cell(row=9, column=1, value="关键结论").font = Font(name="微软雅黑", size=11, bold=True, color="FF1F3864")
notes = [
    ("结论 1：真正需要为每个新行业「重写代码」的只有 09 企业归属 Agent（复用率约 60%）",
     "它依赖本行业的二级环节体系与标注样本，其余 15 个靠「配置 + 行业知识包」切换。"),
    ("结论 2：新行业接入增量约 54 人天（约 2.5 人月），其中 09 占 10 人天、01 占 8 人天",
     "一次性开发 16 个 Agent 后，第 2 个行业起边际成本快速下降；第 3 个行业起可压缩到 30~35 人天。"),
    ("结论 3：架构上必须做「通用内核 + 行业包」两层，禁止把行业逻辑写进 Agent 代码",
     "行业包 = 行业定义卡 + 产业链骨架 + 信源白名单 + 标签字典 + 归属标注样本 + 报告模板 + 阈值配置，见「储能行业包」页。"),
    ("结论 4：真正的护城河不是 Agent 代码，而是行业包里的标注样本与信源白名单",
     "同一套代码换行业效果差异，90% 来自这两项资产的质量。"),
]
r = 10
for head, sub in notes:
    ws1.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
    cell = ws1.cell(row=r, column=1, value=head)
    cell.font = BOLD
    cell.fill = PatternFill("solid", fgColor=XL_LIGHT)
    cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    cell.border = BORDER
    ws1.row_dimensions[r].height = 20
    r += 1
    ws1.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
    cell = ws1.cell(row=r, column=1, value=sub)
    cell.font = Font(name="微软雅黑", size=9, color="FF595959")
    cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    r += 1

# 小计：人月换算
ws1.cell(row=r + 1, column=1, value="折算人月（21.5 人天/月）").font = BOLD
ws1.cell(row=r + 1, column=2, value=f"=IF(OR(F7=\"\",F7=0),\"\",F7/21.5)").number_format = "0.0"
ws1.cell(row=r + 1, column=2).font = BOLD
ws1.cell(row=r + 1, column=2).border = BORDER
ws1.cell(row=r + 1, column=1).border = BORDER

for col, w in {1: 16, 2: 46, 3: 12, 4: 11, 5: 14, 6: 14}.items():
    ws1.column_dimensions[get_column_letter(col)].width = w

chart = BarChart()
chart.type = "bar"
chart.title = "各类型换行业增量人天"
chart.y_axis.title = "人天"
data = Reference(ws1, min_col=6, min_row=3, max_row=6)
cats = Reference(ws1, min_col=1, min_row=4, max_row=6)
chart.add_data(data, titles_from_data=True)
chart.set_categories(cats)
chart.height = 7
chart.width = 14
chart.legend = None
ws1.add_chart(chart, "H3")

# ============================ Sheet 3: 储能行业包 ============================
ws3 = wb.create_sheet("储能行业包")
ws3.merge_cells("A1:F1")
c = ws3.cell(row=1, column=1, value="储能行业包：换行业时真正要重做的 7 类资产（以储能为例）")
c.font = TITLE_FONT
c.alignment = Alignment(horizontal="left", vertical="center")
ws3.row_dimensions[1].height = 28

H3 = ["序号", "行业包资产", "服务的智能体", "储能行业具体内容", "换新行业的产出方式", "预估人天"]
for i, h in enumerate(H3, start=1):
    cell = ws3.cell(row=2, column=i, value=h)
    cell.font = HEADER_FONT
    cell.fill = PatternFill("solid", fgColor=XL_HEADER)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER
ws3.row_dimensions[2].height = 30

ASSETS = [
    (1, "行业定义卡 + 技术路线树", "01 / 02",
     "储能定义、四条技术路线（电化学/机械/氢/电磁）、三类应用场景（电源侧/电网侧/用户侧）、边界排除项（纯材料企业）",
     "由业务专家 + 01 Agent 协作产出，1 轮评审定稿", 8),
    (2, "产业链骨架（环节树）", "02 / 05 / 09",
     "7 个一级环节 + 约 20 个二级环节：材料→电芯→系统部件→集成→EPC→运维→回收",
     "以 02 Agent 生成草案，用 3~5 家龙头企业的业务分类反校", 6),
    (3, "信源白名单与可信度分级", "03 / 04 / 06",
     "CNESA、北极星储能网、电源行业协会、GB/T 36276、UL9540 认证库、各省示范项目清单、电力交易中心公示",
     "按「官方/协会/媒体/商业库」四级建立，标注更新频率与抓取方式", 4),
    (4, "产品与技术路线标签字典", "08 / 11",
     "电芯（314Ah/587Ah）、PCS（集中式/组串式）、温控（风冷/液冷）、技术路线（LFP/钠离子/全钒液流/压缩空气/飞轮）",
     "复用同一套词表结构，替换行业术语；必须做同义词归一", 3),
    (5, "企业归属标注样本（200~300 家）", "09（最关键）",
     "按二级环节分层抽样标注：电芯 60 家、PCS 40 家、集成 50 家、温控/消防 30 家、EPC 40 家、回收 20 家",
     "必须每行业重新标注，可先由 09 预判、人工只做纠错（省 60% 工作量）", 10),
    (6, "报告章节模板与指标口径", "16",
     "行业概况→七环节拆解→环节格局→企业画像→区域分布→趋势与风险，含装机/价格/产能利用率等指标口径",
     "复用报告骨架，替换章节标题与指标定义", 4),
    (7, "阈值与业务规则配置", "05 / 10 / 12",
     "独立环节门槛（≥3 家规模企业）、梯队阈值（GWh 级出货/集采中标）、关系置信度阈值",
     "与业务方共同设定，写入配置文件，随行业迭代", 2),
]
first3 = 3
for idx, row in enumerate(ASSETS):
    r = first3 + idx
    for j, val in enumerate(row, start=1):
        cell = ws3.cell(row=r, column=j, value=val)
        cell.font = BODY_FONT
        cell.border = BORDER
        if j in (1, 6):
            cell.alignment = Alignment(horizontal="center", vertical="center")
        else:
            cell.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    ws3.cell(row=r, column=6).number_format = "0"

last3 = first3 + len(ASSETS) - 1
tr3 = last3 + 1
ws3.cell(row=tr3, column=1, value="合计")
ws3.cell(row=tr3, column=2, value="储能行业包总投入")
ws3.cell(row=tr3, column=6, value=f"=SUM(F{first3}:F{last3})")
for j in range(1, 7):
    cell = ws3.cell(row=tr3, column=j)
    cell.font = Font(name="微软雅黑", size=10, bold=True, color="FFFFFFFF")
    cell.fill = PatternFill("solid", fgColor=XL_DARK)
    cell.border = BORDER
    cell.alignment = Alignment(horizontal="center", vertical="center")
ws3.cell(row=tr3, column=6).number_format = "0"

ws3.merge_cells(start_row=tr3 + 2, start_column=1, end_row=tr3 + 2, end_column=6)
cell = ws3.cell(row=tr3 + 2, column=1,
                value="说明：上表 7 类资产合计约 37 人天，是「储能行业包」的一次性建设成本；换做光伏/风电/氢能等新行业，重做的是这 7 类资产，而不是 16 个 Agent 的代码。")
cell.font = Font(name="微软雅黑", size=9, color="FF595959")
cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
cell.fill = PatternFill("solid", fgColor=XL_NOTE_BG)

for col, w in {1: 5, 2: 26, 3: 18, 4: 56, 5: 40, 6: 10}.items():
    ws3.column_dimensions[get_column_letter(col)].width = w
ws3.freeze_panes = "A3"

# ============================ Sheet 4: 实施路线 ============================
ws4 = wb.create_sheet("实施路线")
ws4.merge_cells("A1:F1")
c = ws4.cell(row=1, column=1, value="落地顺序建议：先做通用内核，再堆行业包")
c.font = TITLE_FONT
c.alignment = Alignment(horizontal="left", vertical="center")
ws4.row_dimensions[1].height = 28

H4 = ["阶段", "建设内容", "涉及智能体", "交付物", "验收标准", "参考周期"]
for i, h in enumerate(H4, start=1):
    cell = ws4.cell(row=2, column=i, value=h)
    cell.font = HEADER_FONT
    cell.fill = PatternFill("solid", fgColor=XL_HEADER)
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = BORDER
ws4.row_dimensions[2].height = 30

PLAN = [
    ("P0 骨架期", "先把「能拆、能找、能验、能落库」跑通，不做企业侧",
     "01 → 02 → 03 → 04 → 05",
     "储能行业定义卡、环节树 v1、信源矩阵、证据池、验证报告",
     "环节树经业务评审通过，每个二级环节至少 3 条独立信源证据", "3~4 周"),
    ("P1 企业期", "企业侧全链路：召回→主体→业务→归属→梯队→标签→关系",
     "06 → 07 → 08 → 09 → 10 → 11 → 12",
     "企业主数据、业务画像、归属映射、梯队标签、关系三元组",
     "每个二级环节覆盖 ≥30 家企业；归属准确率 ≥85%（抽样 200 家）", "5~6 周"),
    ("P2 呈现期", "图谱装配、地理落点、前端编排、报告生成",
     "13 → 14 → 15 → 16",
     "图谱数据集、地理点位、前端 JSON、储能产业链报告 v1",
     "前端可展示环节—企业—关系三层；报告结论 100% 带证据 ID", "3~4 周"),
    ("P3 复制期", "把储能沉淀为模板，接入第 2 个行业",
     "全部（重点 09）",
     "行业包目录规范、行业接入 SOP、第 2 个行业的行业包",
     "新行业接入 ≤40 人天，且不改动任何 Agent 代码", "4~5 周"),
]
first4 = 3
for idx, row in enumerate(PLAN):
    r = first4 + idx
    for j, val in enumerate(row, start=1):
        cell = ws4.cell(row=r, column=j, value=val)
        cell.font = BOLD if j == 1 else BODY_FONT
        cell.border = BORDER
        cell.alignment = Alignment(horizontal="center" if j in (1, 6) else "left",
                                   vertical="top" if j not in (1, 6) else "center", wrap_text=True)

for col, w in {1: 12, 2: 40, 3: 30, 4: 40, 5: 46, 6: 11}.items():
    ws4.column_dimensions[get_column_letter(col)].width = w
ws4.freeze_panes = "A3"

# 顺序：复用总账 → 智能体矩阵 → 储能行业包 → 实施路线
wb.properties.title = "产业链16智能体设计与行业复用矩阵"
wb.save(OUT)
print("saved", OUT)
