import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { Protocol as PmtilesProtocol } from 'pmtiles';
import { buildMapStyle, companiesSourceDef, companyLayerDefs, overlapLayers } from '../../mapStyle';
import { relationFeature, offChainRingOffsets } from './mapFeatures';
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
  } else if (kind === 'arrow') {
    // 关系线方向箭头：朝上的实心箭头（尖端 y=4）。SDF 注册后按 lineColor 染色，
    // 沿线排布时图标「上」方向自动跟随线段走向（icon-rotation-alignment: map）。
    context.beginPath();
    context.moveTo(16, 4);
    context.lineTo(27.5, 27);
    context.lineTo(16, 20.5);
    context.lineTo(4.5, 27);
    context.closePath();
    context.fill();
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
  // 四枚 SDF 单色图，运行时按状态 icon-color 染色。
  [
    ['contacted-check', 'check'],
    ['bank-badge', 'bank'],
    ['credit-shield', 'credit'],
    ['marketing-flag', 'flag'],
    ['relation-arrow', 'arrow'],
  ].forEach(([name, kind]) => {
    if (!map.hasImage(name))
      map.addImage(name, markerImageData(kind), { sdf: true, pixelRatio: 2 });
  });
  // 营销契机标记是彩色图（红渐变 + 白描边 + 反光），必须 sdf: false：
  // SDF 只会按 icon-color 染成单色，渐变和高光都画不出来。
  if (!map.hasImage(OPPORTUNITY_MARK_IMAGE))
    map.addImage(OPPORTUNITY_MARK_IMAGE, opportunityMarkImageData(SHEEN_STATIC_PHASE), {
      pixelRatio: MARK_PIXEL_RATIO,
    });
}

// 营销契机标记：红色风筝形（尖顶 / 左右肩角 / 尖底）+ 白色六边形靶点，
// 与图例里的图标同一套造型；挂企业点位正上方，靠红色渐变 + 一道斜向高光表达质感。
// 设计坐标按 32×32 画，canvas 放大 2 倍（64×64）再以 pixelRatio 4 显示成 16px：
// 内部六边形与三条延伸线在 16px 下仍能看出「靶点」，不会糊成一块红。
// phase 0→1 控制高光带位置；静态（prefers-reduced-motion）时用固定相位，仍保留一处固定高光。
const OPPORTUNITY_MARK_IMAGE = 'opportunity-mark';
const SHEEN_DURATION = 2000;
const SHEEN_MIN_FRAME_GAP = 50;
const SHEEN_STATIC_PHASE = 0.34;
// 设计尺寸 32、超采样倍数 2 → 实际位图 64px，按 pixelRatio 4 显示为 16px。
const MARK_DESIGN_SIZE = 32;
const MARK_SUPERSAMPLE = 2;
const MARK_IMAGE_SIZE = MARK_DESIGN_SIZE * MARK_SUPERSAMPLE;
const MARK_PIXEL_RATIO = MARK_SUPERSAMPLE * 2;

// 风筝形几何：上尖 (16,1.5)、左右肩角在 y=11.8（x=4.5 / 27.5）、下尖 (16,30.5)。
// 宽 23 : 高 29 ≈ 0.79，比早期的方形比例更瘦长，跟图例图标一致；
// 肩角处留 1.5 的圆角，避免小尺寸下出现生硬的折角。
const MARK_TOP = [16, 1.5];
const MARK_LEFT = [4.5, 11.8];
const MARK_RIGHT = [27.5, 11.8];
const MARK_BOTTOM = [16, 30.5];

function opportunityMarkImageData(phase = SHEEN_STATIC_PHASE) {
  const canvas = document.createElement('canvas');
  canvas.width = MARK_IMAGE_SIZE;
  canvas.height = MARK_IMAGE_SIZE;
  const context = canvas.getContext('2d');
  const size = MARK_DESIGN_SIZE;
  context.scale(MARK_SUPERSAMPLE, MARK_SUPERSAMPLE);
  context.lineJoin = 'round';

  const traceKite = () => {
    context.beginPath();
    context.moveTo(...MARK_TOP);
    context.lineTo(...MARK_RIGHT);
    context.lineTo(...MARK_BOTTOM);
    context.lineTo(...MARK_LEFT);
    context.closePath();
  };

  // 白色描边垫底：把红色标记从浅色底图与蓝色点位上拎出来。
  traceKite();
  context.lineWidth = 3;
  context.strokeStyle = '#ffffff';
  context.stroke();

  // 红色本体：上亮下深的渐变，主色与图例图标（#d81f26）一致。
  const bodyFill = context.createLinearGradient(0, MARK_TOP[1], 0, MARK_BOTTOM[1]);
  bodyFill.addColorStop(0, '#f8483f');
  bodyFill.addColorStop(0.42, '#cf1a22');
  bodyFill.addColorStop(1, '#8e0f14');
  traceKite();
  context.fillStyle = bodyFill;
  context.fill();

  // 白色靶点：六边形 + 左右短延伸线 + 底部下延线（与图例 SVG 的坐标一一对应）。
  context.strokeStyle = '#ffffff';
  context.lineWidth = 1.9;
  // 六边形用 miter 而不是圆角：小尺寸下圆角会把六个角磨成一个白圈，
  // 看不出「六边形靶点」的棱角（kite 外轮廓仍保持 round，避免生硬折角）。
  context.lineJoin = 'miter';
  context.miterLimit = 2;
  context.lineCap = 'round';
  context.beginPath();
  context.moveTo(16, 9.2);
  context.lineTo(20.8, 12);
  context.lineTo(20.8, 16.2);
  context.lineTo(16, 19.4);
  context.lineTo(11.2, 16.2);
  context.lineTo(11.2, 12);
  context.closePath();
  context.stroke();

  context.beginPath();
  context.moveTo(11.2, 14.4);
  context.lineTo(6.2, 14.4);
  context.moveTo(20.8, 14.4);
  context.lineTo(25.8, 14.4);
  context.stroke();

  context.beginPath();
  context.moveTo(16, 19.4);
  context.lineTo(16, 27.4);
  context.stroke();
  context.lineJoin = 'round';

  // 反光：一道斜向高光带自上而下掠过标记，像光滑表面在反光；
  // source-atop 保证只在图标已有像素上叠加，不会洒出方形亮块。
  const sweep = -10 + phase * (size + 20);
  const sheen = context.createLinearGradient(9, sweep - 7, 23, sweep + 7);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0)');
  sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0.8)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  context.globalCompositeOperation = 'source-atop';
  context.fillStyle = sheen;
  context.fillRect(0, 0, size, size);
  context.globalCompositeOperation = 'source-over';

  return context.getImageData(0, 0, MARK_IMAGE_SIZE, MARK_IMAGE_SIZE);
}

// 营销契机标记反光：白色高光带自上而下扫过，2s 一轮。只驱动图标纹理（updateImage），
// 不再有绿色光晕脉冲 —— 光晕图层已移除。尊重 prefers-reduced-motion：动效偏好关闭时
// 不启动 rAF，图标停在 SHEEN_STATIC_PHASE 的静态帧。
const SHEEN_VISIBLE_CHECK_FRAMES = 20;

function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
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

// 营销契机感叹号是「有契机」的唯一提示，必须压在其他图层之上（点位、标注、旗子、徽标、
// 同坐标气泡、关系线）。样式里已把它排在 companyLayerDefs 末尾，这里再 moveLayer 一次
// 提到图层数组最顶；聚合模式切换重建后也要再提一次，否则会随重建回到气泡下面。
function raiseOpportunityMark(map) {
  const id = MAP_LAYER_IDS.companyOpportunityMark;
  if (map.getLayer(id)) map.moveLayer(id);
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
  raiseOpportunityMark(map);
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
  // 链外供销对端（[{ name, count, relations }]）：没有坐标，环绕选中企业排布。
  offChainPeers = [],
  selectedEntityName = '',
  clusterCompanies = true,
  // 图例开关：false 时把对应图层隐藏（不改数据源，勾回来即恢复）。
  showMarketingFlags = true,
  showOpportunityMarks = true,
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
      // 底图切片到 z12，靠 overzoom 放大；z17 以上放大倍数过高、道路几何退化
      // 成零星线条，因此把可缩放下限停在 16，避免用户拖到空白画布。
      maxZoom: 16,
      maxBounds: MAP_BOUNDS,
      // 署名改用自绘控件（见 AttributionToggleControl），关闭 MapLibre 内置署名控件，
      // 避免其 compact 模式随交互自动展开。
      attributionControl: false,
      dragRotate: false,
      cooperativeGestures: false,
    });
    map.addControl(new ZoomToolbarControl(), 'bottom-right');
    map.addControl(new AttributionToggleControl(), 'bottom-right');
    // 仓库默认不带 OSM 街道底图（public/map/osm-china.pmtiles）。缺文件时
    // pmtiles 协议会抛 "Wrong magic number"，按约定回退到 Natural Earth 兜底几何。
    // 只吞这一特定错误，其他地图错误照常输出，避免掩盖真实问题。
    map.on('error', (event) => {
      const message = String(event?.error?.message || event?.error || '');
      if (/PMTiles|magic number/i.test(message)) return;
      console.error(event?.error || event);
    });
    map.on('styleimagemissing', (event) => {
      if (
        [
          'contacted-check',
          'bank-badge',
          'credit-shield',
          'marketing-flag',
          'relation-arrow',
          OPPORTUNITY_MARK_IMAGE,
        ].includes(event.id)
      )
        registerBankMarkerImages(map);
    });
    map.on('load', () => {
      registerBankMarkerImages(map);
      raiseOpportunityMark(map);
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
          // 链外对端的关系线：说明卡不提供「查看企业」（对端没有信息卡）。
          offChain: relationHit.properties.offChain || '',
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

  // 营销契机动效：只做感叹号标记反光（逐帧换图标纹理）。
  // 只在当前视图确有契机点时更新，否则空转不重绘（全国视图一个契机点都没有的行业不烧 GPU）。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || prefersReducedMotion()) return undefined;
    const layerId = MAP_LAYER_IDS.companyOpportunityMark;
    const startedAt = performance.now();
    let frame = 0;
    let frames = 0;
    let visible = true;
    let lastSheen = 0;
    const tick = (now) => {
      frame = window.requestAnimationFrame(tick);
      if (!map.getLayer(layerId)) return;
      if (frames++ % SHEEN_VISIBLE_CHECK_FRAMES === 0) {
        visible = map.queryRenderedFeatures({ layers: [layerId] }).length > 0;
      }
      if (!visible) return;
      // 感叹号反光：20fps 重画 32×32 图标并替换纹理，慢动效这个频率足够顺滑。
      // updateImage 本身不保证触发重绘（之前是脉冲层的 setPaintProperty 顺带把画面刷新），
      // 光晕去掉后必须显式 triggerRepaint，否则纹理换了但画面停在旧帧，反光看起来是死的。
      if (now - lastSheen >= SHEEN_MIN_FRAME_GAP) {
        lastSheen = now;
        if (map.hasImage(OPPORTUNITY_MARK_IMAGE)) {
          const sheenPhase = ((now - startedAt) % SHEEN_DURATION) / SHEEN_DURATION;
          map.updateImage(OPPORTUNITY_MARK_IMAGE, opportunityMarkImageData(sheenPhase));
          map.triggerRepaint();
        }
      }
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [mapReady]);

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

  // 图例开关 → 图层可见性。行业切换会重建 companies 图层（营销旗/契机图层随之重建），
  // 所以 clusterCompanies 也在依赖里，重建后把当前开关状态重新落一遍。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const apply = (layerId, visible) => {
      if (map.getLayer(layerId))
        map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    };
    apply(MAP_LAYER_IDS.companyMarketingFlag, showMarketingFlags);
    apply(MAP_LAYER_IDS.companyOpportunityMark, showOpportunityMarks);
  }, [clusterCompanies, mapReady, showMarketingFlags, showOpportunityMarks]);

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
    // 关系线（链内 + 链外）统一在这里重算：链外对端没有经纬度，点位按「固定像素半径
    // 环绕选中企业」算出来，缩放级别一变屏幕半径就变，所以 zoomend 时要再算一遍。
    const renderRelations = () => {
      // 同一对企业在「客户表」和「供应商表」各有一条记录，选中视角下它们会变成同一条线
      // （同色同向），按「起点>终点 + 线色」去重，避免一条边叠两根线、两份箭头。
      const drawnRelationKeys = new Set();
      const relationshipFeatures = [];
      const addRelation = (from, to, relation) => {
        const feature = relationFeature(from, to, relation, selectedEntityName);
        if (!feature) return null;
        // 去重键用「两端企业 + 线色」：不能用坐标做键 —— 同一城市的企业坐标重合，
        // 会把不同的对端错误合并成一条。
        const key = `${normalize(feature.properties.from)}>${normalize(feature.properties.to)}|${
          feature.properties.lineColor
        }`;
        if (drawnRelationKeys.has(key)) return null;
        drawnRelationKeys.add(key);
        return feature;
      };
      relationsForSelected.forEach((relation) => {
        const feature = addRelation(
          locationByName.get(normalize(relation.from)),
          locationByName.get(normalize(relation.to)),
          relation,
        );
        if (feature) relationshipFeatures.push(feature);
      });
      // 链外供销商：按对端合并成点位，铺在选中企业周围的同心圆上（无坐标，不可点开信息卡）。
      const offChainPointFeatures = [];
      const focusCompany = locationByName.get(normalize(selectedEntityName));
      if (focusCompany?.location && offChainPeers.length) {
        const focusLng = Number(focusCompany.location.lng);
        const focusLat = Number(focusCompany.location.lat);
        const center = map.project([focusLng, focusLat]);
        const offsets = offChainRingOffsets(offChainPeers.length);
        const focusPoint = { name: focusCompany.name, location: { lng: focusLng, lat: focusLat } };
        const lookup = new Map([[normalize(focusCompany.name), focusPoint]]);
        offChainPeers.forEach((peer, index) => {
          const offset = offsets[index];
          if (!offset) return;
          const point = map.unproject([center.x + offset.dx, center.y + offset.dy]);
          const peerPoint = { name: peer.name, location: { lng: point.lng, lat: point.lat } };
          lookup.set(normalize(peer.name), peerPoint);
          offChainPointFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
            properties: { name: peer.name, count: peer.count },
          });
          peer.relations.forEach((relation) => {
            const feature = addRelation(
              lookup.get(normalize(relation.from)),
              lookup.get(normalize(relation.to)),
              relation,
            );
            if (feature) {
              // offChain 标记：关系说明卡里对这类线不提供「查看企业」（点开也没有信息卡）。
              relationshipFeatures.push({
                ...feature,
                properties: { ...feature.properties, offChain: peer.name },
              });
            }
          });
        });
      }
      const relationSource = map.getSource(MAP_SOURCE_IDS.relations);
      if (relationSource) {
        relationSource.setData({ type: 'FeatureCollection', features: relationshipFeatures });
      }
      const offChainSource = map.getSource(MAP_SOURCE_IDS.offChainCompanies);
      if (offChainSource) {
        offChainSource.setData({ type: 'FeatureCollection', features: offChainPointFeatures });
      }
    };
    renderRelations();
    map.on('zoomend', renderRelations);
    return () => map.off('zoomend', renderRelations);
  }, [
    data.companies,
    mapReady,
    marketingFlagFeatures,
    offChainPeers,
    overlapFeatures,
    relationsForSelected,
    selectedEntityName,
    visibleFeatures,
  ]);

  // 链外供销商 hover：只显示企业名称（这类企业没有信息卡，不做点击选中）。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return undefined;
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 9,
      maxWidth: '260px',
      className: 'map-offchain-popup',
    });
    let currentName = '';
    const handleMove = (event) => {
      const name = event.features?.[0]?.properties?.name;
      if (!name) return;
      if (name !== currentName) {
        currentName = name;
        popup.setLngLat(event.lngLat).setText(name).addTo(map);
      } else {
        popup.setLngLat(event.lngLat);
      }
    };
    const handleLeave = () => {
      currentName = '';
      popup.remove();
    };
    map.on('mousemove', MAP_LAYER_IDS.offChainPoint, handleMove);
    map.on('mouseleave', MAP_LAYER_IDS.offChainPoint, handleLeave);
    return () => {
      map.off('mousemove', MAP_LAYER_IDS.offChainPoint, handleMove);
      map.off('mouseleave', MAP_LAYER_IDS.offChainPoint, handleLeave);
      popup.remove();
    };
  }, [mapReady]);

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
