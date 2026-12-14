// 产业图谱数据包（ZIP）读取与表名校验。
//
// 上传口径从「一张张 Excel」改为「12 张表打成一个 ZIP」：解析前先校验包里
// 是否正好是约定的 12 张表，名字对不上就整包丢弃（不入库、不改动任何数据），
// 避免把「少一张关系表」的半套数据写进库，事后很难发现。
//
// 表名匹配用的是文件名里的关键词（业务方导出时会带产业链前缀与日期后缀，
// 例如「算力_企业信息表_20261201.xlsx」），按 TABLES 的顺序逐个匹配，
// 顺序不能随意调整：「企业营销信息表」必须先于「企业信息表」判定。
export const ATLAS_ZIP_TABLES = [
  {
    key: 'skeleton',
    label: '产业链骨架',
    kind: '产业链骨架',
    pattern: /骨架|环节表|环节清单/,
    hint: '行业 / 序号 / 一级环节 / 二级环节',
  },
  {
    key: 'marketing',
    label: '企业营销信息表',
    kind: '企业营销信息表',
    pattern: /营销|中收/,
    hint: '企业名称 / 营销中 / 已开户 / 有存款 / 有贷款',
  },
  {
    key: 'bidding',
    label: '招投标信息表',
    kind: '招投标信息表',
    pattern: /招投标|招标|中标|投标/,
    hint: '企业工商名称 / 项目名称 / 中标金额',
  },
  {
    key: 'bonds',
    label: '债券信息表',
    kind: '债券信息表',
    pattern: /债券/,
    hint: '债券名称 / 发行人 / 受理日期',
  },
  {
    key: 'certifications',
    label: '科技认证表',
    kind: '科技认证表',
    pattern: /认证/,
    hint: '企业名称 / 认证名称 / 认证级别',
  },
  {
    key: 'techRating',
    label: '科技型企业评级',
    kind: '科技型企业评级表',
    pattern: /科技型企业|评级/,
    hint: '企业名称 / 科技型企业“1+N”综合评级 / 综合评分',
  },
  {
    key: 'inclusiveLimit',
    label: '普惠授信额度',
    kind: '普惠授信额度表',
    pattern: /普惠|授信/,
    hint: '企业名称 / 统一社会信用代码 / 普惠主动授信（万）',
  },
  {
    key: 'exhibitions',
    label: '展会信息',
    kind: '展会信息',
    pattern: /展会/,
    hint: '展会名称 / 展商名称 / 举办日期',
  },
  {
    key: 'projects',
    label: '项目信息表',
    kind: '项目信息表',
    pattern: /项目/,
    hint: '工商全称 / 项目类型 / 项目名称',
  },
  {
    key: 'capital',
    label: '资本市场波动',
    kind: '资本市场波动表',
    pattern: /资本市场|资本波动|资本/,
    hint: '交易所 / 资本波动类型 / 工商全称',
  },
  {
    key: 'relations',
    label: '企业关系',
    kind: '关系表',
    pattern: /关系|客户|供应商|股东|投资/,
    hint: '客户 / 供应商 / 股权_股东 / 股权_对外投资',
  },
  {
    key: 'companies',
    label: '企业信息表',
    kind: '企业信息表',
    pattern: /企业|公司|清单|图谱/,
    hint: '企业名称 / 一级环节 / 二级环节 / 省 / 市 / 分层',
  },
];

export const ATLAS_ZIP_TABLE_COUNT = ATLAS_ZIP_TABLES.length;

const SPREADSHEET_RE = /\.(xlsx|xls)$/i;
// 系统 / 编辑器的伴随文件，不是业务表，直接忽略。
const JUNK_RE = /(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const toBytes = (input) => {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input))
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('压缩包内容必须是 ArrayBuffer 或 Uint8Array');
};

const decodeName = (bytes, utf8) => {
  try {
    return new TextDecoder(utf8 ? 'utf-8' : 'utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gbk').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
};

/** 在文件尾部找 EOCD（中央目录结束记录），返回它的偏移；不是 zip 则返回 -1。 */
const findEocd = (view) => {
  const min = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= min; at -= 1) {
    if (view.getUint32(at, true) === SIG_EOCD) return at;
  }
  return -1;
};

/**
 * 读取压缩包目录（不解析任何表内容）。
 * 返回 { entries: [{ name, size, compressedSize, method, offset }] }。
 * 只支持普通 ZIP（不支持 ZIP64 分卷 / 加密包）——10 张表远达不到 4 GB 上限。
 */
export function readZipEntries(input) {
  const bytes = toBytes(input);
  if (bytes.length < 22) throw new Error('文件太小，不是有效的 ZIP 压缩包');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view);
  if (eocd < 0) throw new Error('找不到 ZIP 目录结尾，不是有效的 .zip 压缩包');
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 压缩包，请用普通压缩方式重新打包');
  }
  if (cdOffset > bytes.length) throw new Error('ZIP 目录偏移越界，压缩包可能已损坏');
  const entries = [];
  let at = cdOffset;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== SIG_CENTRAL) {
      throw new Error('ZIP 中央目录损坏（第 ' + (index + 1) + ' 项）');
    }
    const flags = view.getUint16(at + 8, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const name = decodeName(bytes.subarray(at + 46, at + 46 + nameLen), Boolean(flags & 0x0800));
    entries.push({
      name: name.replace(/\\/g, '/'),
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, comment: '' };
}

const inflateRaw = async (bytes) => {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持解压 ZIP（缺少 DecompressionStream），请使用 Chrome / Edge');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/** 解出单个条目（store / deflate 两种压缩方式，其余报错）。 */
export async function extractZipEntry(input, entry) {
  const bytes = toBytes(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.offset;
  if (local + 30 > bytes.length || view.getUint32(local, true) !== SIG_LOCAL) {
    throw new Error(`压缩包结构异常：${entry.name}`);
  }
  const nameLen = view.getUint16(local + 26, true);
  const extraLen = view.getUint16(local + 28, true);
  const start = local + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new Error(`压缩包内容被截断：${entry.name}`);
  const raw = bytes.subarray(start, end);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error(`不支持的压缩方式（method=${entry.method}）：${entry.name}`);
}

const baseName = (name) =>
  String(name || '')
    .split('/')
    .pop() || '';

/**
 * 校验压缩包里的表名。
 * 返回 { ok, tables, tableCount, problems, ignored, totalFiles }：
 * - tables 按 ATLAS_ZIP_TABLES 的顺序给出，带 { entry, table, shortName }；
 * - problems 是给人看的失败原因（缺表 / 多余表 / 同类表重复）。
 */
export function validateZipTables(entries) {
  const files = [];
  const ignored = [];
  (entries || []).forEach((entry) => {
    const name = String(entry?.name || '');
    if (!name || name.endsWith('/')) return; // 目录
    if (JUNK_RE.test(name)) {
      ignored.push(name);
      return;
    }
    if (!SPREADSHEET_RE.test(name)) {
      ignored.push(name);
      return;
    }
    files.push(entry);
  });

  const matched = new Map();
  const unknown = [];
  const duplicates = [];
  files.forEach((entry) => {
    const shortName = baseName(entry.name);
    const table = ATLAS_ZIP_TABLES.find((item) => item.pattern.test(shortName));
    if (!table) {
      unknown.push(shortName);
      return;
    }
    if (matched.has(table.key)) {
      duplicates.push(shortName);
      return;
    }
    matched.set(table.key, { ...entry, table, shortName });
  });

  const missing = ATLAS_ZIP_TABLES.filter((item) => !matched.has(item.key)).map(
    (item) => item.label,
  );
  const problems = [];
  if (missing.length) problems.push(`缺少 ${missing.length} 张表：${missing.join('、')}`);
  if (unknown.length)
    problems.push(
      `这 ${unknown.length} 个文件名不属于约定的 ${ATLAS_ZIP_TABLE_COUNT} 张表：${unknown.join('、')}`,
    );
  if (duplicates.length) problems.push(`同一类表出现多份：${duplicates.join('、')}`);

  return {
    ok: problems.length === 0,
    tables: ATLAS_ZIP_TABLES.filter((item) => matched.has(item.key)).map((item) =>
      matched.get(item.key),
    ),
    tableCount: matched.size,
    problems,
    ignored,
    totalFiles: files.length,
  };
}
