import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Protocol as PmtilesProtocol } from 'pmtiles';
import { buildMapStyle, companiesSourceDef, companyLayerDefs, overlapLayers } from '../../mapStyle';
import { relationFeature } from './mapFeatures';
import { normalize } from '../../shared/text';
import {
  COMPANY_INTERACTIVE_MAP_LAYERS,
  COMPANY_SOURCE_LAYER_IDS,
  CURSOR_MAP_LAYERS,
  INTERACTIVE_MAP_LAYERS,
  MAP_LAYER_IDS,
  MAP_SOURCE_IDS,
  OVERLAP_INTERACTIVE_MAP_LAYERS,
  OVERLAP_LAYER_IDS,
} from './mapLayers';
import { provinceShortName } from './regionScope';

function markerImageData(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  if (kind === 'credit') {
    context.beginPath();
    context.moveTo(16, 2);
    context.lineTo(28, 7);
    context.lineTo(27, 16);
    context.bezierCurveTo(26, 22, 22, 27, 16, 30);
    context.bezierCurveTo(10, 27, 6, 22, 5, 16);
    context.lineTo(4, 7);
    context.closePath();
    context.fill();
    context.globalCompositeOperation = 'destination-out';
    context.fillRect(14.5, 9, 3, 12);
    context.fillRect(10.5, 13.5, 11, 3);
  } else if (kind === 'check') {
    context.strokeStyle = '#ffffff';
    context.lineWidth = 5;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(6, 16);
    context.lineTo(13, 23);
    context.lineTo(26, 9);
    context.stroke();
  } else if (kind === 'flag') {
    // 营销插旗：旗杆 + 三角旗面。SDF 图标注册，运行时按营销状态 icon-color 染色。
    // 旗形整体略偏左下，配合 icon-anchor: bottom-left 旗杆底端正好落在企业点位上。
    context.fillRect(5, 2, 3.6, 28);
    context.beginPath();
    context.moveTo(8.6, 3);
    context.lineTo(28, 9.5);
    context.lineTo(8.6, 16);
    context.closePath();
    context.fill();
  } else {
    context.beginPath();
    context.moveTo(16, 2);
    context.lineTo(29, 9);
    context.lineTo(26.5, 10);
    context.lineTo(26.5, 26);
    context.lineTo(29, 28);
    context.lineTo(3, 28);
    context.lineTo(5.5, 26);
    context.lineTo(5.5, 10);
    context.lineTo(3, 9);
    context.closePath();
    context.fill();
    context.fillRect(4, 10, 24, 3);
    [7, 12, 17, 22].forEach((x) => context.fillRect(x, 14, 3, 11));
    context.fillRect(3, 25, 26, 4);
  }
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function registerBankMarkerImages(map) {
  if (typeof document === 'undefined') return;
  [
    ['contacted-check', 'check'],
    ['bank-badge', 'bank'],
    ['credit-shield', 'credit'],
    ['marketing-flag', 'flag'],
  ].forEach(([name, kind]) => {
    if (!map.hasImage(name))
      map.addImage(name, markerImageData(kind), { sdf: true, pixelRatio: 2 });
  });
}

class ZoomToolbarControl {
  onAdd(map) {
    this._map = map;
    this._container = document.createElement('div');
    this._container.className = 'maplibregl-ctrl map-zoom-toolbar';

    this._scale = document.createElement('span');
    this._scale.className = 'map-zoom-scale';
    this._scale.setAttribute('aria-label', '当前地图缩放级别');

    const createButton = (label, ariaLabel, onClick) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'map-zoom-button';
      button.textContent = label;
      button.setAttribute('aria-label', ariaLabel);
      button.title = ariaLabel;
      button.addEventListener('click', onClick);
      return button;
    };

    this._zoomInButton = createButton('+', '放大地图', () => map.zoomIn());
    this._zoomOutButton = createButton('−', '缩小地图', () => map.zoomOut());
    this._updateScale = () => {
      this._scale.textContent = `${map.getZoom().toFixed(1)}x`;
    };
    map.on('zoom', this._updateScale);
    this._updateScale();
    this._container.append(this._scale, this._zoomInButton, this._zoomOutButton);
    return this._container;
  }

  onRemove() {
    this._map?.off('zoom', this._updateScale);
    this._container?.remove();
    this._map = undefined;
  }
}

// 底图署名控件：感叹号常显，点击展开/收起署名文案。
// 不用 MapLibre 自带 attributionControl 的 compact 模式——它会在地图交互/尺寸变化时
// 自行切换收起展开（表现为放大后署名突然冒出），这里用自绘控件保证行为完全可控。
const MAP_ATTRIBUTION_TEXT = '© OpenMapTiles © OpenStreetMap contributors';

class AttributionToggleControl {
  onAdd() {
    const container = document.createElement('div');
    // 必须带 maplibregl-ctrl 类：四角容器为 pointer-events:none，仅该类元素可接收点击
    // （缩放工具栏同样依赖它）。
    container.className = 'maplibregl-ctrl map-attrib-toggle';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'map-attrib-button';
    button.setAttribute('aria-label', '底图署名');
    button.setAttribute('aria-expanded', 'false');
    button.textContent = '!';
    const panel = document.createElement('div');
    panel.className = 'map-attrib-panel';
    panel.hidden = true;
    panel.textContent = MAP_ATTRIBUTION_TEXT;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = panel.hidden;
      panel.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      container.classList.toggle('is-open', open);
    });
    container.append(button, panel);
    this._container = container;
    return container;
  }

  onRemove() {
    this._container?.remove();
    this._container = undefined;
  }
}

// 底图数据：Natural Earth GeoJSON（公有领域）+ OSM 全国 pmtiles（ODbL，须署名）。
// 限制可视范围，避免用户把地图拖到没有底图的区域。
const MAP_BOUNDS = [
  [62, -2],
  [150, 58],
];

// PMTiles 协议注册是全局副作用，只需执行一次。
let pmtilesRegistered = false;
function ensurePmtilesProtocol() {
  if (pmtilesRegistered) return;
  const protocol = new PmtilesProtocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);
  pmtilesRegistered = true;
}

// companies 数据源重建（聚合模式切换）：移除挂在 companies 源上的全部图层与源，
// 按新聚合开关重建，再按原顺序回填图层。同坐标气泡的 minzoom 一并调整：
// 聚合模式 z9 起（低层级由聚合圈兜底）；不聚合模式 z3 起全程显示，
// 否则同坐标企业在低层级会既不进聚合圈也不进点位图层，出现空白。
function rebuildCompanyLayers(map, clusterCompanies) {
  // 必须用 companyLayerDefs 工厂按当前聚合模式重新生成图层定义：
  // 样式是首次渲染（进入页面时的行业）建的，直接复用 map.getStyle() 里的旧定义
  // 会让切进营销行业后的点位沿用旧配色（如非营销模式的产业链环节分色）。
  const companyLayerDefsForMode = companyLayerDefs(clusterCompanies);
  for (const id of [...COMPANY_SOURCE_LAYER_IDS, ...OVERLAP_LAYER_IDS]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource(MAP_SOURCE_IDS.companies)) map.removeSource(MAP_SOURCE_IDS.companies);
  map.addSource(MAP_SOURCE_IDS.companies, companiesSourceDef(clusterCompanies));
  for (const def of companyLayerDefsForMode) map.addLayer(def);
  for (const def of overlapLayers(clusterCompanies ? 9 : 3)) map.addLayer(def);
}

export function useMapController({
  activeTab,
  isMapFullscreen,
  districtName,
  provinceName,
  provinceRegions,
  shanghaiDistricts,
  data,
  visibleFeatures,
  overlapFeatures,
  marketingFlagFeatures,
  relationsForSelected,
  clusterCompanies = true,
  setSelectedName,
  setActiveRelation,
  setActiveOverlap,
}) {
  const [mapReady, setMapReady] = useState(false);
  const mapRef = useRef(null);
  // 容器节点用状态跟踪：落地页模式下 App 首次挂载时 MapWorkspace 尚未渲染，
  // 普通 ref + 一次性 effect 会因 ref 为空被跳过且不再重试（地图永不创建）。
  // 回调 ref 让容器真正挂载时触发 effect 重跑，完成地图初始化。
  const [mapContainerNode, setMapContainerNode] = useState(null);
  const mapContainerRef = useCallback((node) => {
    setMapContainerNode(node);
  }, []);
  // 聚合模式跟踪：地图实例只创建一次，行业切换（营销开/关）后需要重建数据源。
  const clusterCompaniesRef = useRef(clusterCompanies);
  const visibleFeaturesRef = useRef(visibleFeatures);
  const overlapFeaturesRef = useRef(overlapFeatures);

  useEffect(() => {
    if (activeTab !== 'map' || !mapRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => mapRef.current?.resize());
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, isMapFullscreen, mapReady]);

  useEffect(() => {
    if (!mapContainerNode || mapRef.current) return undefined;
    ensurePmtilesProtocol();
    const map = new maplibregl.Map({
      container: mapContainerNode,
      style: buildMapStyle({ clusterCompanies: clusterCompaniesRef.current }),
      center: [104, 38.2],
      zoom: 3.1,
      minZoom: 3.1,
      maxZoom: 18,
      maxBounds: MAP_BOUNDS,
      // 署名改用自绘控件（见 AttributionToggleControl），关闭 MapLibre 内置署名控件，
      // 避免其 compact 模式随交互自动展开。
      attributionControl: false,
      dragRotate: false,
      cooperativeGestures: false,
    });
    map.addControl(new ZoomToolbarControl(), 'bottom-right');
    map.addControl(new AttributionToggleControl(), 'bottom-right');
    map.on('styleimagemissing', (event) => {
      if (['contacted-check', 'bank-badge', 'credit-shield', 'marketing-flag'].includes(event.id))
        registerBankMarkerImages(map);
    });
    map.on('load', () => {
      registerBankMarkerImages(map);
      setMapReady(true);
    });
    map.on('click', (event) => {
      const hits = map.queryRenderedFeatures(event.point, {
        layers: INTERACTIVE_MAP_LAYERS,
      });
      const overlapHit = hits.find((feature) =>
        OVERLAP_INTERACTIVE_MAP_LAYERS.includes(feature.layer?.id),
      );
      if (overlapHit?.properties?.names) {
        const names = String(overlapHit.properties.names).split('|').filter(Boolean);
        setActiveRelation(null);
        setActiveOverlap({
          count: Number(overlapHit.properties.count || names.length),
          names,
          coordinates: overlapHit.geometry.coordinates,
        });
        return;
      }
      const companyHit = hits.find((feature) =>
        COMPANY_INTERACTIVE_MAP_LAYERS.includes(feature.layer?.id),
      );
      if (companyHit?.properties?.name) {
        setActiveRelation(null);
        setActiveOverlap(null);
        setSelectedName(companyHit.properties.name);
        return;
      }
      const clusterHit = hits.find(
        (feature) => feature.layer?.id === MAP_LAYER_IDS.companyClusters,
      );
      if (clusterHit?.properties?.cluster_id !== undefined) {
        setActiveRelation(null);
        setActiveOverlap(null);
        const source = map.getSource(MAP_SOURCE_IDS.companies);
        source?.getClusterExpansionZoom(clusterHit.properties.cluster_id, (error, zoom) => {
          if (!error) map.easeTo({ center: clusterHit.geometry.coordinates, zoom });
        });
        return;
      }
      const relationHit = hits.find((feature) => feature.layer?.id === MAP_LAYER_IDS.relationLines);
      if (relationHit?.properties?.from && relationHit.properties.to) {
        setActiveOverlap(null);
        setActiveRelation({
          id: relationHit.properties.id,
          from: relationHit.properties.from,
          to: relationHit.properties.to,
          relationType: relationHit.properties.relationType,
          depth: Number(relationHit.properties.depth || 1),
          source: relationHit.properties.source || '来源待补',
        });
        return;
      }
      setActiveRelation(null);
      setActiveOverlap(null);
    });
    CURSOR_MAP_LAYERS.forEach(([layerId, cursor]) => {
      map.on('mouseenter', layerId, () => {
        map.getCanvas().style.cursor = cursor;
      });
      map.on('mouseleave', layerId, () => {
        map.getCanvas().style.cursor = '';
      });
    });
    mapRef.current = map;
    // Smoke tests use the debug handle; keep it out of production builds.
    if (import.meta.env.DEV) {
      window.__industryMap = map;
      window.__icMap = map;
    }
    const resizeObserver = new ResizeObserver(() => {
      map.resize();
    });
    resizeObserver.observe(mapContainerNode);
    setTimeout(() => {
      map.resize();
    }, 0);
    return () => {
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      if (import.meta.env.DEV) {
        delete window.__industryMap;
        delete window.__icMap;
      }
    };
  }, [mapContainerNode, setActiveOverlap, setActiveRelation, setSelectedName]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer(MAP_LAYER_IDS.shanghaiDistrictFill)) return;
    map.setFilter(
      MAP_LAYER_IDS.shanghaiDistrictFill,
      districtName ? ['==', ['get', 'name'], districtName] : ['==', ['get', 'name'], '__none__'],
    );
  }, [districtName, mapReady]);

  // 顶栏区域切换：选中省后按底图短名过滤高亮图层（provinces.geojson 的 properties.name）。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer(MAP_LAYER_IDS.provinceHighlightFill)) return;
    const shortName = provinceShortName(provinceName);
    map.setFilter(
      MAP_LAYER_IDS.provinceHighlightFill,
      shortName ? ['==', ['get', 'name'], shortName] : ['==', ['get', 'name'], '__none__'],
    );
  }, [provinceName, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    // 聚合模式变化（行业切换导致营销开/关）：重建 companies 源与图层，再灌回当前数据。
    if (clusterCompaniesRef.current === clusterCompanies) return;
    clusterCompaniesRef.current = clusterCompanies;
    rebuildCompanyLayers(map, clusterCompanies);
    const companySource = map.getSource(MAP_SOURCE_IDS.companies);
    if (companySource)
      companySource.setData({ type: 'FeatureCollection', features: visibleFeaturesRef.current });
    const overlapSource = map.getSource(MAP_SOURCE_IDS.companyOverlaps);
    if (overlapSource)
      overlapSource.setData({ type: 'FeatureCollection', features: overlapFeaturesRef.current });
  }, [clusterCompanies, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    visibleFeaturesRef.current = visibleFeatures;
    overlapFeaturesRef.current = overlapFeatures;
    const companySource = map.getSource(MAP_SOURCE_IDS.companies);
    if (companySource)
      companySource.setData({ type: 'FeatureCollection', features: visibleFeatures });
    const overlapSource = map.getSource(MAP_SOURCE_IDS.companyOverlaps);
    if (overlapSource)
      overlapSource.setData({ type: 'FeatureCollection', features: overlapFeatures });
    const flagSource = map.getSource(MAP_SOURCE_IDS.companyMarketingFlags);
    if (flagSource)
      flagSource.setData({
        type: 'FeatureCollection',
        features: marketingFlagFeatures,
      });
    const locationByName = new Map(
      data.companies.map((company) => [normalize(company.name), company]),
    );
    const relationshipFeatures = relationsForSelected
      .map((relation) => {
        const from = locationByName.get(normalize(relation.from));
        const to = locationByName.get(normalize(relation.to));
        return relationFeature(from, to, relation);
      })
      .filter(Boolean);
    const relationSource = map.getSource(MAP_SOURCE_IDS.relations);
    if (relationSource)
      relationSource.setData({ type: 'FeatureCollection', features: relationshipFeatures });
  }, [
    data.companies,
    mapReady,
    marketingFlagFeatures,
    overlapFeatures,
    relationsForSelected,
    visibleFeatures,
  ]);

  // 顶栏区域切换：聚焦到选中省份（按底图短名找省界要素）。
  const focusProvince = (fullName) => {
    const shortName = provinceShortName(fullName);
    const feature = (provinceRegions || []).find((item) => item.properties?.name === shortName);
    if (!feature || !mapRef.current) return;
    const coordinates = [];
    const collect = (value) => {
      if (!Array.isArray(value)) return;
      if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number')
        coordinates.push(value);
      else value.forEach(collect);
    };
    collect(feature.geometry?.coordinates);
    if (!coordinates.length) return;
    const lngs = coordinates.map(([lng]) => lng);
    const lats = coordinates.map(([, lat]) => lat);
    mapRef.current.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      { padding: 64, duration: 700, maxZoom: 9.5 },
    );
  };

  const focusDistrict = (name) => {
    const feature = shanghaiDistricts.find((item) => item.properties?.name === name);
    if (!feature || !mapRef.current) return;
    const coordinates = [];
    const collect = (value) => {
      if (!Array.isArray(value)) return;
      if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number')
        coordinates.push(value);
      else value.forEach(collect);
    };
    collect(feature.geometry?.coordinates);
    if (!coordinates.length) return;
    const lngs = coordinates.map(([lng]) => lng);
    const lats = coordinates.map(([, lat]) => lat);
    mapRef.current.fitBounds(
      [
        [Math.min(...lngs), Math.min(...lats)],
        [Math.max(...lngs), Math.max(...lats)],
      ],
      { padding: 100, duration: 650, maxZoom: 12.5 },
    );
  };

  return { mapContainerRef, mapReady, mapRef, focusDistrict, focusProvince };
}
