import { useMemo } from 'react';
import { demoPoints } from '../../demoPoints.js';
import { normalize } from '../../shared/text.js';
import { companyMatchesFilters, DIRECT_MUNICIPALITIES, regionMatches } from './mapFilterMatch.js';
import { PROVINCE_SCOPE_OPTIONS, provinceShortName } from './regionScope.js';

export { DIRECT_MUNICIPALITIES };

const CITY_PROVINCE = {
  北京: '北京市',
  上海: '上海市',
  苏州: '江苏省',
  宁波: '浙江省',
  天津: '天津市',
  合肥: '安徽省',
  江阴: '江苏省',
  南通: '江苏省',
  天水: '甘肃省',
  厦门: '福建省',
  武汉: '湖北省',
  深圳: '广东省',
  广州: '广东省',
  西安: '陕西省',
};

const CITY_PROVINCE_ENTRIES = Object.entries(CITY_PROVINCE).flatMap(([city, province]) => [
  [city, province],
  [`${city}市`, province],
]);
const CITY_PROVINCE_MAP = new Map(CITY_PROVINCE_ENTRIES);
const PROVINCE_BY_ALIAS = new Map(
  PROVINCE_SCOPE_OPTIONS.flatMap((name) => [
    [name, name],
    [provinceShortName(name), name],
  ]).filter(([alias]) => Boolean(alias)),
);
// 长名优先，避免「海南」先命中「海南藏族自治州」这类地址片段。
const PROVINCE_ALIASES = Array.from(PROVINCE_BY_ALIAS.keys()).sort((a, b) => b.length - a.length);
const NON_ADMINISTRATIVE_DISTRICT_PATTERN =
  /工业区|开发区|产业园|工业园|科技园|科技城|经济技术开发区|高新技术产业开发区|化学工业区|保税区|功能区/;

// 地址里的省份（全称或惯用短名）。企业信息表可能不含地址，解析失败返回空串。
function provinceFromAddress(address) {
  const text = String(address || '').trim();
  if (!text) return '';
  const head = PROVINCE_ALIASES.find((alias) => text.startsWith(alias));
  if (head) return PROVINCE_BY_ALIAS.get(head);
  const anywhere = PROVINCE_ALIASES.find((alias) => text.includes(alias));
  return anywhere ? PROVINCE_BY_ALIAS.get(anywhere) : '';
}

const provinceKey = (value) =>
  String(value || '')
    .replace(/省|市|自治区|特别行政区|壮族|回族|维吾尔/g, '')
    .trim();

function sameProvince(a, b) {
  const left = provinceKey(a);
  return Boolean(left) && left === provinceKey(b);
}

function administrativeDistrictFor(value, province, shanghaiDistrictNames) {
  if (!value) return '';
  if (province === '上海市') {
    const names = Array.from(shanghaiDistrictNames).sort((a, b) => b.length - a.length);
    const directMatch = names.find((name) => value === name || value.includes(name));
    if (directMatch) return directMatch;
    return names.find((name) => value.includes(name.replace(/区$/, ''))) || '';
  }
  if (NON_ADMINISTRATIVE_DISTRICT_PATTERN.test(value)) {
    const prefix = value.slice(0, value.search(NON_ADMINISTRATIVE_DISTRICT_PATTERN));
    return prefix.match(/([\u4e00-\u9fa5]+(?:区|县|旗))$/)?.[1] || '';
  }
  return /(?:区|县|旗)$/.test(value) ? value : '';
}

function sortRegionOptions(values) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function canonicalCityFor(value, province = '') {
  const city = String(value || '').trim();
  if (!city) return '';
  if (DIRECT_MUNICIPALITIES.has(province)) return province;
  if (CITY_PROVINCE_MAP.has(city)) return city.endsWith('市') ? city : `${city}市`;
  return city;
}

function regionFromText(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const match = Object.keys(CITY_PROVINCE)
    .sort((a, b) => b.length - a.length)
    .find(
      (city) =>
        text.startsWith(city) ||
        text.includes(`（${city}）`) ||
        text.includes(`(${city})`) ||
        text.includes(`${city}市`),
    );
  if (!match) return null;
  const province = CITY_PROVINCE[match];
  return { province, city: canonicalCityFor(match, province) };
}

// 导出供单测覆盖「省列与地址冲突」的归属判定。
export function regionForCompany(company, demo, shanghaiDistrictNames) {
  const fromName = regionFromText(company.name);
  const fromAddress = regionFromText(company.address);
  const explicit = company.region || {};
  const explicitProvince = explicit.province || '';
  const addressProvince = provinceFromAddress(company.address);
  // 上传表里的「省 / 市」有时是营销归属而不是企业所在地：甘肃省的企业被填成
  // 「江苏省 / 南通市」时，筛选南通会把坐标在甘肃的点也带出来。地址能解析出省份
  // 且与省列冲突时以地址为准（坐标通常与地址一致），并清空城市/区县避免误入他市。
  const provinceConflict = Boolean(
    explicitProvince && addressProvince && !sameProvince(explicitProvince, addressProvince),
  );
  const city = provinceConflict
    ? ''
    : canonicalCityFor(
        explicit.city || fromName?.city || fromAddress?.city || demo?.city,
        explicitProvince || fromName?.province || fromAddress?.province || demo?.province,
      );
  const province = provinceConflict
    ? addressProvince
    : explicitProvince ||
      fromName?.province ||
      fromAddress?.province ||
      addressProvince ||
      demo?.province ||
      CITY_PROVINCE_MAP.get(city) ||
      '';
  const district =
    (provinceConflict ? '' : explicit.district) ||
    fromName?.district ||
    fromAddress?.district ||
    demo?.district ||
    '';
  return {
    name: normalize(company.name),
    province,
    city,
    district: administrativeDistrictFor(district, province, shanghaiDistrictNames),
  };
}

export function useMapFilterData({
  activeIndustry,
  data,
  filters,
  marketingStatusListById,
  shanghaiDistricts,
}) {
  const demoByName = useMemo(
    () => new Map(demoPoints.map((point) => [normalize(point.name), point])),
    [],
  );
  const shanghaiDistrictNames = useMemo(
    () => new Set(shanghaiDistricts.map((feature) => feature.properties?.name).filter(Boolean)),
    [shanghaiDistricts],
  );
  const regionRecords = useMemo(
    () =>
      data.companies.map((company) =>
        regionForCompany(
          company,
          demoByName.get(company.normalizedName || normalize(company.name)),
          shanghaiDistrictNames,
        ),
      ),
    [data.companies, demoByName, shanghaiDistrictNames],
  );
  const provinceOptions = useMemo(() => {
    const values = regionRecords.map((region) => region.province);
    // 直辖市（如「上海市」）即便 region.province 没填也要在省下拉里出现，
    // 否则点「上海」按钮后下拉显示空白、且无法手动改选。
    values.push(...DIRECT_MUNICIPALITIES);
    return sortRegionOptions(values);
  }, [regionRecords]);
  const cityOptions = useMemo(
    () =>
      sortRegionOptions(
        regionRecords
          .filter((region) => filters.province && region.province === filters.province)
          .map((region) => region.city),
      ),
    [regionRecords, filters.province],
  );
  const districtOptions = useMemo(() => {
    if (!filters.province) return [];
    const isDirectMunicipality = DIRECT_MUNICIPALITIES.has(filters.province);
    if (!isDirectMunicipality && !filters.city) return [];
    const values = regionRecords
      .filter(
        (region) =>
          region.province === filters.province &&
          (isDirectMunicipality || region.city === filters.city),
      )
      .map((region) => region.district);
    if (filters.province === '上海市') values.push(...shanghaiDistrictNames);
    return sortRegionOptions(values);
  }, [regionRecords, filters.province, filters.city, shanghaiDistrictNames]);
  const regionFilterActive = Boolean(filters.province || filters.city || filters.district);
  const isShanghaiScope =
    filters.province === '上海市' ||
    filters.city === '上海市' ||
    Boolean(
      filters.district &&
      shanghaiDistricts.some((feature) => feature.properties?.name === filters.district),
    );
  const cityFilter = DIRECT_MUNICIPALITIES.has(filters.province) ? '' : filters.city;
  const regionByName = useMemo(
    () => new Map(regionRecords.map((region) => [region.name, region])),
    [regionRecords],
  );
  const regionCompanyNames = useMemo(
    () =>
      new Set(
        regionRecords
          .filter((region) => regionMatches(region, filters, cityFilter))
          .map((region) => region.name),
      ),
    [regionRecords, filters, cityFilter],
  );
  // 营销状态筛选（客户营销点亮，按「插旗」口径）：选中某状态即筛选插了该旗的企业
  // ——达成该阶段即命中（而非仅最高档）；「未营销」筛选未达成任何阶段的企业。
  // marketingStatusListById 缺省（未启用行业）时不做过滤。
  const marketingFilterActive = Boolean(marketingStatusListById && filters.marketing.length);
  const marketingVisibleNames = useMemo(() => {
    if (!marketingFilterActive) return null;
    const wanted = new Set(filters.marketing);
    const matched = new Set();
    for (const company of data.companies) {
      const achieved = marketingStatusListById.get(company.id) || [];
      if (wanted.has('none') ? achieved.length === 0 : achieved.some((s) => wanted.has(s))) {
        matched.add(normalize(company.name));
      }
    }
    return matched;
  }, [data.companies, marketingFilterActive, marketingStatusListById, filters.marketing]);
  const visibleCompanies = useMemo(() => {
    const query = normalize(filters.search);
    // 分层标签、区域、上市模式、搜索逐项「与」叠加：任一条件不满足即隐藏，
    // 因此同时点「行业腰部」和区域筛选时，两个条件会一起生效。
    return data.companies.filter((company) =>
      companyMatchesFilters(company, {
        activeIndustry,
        cityFilter,
        filters,
        marketingVisibleNames,
        query,
        region: regionByName.get(normalize(company.name)),
      }),
    );
  }, [activeIndustry, data.companies, filters, cityFilter, marketingVisibleNames, regionByName]);

  const isDirectMunicipality = DIRECT_MUNICIPALITIES.has(filters.province);

  return {
    cityOptions,
    districtOptions,
    isDirectMunicipality,
    isNationalScope: !regionFilterActive,
    isShanghaiScope,
    provinceOptions,
    regionCompanyNames,
    regionFilterActive,
    visibleCompanies,
  };
}
