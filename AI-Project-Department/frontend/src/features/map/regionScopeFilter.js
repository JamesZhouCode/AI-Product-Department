// 区域筛选（严格口径）：仅依据企业数据里的「省」字段判断归属（管理员上传 Excel 的省列）。
// 不做企业名称 / 地址推断，不依赖地图 demo 点，避免把无省份数据的企业错误归类。
import { provinceShortName } from './regionScope.js';

const PROVINCE_SUFFIX = /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|省|市)$/;

// 全称 / 简称统一归一到核心名：广东省→广东，广东→广东，内蒙古自治区→内蒙古。
export function provinceCore(value) {
  const text = String(value || '')
    .replace(/[\s·]/g, '')
    .trim();
  if (!text) return '';
  const short = provinceShortName(text) || text;
  return short.replace(PROVINCE_SUFFIX, '').trim();
}

/**
 * 按省级行政区过滤企业，并给出缺失统计。
 * 返回 scopedCompanies（命中的企业）与 total / matched / unknown / missingScope。
 * province 为空（全国）时不过滤，unknown 仍统计缺失省份的企业数。
 */
export function filterCompaniesByRegionScope(companies, province) {
  const list = Array.isArray(companies) ? companies : [];
  const target = provinceCore(province);
  // 全国（无目标省）：不过滤，全部保留；缺失仅作统计提示。
  if (!target) {
    const unknown = list.filter((company) => !provinceCore(company?.region?.province)).length;
    return {
      scope: '',
      total: list.length,
      matched: list.length,
      unknown,
      missingScope: false,
      scopedCompanies: list,
    };
  }
  const scopedCompanies = [];
  let unknown = 0;
  for (const company of list) {
    const core = provinceCore(company?.region?.province);
    if (!core) {
      unknown += 1;
      continue;
    }
    if (core === target) scopedCompanies.push(company);
  }
  // 整份数据都没有可用省份：无法判断，保守展示全部并给出警告。
  const missingScope = list.length > 0 && unknown === list.length;
  return {
    scope: province,
    total: list.length,
    matched: missingScope ? list.length : scopedCompanies.length,
    unknown,
    missingScope,
    scopedCompanies: missingScope ? list : scopedCompanies,
  };
}
