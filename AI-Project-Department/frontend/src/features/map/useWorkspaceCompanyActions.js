import { useCallback } from 'react';
import { normalize } from '../../shared/text';
import { BANK_RELATION_LABELS, bankRelationFor } from '../company/bankRelations';
import { shareholderEntriesFor, shareholderEntriesFromIndex } from '../company/companyShareholders';
import { marketingProfileFor, marketingProfileFromState } from '../marketing/marketingModel';
import { isListedCompany } from './mapTags';

export function useWorkspaceCompanyActions({
  bankRelationOverrides,
  clearSelection,
  data,
  filters,
  mapRef,
  marketing,
  mappedNames,
  marketingRecords,
  setActiveOverlap,
  setActiveRelation,
  setBankRelationOverrides,
  setMarketingRecords,
  setImportNotice,
  setSelectedName,
  updateCompanyTags,
}) {
  const focusEntity = useCallback(
    (entity) => {
      const point = entity?.location;
      if (!point || !mapRef.current) return;
      mapRef.current.easeTo({
        center: [Number(point.lng), Number(point.lat)],
        zoom: Math.max(8.5, mapRef.current.getZoom()),
        duration: 550,
      });
    },
    [mapRef],
  );

  const selectRelation = useCallback(
    (name) => {
      const entity = data.companies.find((company) => normalize(company.name) === normalize(name));
      if (!entity || (filters.mode === 'listed' && !isListedCompany(entity))) return;
      setActiveRelation(null);
      setActiveOverlap(null);
      setSelectedName(entity.name);
      focusEntity(entity);
    },
    [
      data.companies,
      filters.mode,
      focusEntity,
      setActiveOverlap,
      setActiveRelation,
      setSelectedName,
    ],
  );

  const updateBankRelation = useCallback(
    (name, relation) => {
      if (!name || !BANK_RELATION_LABELS[relation]) return;
      setBankRelationOverrides((current) => ({ ...current, [normalize(name)]: relation }));
    },
    [setBankRelationOverrides],
  );

  const deleteMarketingRecord = useCallback(
    (name, id) => {
      if (!name || !id) return;
      const key = normalize(name);
      setMarketingRecords((current) => ({
        ...current,
        [key]: (Array.isArray(current[key]) ? current[key] : []).filter(
          (record) => record.id !== id,
        ),
      }));
    },
    [setMarketingRecords],
  );

  const handleBankImport = useCallback(
    async (event) => {
      const input = event.currentTarget;
      const file = input.files?.[0];
      if (!file) return;
      try {
        const module = await import('xlsx');
        const XLSX = module.default || module;
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
        const keys = new Set(
          rows.map((row) => normalize(row['企业名称'] || row['企业'] || row['公司名称'])),
        );
        setImportNotice(
          `已读取 ${rows.length} 行银行数据，匹配键 ${keys.size} 个；Demo 暂仅预览，不覆盖原始调研表。`,
        );
      } catch (error) {
        setImportNotice(`导入失败：${error.message}`);
      } finally {
        input.value = '';
      }
    },
    [setImportNotice],
  );

  const companyDetailPropsFor = useCallback(
    (entity, relationList = [], offChainRelationList = []) => ({
      entity,
      relationList,
      // 链外供销对端（无坐标、不在链上企业清单）：信息卡里排在链上企业之后展示。
      offChainRelations: Array.isArray(offChainRelationList) ? offChainRelationList : [],
      mappedNames,
      // 股东信息（最多 10 条大股东，按持股比例降序）：优先用归档预计算的 topShareholders，
      // 其次用数据层按原始关系建好的股东索引（含自然人 / 链外股东），最后兜底扫关系表。
      shareholders: entity
        ? entity.topShareholders?.length
          ? entity.topShareholders
          : data.shareholderIndex
            ? shareholderEntriesFromIndex(entity, data.shareholderIndex)
            : shareholderEntriesFor(entity, data.relations)
        : [],
      bankRelation: entity ? bankRelationFor(entity, bankRelationOverrides) : 'none',
      marketingRecords: entity
        ? Array.isArray(marketingRecords[normalize(entity.name)])
          ? marketingRecords[normalize(entity.name)]
          : []
        : [],
      // 客户营销点亮：营销状态以「企业营销信息表」为准（company.marketing），
      // 表里没有的企业才算未营销；算力演示链路仍按事件计算。
      marketingEnabled: Boolean(marketing?.marketingEnabled),
      marketingProfile: entity
        ? entity.marketing
          ? marketingProfileFromState(entity.marketing)
          : marketingProfileFor(marketing?.marketingEventsById?.get(entity.id) || [])
        : null,
      onBankRelationChange: (relation) => updateBankRelation(entity?.name, relation),
      onDeleteMarketingRecord: deleteMarketingRecord,
      onSelectRelation: selectRelation,
      onClearSelection: clearSelection,
      onTagsChange: updateCompanyTags,
      total: data.counts.totalCompanies || data.companies.length,
    }),
    [
      bankRelationOverrides,
      clearSelection,
      data.companies.length,
      data.counts.totalCompanies,
      data.relations,
      data.shareholderIndex,
      deleteMarketingRecord,
      mappedNames,
      marketing,
      marketingRecords,
      selectRelation,
      updateBankRelation,
      updateCompanyTags,
    ],
  );

  return {
    companyDetailPropsFor,
    focusEntity,
    handleBankImport,
    selectRelation,
  };
}
