import { useMemo } from 'react';
import { normalize } from '../../shared/text';
import { bankRelationFor } from '../company/bankRelations';
import { flagStatusesFor } from '../marketing/marketingModel';
import { companyToFeature, pointKey, staggeredCoordinates } from './mapFeatures';

export function useMapFeatureData({
  bankRelationOverrides,
  marketingStatusById,
  marketingStatusListById,
  relatedCompanies,
  selectedEntity,
  selectedName,
  visibleCompanies,
}) {
  const mapCompanies = useMemo(() => {
    const deduped = new Map();
    for (const company of [
      ...visibleCompanies,
      ...(selectedEntity ? [selectedEntity, ...relatedCompanies] : []),
    ]) {
      deduped.set(normalize(company.name), company);
    }
    return Array.from(deduped.values());
  }, [relatedCompanies, selectedEntity, visibleCompanies]);
  const mapFeatureRecords = useMemo(
    () =>
      mapCompanies
        .filter((company) => company.mapDisplay !== false)
        .map((company) => {
          const point = company.location;
          const bankRelation = bankRelationFor(company, bankRelationOverrides);
          const marketingStatus = marketingStatusById?.get(company.id) || 'none';
          const feature = companyToFeature(company, point, bankRelation, marketingStatus);
          return feature ? { company, feature, key: pointKey(point) } : null;
        })
        .filter(Boolean),
    [bankRelationOverrides, mapCompanies, marketingStatusById],
  );
  // 同坐标企业错开：完全重合的企业按确定性小半径散开（第一个留在原坐标），
  // 错开后 pointKey 重新计算，同坐标合并气泡自然不再触发，旗子/点位互不遮挡。
  const staggeredRecords = useMemo(() => {
    const groups = new Map();
    for (const record of mapFeatureRecords) {
      if (!record.key) continue;
      if (!groups.has(record.key)) groups.set(record.key, []);
      groups.get(record.key).push(record);
    }
    const byKey = new Map();
    let mutated = false;
    for (const [key, records] of groups.entries()) {
      if (records.length < 2) continue;
      // 组内按企业名排序保证顺序稳定；旋转种子取坐标哈希，不同组朝向不同。
      const sorted = [...records].sort((a, b) =>
        a.company.name.localeCompare(b.company.name, 'zh-CN'),
      );
      const seed = [...key].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 0);
      sorted.forEach((record, index) => {
        if (index === 0) return;
        const [lng, lat] = record.feature.geometry.coordinates;
        const [lng2, lat2] = staggeredCoordinates([lng, lat], index, (seed * Math.PI) / 180);
        byKey.set(record, {
          ...record,
          feature: {
            ...record.feature,
            geometry: { type: 'Point', coordinates: [lng2, lat2] },
          },
          key: `${lng2.toFixed(6)},${lat2.toFixed(6)}`,
        });
        mutated = true;
      });
    }
    if (!mutated) return mapFeatureRecords;
    return mapFeatureRecords.map((record) => byKey.get(record) || record);
  }, [mapFeatureRecords]);
  const overlapGroups = useMemo(() => {
    const groups = new Map();
    for (const record of staggeredRecords) {
      if (!record.key) continue;
      if (!groups.has(record.key)) groups.set(record.key, []);
      groups.get(record.key).push(record);
    }
    return Array.from(groups.entries())
      .filter(([, records]) => records.length > 1)
      .map(([key, records]) => ({ key, records }));
  }, [staggeredRecords]);
  const overlapFeatures = useMemo(
    () =>
      overlapGroups.map(({ key, records }) => {
        const first = records[0].feature;
        return {
          type: 'Feature',
          geometry: first.geometry,
          properties: {
            id: `overlap-${key}`,
            count: records.length,
            names: records.map(({ company }) => company.name).join('|'),
            selected: records.some(
              ({ company }) => normalize(company.name) === normalize(selectedName),
            ),
          },
        };
      }),
    [overlapGroups, selectedName],
  );
  const visibleFeatures = useMemo(() => {
    const overlapKeys = new Set(overlapGroups.map(({ key }) => key));
    return staggeredRecords.map(({ feature, key }) => ({
      ...feature,
      properties: {
        ...feature.properties,
        overlapMember: overlapKeys.has(key),
        overlapKey: overlapKeys.has(key) ? key : '',
        selected: normalize(feature.properties.name) === normalize(selectedName),
      },
    }));
  }, [overlapGroups, selectedName, staggeredRecords]);

  // 营销插旗要素（多旗模式）：一个企业达成多个营销阶段（如已开户+已存款）时
  // 按其达成的每个状态各出一个旗子要素（flagIndex 决定旗帜横向展开位置）。
  const marketingFlagFeatures = useMemo(() => {
    if (!marketingStatusListById?.size) return [];
    const features = [];
    for (const record of staggeredRecords) {
      // 「营销中」不插旗：过滤后再排 flagIndex，旗子从「已开户」起横向展开。
      const statuses = flagStatusesFor(marketingStatusListById.get(record.company.id));
      if (!statuses.length) continue;
      const selected = normalize(record.company.name) === normalize(selectedName);
      statuses.forEach((status, flagIndex) => {
        features.push({
          type: 'Feature',
          geometry: record.feature.geometry,
          properties: {
            id: record.company.id,
            name: record.company.name,
            marketingStatus: status,
            flagIndex,
            selected,
          },
        });
      });
    }
    return features;
  }, [marketingStatusListById, selectedName, staggeredRecords]);

  return { marketingFlagFeatures, overlapFeatures, visibleFeatures };
}
