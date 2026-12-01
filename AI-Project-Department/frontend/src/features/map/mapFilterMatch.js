// 地图工作台的「企业是否可见」判定：把原来内联在 useMapFilterData 里的过滤链
// 抽成纯函数，便于单测覆盖「标签 + 区域 + 搜索」叠加口径，也避免 hook 里越堆越长。
import { industryForCompany, industryGroupFor } from '../../chainPalette.js';
import { normalize } from '../../shared/text.js';
import { isListedCompany, mapTagMatches } from './mapTags.js';

export const DIRECT_MUNICIPALITIES = new Set(['北京市', '上海市', '天津市', '重庆市']);

export function districtMatches(district, filter) {
  if (!filter) return true;
  return (
    district === filter ||
    (filter.endsWith('区') &&
      district &&
      (district.startsWith(filter) || filter.startsWith(district)))
  );
}

export function regionMatches(region, filters, cityFilter) {
  if (filters.province) {
    const matchesProvince = region.province === filters.province;
    // 直辖市省=市同值，省筛选要同时认「省字段命中」和「市字段命中」两种落库形态。
    const matchesMunicipalityCity =
      DIRECT_MUNICIPALITIES.has(filters.province) && region.city === filters.province;
    if (!matchesProvince && !matchesMunicipalityCity) return false;
  }
  if (cityFilter && region.city !== cityFilter) return false;
  return districtMatches(region.district, filters.district);
}

/**
 * 企业可见性判定：分层标签、区域、上市模式、营销状态、搜索词逐项「与」叠加，
 * 任一项不通过即隐藏。region 由调用方按企业名查表传入（省/市/区）。
 */
export function companyMatchesFilters(
  company,
  { activeIndustry, cityFilter, filters, marketingVisibleNames, query, region },
) {
  if (filters.mode === 'listed' && !isListedCompany(company)) return false;
  if (
    activeIndustry &&
    industryGroupFor(industryForCompany(company)) !== industryGroupFor(activeIndustry)
  )
    return false;
  if (filters.tag?.length && !mapTagMatches(company, filters.tag)) return false;
  if (marketingVisibleNames && !marketingVisibleNames.has(normalize(company.name))) return false;
  if (!region || !regionMatches(region, filters, cityFilter)) return false;
  if (
    query &&
    ![company.name, company.sector, company.chain, company.coreTechnology].some((value) =>
      normalize(value).includes(query),
    )
  )
    return false;
  return true;
}
