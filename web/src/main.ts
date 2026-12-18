import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import { Map as MaplibreMap, ScaleControl } from 'maplibre-gl';
import { MapboxOverlay } from '@deck.gl/mapbox';
import type { PathLayer } from '@deck.gl/layers';
import type { Layer } from '@deck.gl/core';
import type {
  NetworkStats,
  NetworkGenerationInfo,
  RoadFeature,
  RoadFeatureCollection,
  SearchTrace,
  TransferPoint,
  WeightProfile,
  WSMessage,
} from '@gisalgo/shared';
import {
  connectWebSocket,
  fetchHealth,
  fetchNearestIntersection,
  fetchNetwork,
  fetchNetworkByMode,
  fetchTransferPoints,
  retryWhenServerNotReady,
  type WsStatus,
} from './api-client';
import {
  MAP_THEME_LABELS,
  MAP_THEME_STYLE_URLS,
  WUHAN_CENTER,
  WUHAN_ZOOM,
  buildRoadRenderModel,
  createPerformanceMonitor,
  createPerformanceStatus,
  createRoadColorControl,
  createModeControl,
  createPathSelection,
  createRoadsLayerFromView,
  createTransferPointOverlay,
  createTransferPointsLayers,
  createThemeControl,
  fetchTrafficProfile,
  isBasemapReachable,
  loadBasemapStyle,
  queryRoadViewport,
  readStoredMapTheme,
  shouldShowTransferLabels,
  storeMapTheme,
  subscribePerformanceSnapshots,
  transportationLayerIds,
  travelModeLabel,
  unwrapRoadFeature,
  toTrafficQueryOptions,
  type DisplayMode,
  type MapTheme,
  type PathSelectionHandle,
  type RoadBounds,
  type RoadColorMode,
  type RoadRenderItem,
  type RoadRenderModel,
  type RoadViewportResult,
  type RoadTrafficContext,
  type TrafficProfileResponse,
  type TrafficSelectionState,
} from './map/index.js';
import {
  createStatsPanel,
  fetchStats,
  fetchWeightProfile,
  type StatsPanelHandle,
} from './panels/stats/index.js';
import { createPropertyPanel } from './panels/property/index.js';
import { createWeightPanel, type WeightPanelHandle } from './panels/weight/index.js';
import {
  createNetworkEditor,
  createNetworkSelectionLayers,
  createTurnEditor,
  createTurnRestrictionLayers,
  type NetworkEditorHandle,
  type NetworkSelection,
  type TurnEditorHandle,
} from './panels/editor/index.js';
import {
  buildSearchTraceGeometry,
  createSearchReplayPanel,
  neededTraceEdgeIds,
  type SearchReplayPanelHandle,
} from './replay/index.js';

/** 选路模块句柄；在 main() 中创建后供面板回调使用。 */
let pathSelection: PathSelectionHandle | null = null;
let searchReplay: SearchReplayPanelHandle | null = null;
/** 权重或着色模式变化后由宿主重建路网图层。 */
let refreshRoadLayer: (() => void) | null = null;
let refreshTransferPointPresentation: (() => void) | null = null;
let roadSpeedTable: Readonly<Record<string, number>> = {};
/** 当前成功显示的交通模式；全量基础图降级时为 null。 */
let currentMode: DisplayMode | null = null;
/**
 * 全局权重配置(速度系数与等级限速覆盖),由权重面板维护。
 *
 * 职责划分(issue #45):优化目标(time / distance)归起终点选路卡,
 * 权重面板只管全局权重参数,两者不重复提供同一入口。
 */
let weightProfile: WeightProfile = {
  metric: 'time',
  speedFactor: 1,
  speedOverridesKmh: {},
};
/** D 的 /api/weights/traffic 时间槽与事件场景；未取到时按无交通基线着色。 */
let trafficData: TrafficProfileResponse | null = null;
/** 与权重面板时段模拟同步的当前时段状态。 */
let trafficState: TrafficSelectionState = {
  hourEnabled: false,
  hourOfDay: 8.5,
  congestionEnabled: true,
  eventsEnabled: true,
};
let syncTrafficControl: ((state: TrafficSelectionState) => void) | null = null;
let refreshTrafficStats: (() => void) | null = null;
let trafficRecomputeTimer: number | undefined;

function currentRoadTrafficContext(mode: RoadColorMode): RoadTrafficContext {
  return {
    profile: trafficData?.congestion ?? null,
    events: trafficData?.events ?? [],
    hourOfDay: trafficState.hourOfDay,
    congestionEnabled: trafficState.congestionEnabled,
    eventsEnabled: trafficState.eventsEnabled,
    // 切换到“按拥堵”时先用当前时段做可视化预览；时段回放/统计/路径仍由 hourEnabled 控制。
    enabled: trafficState.hourEnabled || mode === 'congestion',
  };
}

function currentRoadColorUpdateKey(mode: RoadColorMode): string {
  return [
    mode,
    weightProfile.speedFactor,
    JSON.stringify(weightProfile.speedOverridesKmh),
    JSON.stringify(roadSpeedTable),
    trafficState.hourEnabled ? trafficState.hourOfDay : 'off',
    trafficState.congestionEnabled ? 'c1' : 'c0',
    trafficState.eventsEnabled ? 'e1' : 'e0',
    trafficData?.congestion.slotMinutes ?? 0,
    trafficData?.events.length ?? 0,
  ].join('|');
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`缺少元素 #${id}`);
  return el;
}

function setChip(el: HTMLElement, label: string, ok: boolean | null): void {
  el.textContent = label;
  el.classList.toggle('chip-ok', ok === true);
  el.classList.toggle('chip-bad', ok === false);
  el.classList.toggle('chip-wait', ok === null);
}

interface CollapsibleSection {
  element: HTMLElement;
}

/** 把面板包成可收起的独立分区：固定的标题条 + 可独立滚动的内容区。 */
function createCollapsibleSection(
  title: string,
  content: HTMLElement,
  defaultCollapsed = false,
): CollapsibleSection {
  const section = document.createElement('section');
  section.className = 'side-section';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'side-section__toggle';

  const label = document.createElement('span');
  label.textContent = title;
  label.className = 'side-section__label';

  const chevron = document.createElement('span');
  chevron.className = 'side-section__chevron';
  chevron.setAttribute('aria-hidden', 'true');

  toggle.append(label, chevron);

  const body = document.createElement('div');
  body.className = 'side-section__body';
  body.append(content);

  function setCollapsed(collapsed: boolean): void {
    section.classList.toggle('is-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    chevron.textContent = collapsed ? '▸' : '▾';
  }

  toggle.addEventListener('click', () => {
    setCollapsed(!section.classList.contains('is-collapsed'));
  });

  section.append(toggle, body);
  setCollapsed(defaultCollapsed);

  return { element: section };
}

/**
 * 把统计与权重面板挂载到右侧栏,并接上实时接口。
 * 面板只在路网加载成功后初始化(此时服务端已完成拓扑组装)。
 */
async function initStatsPanel(): Promise<void> {
  const host = document.getElementById('side-panels');
  if (host === null) return;

  const statsPanel = createStatsPanel();
  host.append(createCollapsibleSection('路网与拓扑', statsPanel.element, true).element);

  // 权重配置面板(issue #45):与统计面板并列,可独立收起。
  const weightPanel = createWeightPanel({
    onChange: (profile, traffic) => {
      weightProfile = { ...weightProfile, ...profile };
      trafficState = traffic ? { ...traffic } : { ...trafficState, hourEnabled: false };
      syncTrafficControl?.(trafficState);
      refreshRoadLayer?.();
      void refreshStats(statsPanel, weightPanel);
      // 权重参数影响"用时最短"口径的路径,配置变化后重算当前路径。
      pathSelection?.recompute();
    },
  });
  refreshTrafficStats = () => void refreshStats(statsPanel, weightPanel);
  host.append(createCollapsibleSection('权重配置', weightPanel.element, true).element);

  const profileResponse = await fetchWeightProfile();
  if (profileResponse !== null) {
    roadSpeedTable = profileResponse.speedTable;
    refreshRoadLayer?.();
  }
  await refreshStats(statsPanel, weightPanel);
}

/**
 * 按当前权重配置重新拉取统计,并回填统计面板与权重面板。
 *
 * @param statsPanel 统计面板句柄。
 * @param weightPanel 权重面板句柄。
 * @remarks 服务端冷启动时要载入派生数据并重建拓扑,前端可能先加载完成;
 * 这里对网络层失败重试,避免把「还没起来」误判成「接口坏了」。
 */
async function refreshStats(
  statsPanel: StatsPanelHandle,
  weightPanel: WeightPanelHandle,
): Promise<void> {
  let stats: NetworkStats | null = null;
  try {
    stats = await retryWhenServerNotReady(() =>
      fetchStats({
        metric: weightProfile.metric,
        speedFactor: weightProfile.speedFactor,
        speedOverridesKmh: weightProfile.speedOverridesKmh,
        ...toTrafficQueryOptions(trafficState),
      }),
    );
  } catch {
    stats = null;
  }
  if (stats === null) {
    statsPanel.setSource('接口不可用', false);
    return;
  }
  statsPanel.render(stats);
  statsPanel.setSource('实时接口', true);
  weightPanel.update(stats);
}

async function main(): Promise<void> {
  const initialTheme = readStoredMapTheme(window.localStorage);
  let mapTheme: MapTheme = initialTheme;
  document.documentElement.dataset.theme = initialTheme;
  const basemapOnline = await isBasemapReachable(MAP_THEME_STYLE_URLS[initialTheme]);
  const initialStyle = await loadBasemapStyle(initialTheme, basemapOnline);
  setChip(
    $('chip-basemap'),
    basemapOnline
      ? `底图 · ${MAP_THEME_LABELS[initialTheme]}`
      : `底图 · ${MAP_THEME_LABELS[initialTheme]}（离线降级）`,
    basemapOnline,
  );

  const map = new MaplibreMap({
    container: 'map',
    style: initialStyle,
    center: WUHAN_CENTER,
    zoom: WUHAN_ZOOM,
    attributionControl: { compact: true },
  });
  const performanceStatus = createPerformanceStatus();
  document.getElementById('hud-status')?.append(performanceStatus.element);
  const performanceMonitor = createPerformanceMonitor();
  const unsubscribePerformance = subscribePerformanceSnapshots((snapshot) =>
    performanceStatus.update(snapshot),
  );
  performanceStatus.update(performanceMonitor.getSnapshot());
  performanceMonitor.start();
  window.addEventListener(
    'beforeunload',
    () => {
      unsubscribePerformance();
      performanceMonitor.dispose();
    },
    { once: true },
  );
  const scaleControl = new ScaleControl({ maxWidth: 120, unit: 'metric' });
  const scaleElement = scaleControl.onAdd(map);
  document.getElementById('map-scale')?.append(scaleElement);

  const suppressBasemapTransportation = (): void => {
    if (!map.isStyleLoaded()) return;
    for (const layerId of transportationLayerIds(map.getStyle().layers)) {
      map.setLayoutProperty(layerId, 'visibility', 'none');
    }
  };
  map.on('style.load', suppressBasemapTransportation);
  if (map.isStyleLoaded()) suppressBasemapTransportation();

  const applyTheme = async (theme: MapTheme): Promise<void> => {
    mapTheme = theme;
    document.documentElement.dataset.theme = theme;
    storeMapTheme(window.localStorage, theme);
    map.setStyle(await loadBasemapStyle(theme, basemapOnline));
    setChip(
      $('chip-basemap'),
      basemapOnline
        ? `底图 · ${MAP_THEME_LABELS[theme]}`
        : `底图 · ${MAP_THEME_LABELS[theme]}（离线降级）`,
      basemapOnline,
    );
    refreshTransferPointPresentation?.();
  };

  const themeControl = createThemeControl({
    initialTheme,
    onChange: (theme) => void applyTheme(theme),
  });
  (document.getElementById('app') ?? document.body).append(themeControl.element);

  const propertyPanel = createPropertyPanel();
  propertyPanel.element.classList.add('gis-property--floating');
  (document.getElementById('app') ?? document.body).append(propertyPanel.element);

  const modeControl = createModeControl({
    initialMode: 'car',
    onChange: (mode) => void activateMode(mode),
  });
  (document.getElementById('app') ?? document.body).append(modeControl.element);

  function showProperty(feature: RoadFeature, x: number, y: number): void {
    propertyPanel.show(feature);
    const panel = propertyPanel.element;
    const margin = 12;
    const offset = 14;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    let left = x + offset;
    let top = y + offset;
    if (left + width > window.innerWidth - margin) left = x - width - offset;
    if (top + height > window.innerHeight - margin) top = y - height - offset;
    panel.style.left = `${Math.max(margin, left)}px`;
    panel.style.top = `${Math.max(margin, top)}px`;
  }

  const hideProperty = (): void => propertyPanel.hide();

  /** 坐标是否落在当前视口内(留一点余量)。 */
  const inViewport = (position: [number, number]): boolean => {
    const bounds = map.getBounds();
    return bounds.contains(position);
  };

  // 转换点图标覆盖层:Font Awesome 图标画在地图之上(详见 transfer-point-overlay.ts 的说明)。
  const transferOverlay = createTransferPointOverlay(map);

  let roadsLayer: PathLayer<RoadRenderItem> | null = null;
  let roadRenderModel: RoadRenderModel | null = null;
  let roadViewport: RoadViewportResult | null = null;
  let roadColorMode: RoadColorMode = 'highway';
  let transferPoints: TransferPoint[] = [];
  let transferPointLayers: Layer[] = [];
  let restrictionLayers: Layer[] = [];
  let editorHighlightLayers: Layer[] = [];
  const currentRoadNames = new Map<number, string>();
  const currentRoadGeometries = new Map<number, RoadFeature['geometry']['coordinates']>();
  let turnEditor: TurnEditorHandle | null = null;
  let networkEditor: NetworkEditorHandle | null = null;
  let modeRequestToken = 0;
  let lastNetworkGeneration = 0;
  let wayNodesPromise: Promise<ReadonlyMap<number, number[]>> | null = null;

  const loadWayNodesIndex = (): Promise<ReadonlyMap<number, number[]>> => {
    if (wayNodesPromise === null) {
      wayNodesPromise = fetch('/api/export?format=gisalgo-custom')
        .then(async (response) => {
          if (!response.ok) throw new Error('读取道路节点序列失败');
          const data = (await response.json()) as {
            ways?: Array<{ id?: unknown; nds?: unknown }>;
          };
          const index = new Map<number, number[]>();
          for (const way of data.ways ?? []) {
            if (typeof way.id !== 'number' || !Array.isArray(way.nds)) continue;
            const nds = way.nds.filter((id): id is number => typeof id === 'number');
            if (nds.length >= 2) index.set(way.id, nds);
          }
          return index;
        })
        .catch((error: unknown) => {
          wayNodesPromise = null;
          throw error;
        });
    }
    return wayNodesPromise;
  };

  /** 把路网图层与选路图层合成一次，统一交给 deck.gl。 */
  const refreshLayers = (): void => {
    const layers: Layer[] = [];
    if (roadsLayer !== null) layers.push(roadsLayer);
    layers.push(...transferPointLayers);
    layers.push(...restrictionLayers);
    layers.push(...editorHighlightLayers);
    if (searchReplay !== null) layers.push(...searchReplay.getLayers());
    // 起终点标记压在回放图层之上；A* 回放时选路卡的静态整条路径会自动隐藏。
    if (pathSelection !== null) layers.push(...pathSelection.getLayers());
    overlay.setProps({ layers });
  };

  // 一次原生点击会经 MapboxOverlay 转发出两个 deck click(拾取命中 + 空拾取),
  // 显示后 150ms 内到达的空拾取视为同一次点击的伴生事件,不关闭
  let lastShowAt = 0;
  const overlay = new MapboxOverlay({
    layers: [],
    // 悬停可点选道路时光标变 pointer,其余保持默认抓取手;按住左键拖动(平移)时不切换
    onHover: (info, event) => {
      if (pathSelection?.isActive() === true) return; // 选点模式由模块自己管光标
      const dragging = (((event as { srcEvent?: MouseEvent }).srcEvent?.buttons ?? 0) & 1) === 1;
      map.getCanvas().style.cursor = info.object && !dragging ? 'pointer' : '';
    },
    onClick: (info) => {
      const pickMode = networkEditor?.getPickMode() ?? null;
      if (pickMode === 'node') {
        if (info.coordinate && info.coordinate.length >= 2) {
          void networkEditor?.captureMapCoordinate(info.coordinate[0]!, info.coordinate[1]!);
        }
        return true;
      }
      if (pickMode === 'way') {
        const picked = unwrapRoadFeature(info.object);
        if (picked !== null) void networkEditor?.captureRoad(picked);
        return true;
      }
      if (pathSelection?.isActive() === true) return true; // 选点模式下不弹道路属性
      const feature = unwrapRoadFeature(info.object);
      if (feature !== null && info.coordinate) {
        showProperty(feature, info.x, info.y);
        lastShowAt = performance.now();
      } else if (performance.now() - lastShowAt > 150) {
        hideProperty();
      }
      return true;
    },
  });
  map.addControl(overlay);

  const currentRoadBounds = (): RoadBounds => {
    const bounds = map.getBounds();
    return {
      minLon: bounds.getWest(),
      minLat: bounds.getSouth(),
      maxLon: bounds.getEast(),
      maxLat: bounds.getNorth(),
    };
  };

  const rebuildRoadsLayer = (): void => {
    roadsLayer =
      roadViewport === null
        ? null
        : createRoadsLayerFromView(roadViewport.items, roadViewport.lod, {
            colorMode: roadColorMode,
            colorUpdateKey: currentRoadColorUpdateKey(roadColorMode),
            speedContext: {
              speedFactor: weightProfile.speedFactor,
              speedOverridesKmh: weightProfile.speedOverridesKmh,
              speedTable: roadSpeedTable,
              traffic: currentRoadTrafficContext(roadColorMode),
            },
          });
    refreshLayers();
  };
  refreshRoadLayer = rebuildRoadsLayer;

  const updateRoadViewport = (loadStartedAt?: number): void => {
    if (roadRenderModel === null) {
      roadViewport = null;
      roadsLayer = null;
      refreshLayers();
      performanceMonitor.setRoadRender(null);
      return;
    }
    const viewport = queryRoadViewport(roadRenderModel, currentRoadBounds(), map.getZoom());
    roadViewport = viewport;
    rebuildRoadsLayer();
    performanceMonitor.setRoadRender({
      lod: viewport.lod,
      zoom: viewport.zoom,
      sourceWayCount: roadRenderModel.totalWayCount,
      visibleWayCount: viewport.visibleWayCount,
      totalVertexCount: roadRenderModel.totalVertexCount,
      renderedVertexCount: viewport.renderedVertexCount,
      indexBuildMs: roadRenderModel.buildMs,
      viewportQueryMs: viewport.queryMs,
    });
    if (loadStartedAt !== undefined) {
      performanceMonitor.setNetworkLoadMs(performance.now() - loadStartedAt);
    }
  };

  const installRoadNetwork = (features: RoadFeature[], loadStartedAt: number): void => {
    roadRenderModel = buildRoadRenderModel(features);
    updateRoadViewport(loadStartedAt);
  };

  const roadColorControl = createRoadColorControl({
    initialMode: roadColorMode,
    initialTrafficHour: trafficState.hourOfDay,
    onTrafficHourChange: (hour, playing) => {
      trafficState = { ...trafficState, hourEnabled: true, hourOfDay: hour };
      refreshRoadLayer?.();
      if (playing) return;
      if (trafficRecomputeTimer !== undefined) window.clearTimeout(trafficRecomputeTimer);
      trafficRecomputeTimer = window.setTimeout(() => {
        trafficRecomputeTimer = undefined;
        refreshTrafficStats?.();
        pathSelection?.recompute();
      }, 180);
    },
    onChange: (mode) => {
      roadColorMode = mode;
      document.documentElement.dataset.roadColorMode = mode;
      rebuildRoadsLayer();
    },
  });
  document.documentElement.dataset.roadColorMode = roadColorMode;
  syncTrafficControl = (state) =>
    roadColorControl.setTrafficHour(state.hourOfDay, state.hourEnabled);
  window.addEventListener('beforeunload', () => roadColorControl.dispose(), { once: true });
  void fetchTrafficProfile().then((data) => {
    trafficData = data;
    roadColorControl.setTrafficStatus(
      data === null ? 'unavailable' : 'ready',
      data?.congestion.slotMinutes,
    );
    refreshRoadLayer?.();
  });

  // 左栏堆叠容器:选路卡与转向编辑器纵向排布。
  // 两者原本各自写死 top 偏移,转向编辑器一展开就会压到选路卡上(选路卡加了跨模态行后更高),
  // 改成同一容器内常规流排布,展开/收起都不会互相遮挡。
  const leftStack = document.createElement('div');
  leftStack.className = 'left-stack';
  (document.getElementById('app') ?? document.body).append(leftStack);
  const networkActions = document.createElement('div');
  networkActions.className = 'left-stack__actions';
  leftStack.append(networkActions);
  (document.getElementById('app') ?? document.body).append(roadColorControl.element);

  let replayRequestToken = 0;
  let baseFeaturesPromise: Promise<RoadFeature[]> | null = null;
  const loadBaseFeatures = (): Promise<RoadFeature[]> => {
    if (baseFeaturesPromise === null) {
      baseFeaturesPromise = fetchNetwork().then((collection) => collection.features);
    }
    return baseFeaturesPromise;
  };
  const handleSearchTraceChange = (
    result: { trace: SearchTrace; coordinates: [number, number][] } | null,
  ): void => {
    const token = ++replayRequestToken;
    if (result === null) {
      searchReplay?.clear();
      return;
    }
    void loadBaseFeatures()
      .then((features) => {
        if (token !== replayRequestToken || searchReplay === null) return;
        const needed = neededTraceEdgeIds(result.trace.steps, result.trace.frontiers);
        searchReplay.setTrace({
          trace: result.trace,
          finalCoordinates: result.coordinates,
          geometry: buildSearchTraceGeometry(features, needed),
        });
        pathSelection?.setReplayDisplayed(true);
      })
      .catch((error: unknown) => {
        if (token === replayRequestToken) searchReplay?.clear();
        console.error('A* 回放几何准备失败', error);
      });
  };
  searchReplay = createSearchReplayPanel({
    onLayersChange: refreshLayers,
    onDismiss: () => pathSelection?.setReplayDisplayed(false),
  });
  (document.getElementById('app') ?? document.body).append(searchReplay.element);

  pathSelection = createPathSelection({
    map,
    container: leftStack,
    onLayersChange: refreshLayers,
    onActiveChange: (active) => {
      if (active) hideProperty();
    },
    // 路径按当前显示的交通模态计算：具体模态走该模态子图并应用该模态的禁转表，
    // 'all'（全量基础路网）不下发 mode，服务端走基础图、不施加禁转。
    getMode: () => currentMode ?? 'all',
    // 全局权重参数(issue #45):权重面板调整速度系数/限速覆盖后,路径按新配置重算。
    getWeightParams: () => ({
      speedFactor: weightProfile.speedFactor,
      speedOverridesKmh: weightProfile.speedOverridesKmh,
    }),
    onSearchTraceChange: handleSearchTraceChange,
    getTrafficParams: () => toTrafficQueryOptions(trafficState),
  });

  turnEditor = createTurnEditor({
    getMode: () => currentMode,
    getRoadName: (wayId) => currentRoadNames.get(wayId) ?? `Way ${wayId}`,
    // 转向限制栏展开时，点击地图可拾取最近的路口(issue #43)；
    // 收起时不注册任何地图监听，点击地图仍是道路属性卡的原有行为。
    map,
    onIntersectionSelected: (intersection) => {
      // 拾取路口与道路属性卡互斥:命中路口后收起属性卡,避免两套信息同时占屏。
      hideProperty();
      map.easeTo({
        center: intersection.position,
        zoom: Math.max(map.getZoom(), 16),
        duration: 450,
      });
    },
    onIntersectionFocus: (intersection) => {
      map.easeTo({
        center: intersection.position,
        zoom: Math.max(map.getZoom(), 16),
        duration: 450,
      });
    },
    onRestrictionChange: (intersection) => {
      restrictionLayers = createTurnRestrictionLayers(intersection, currentRoadGeometries);
      refreshLayers();
    },
    // 禁转已落盘：重算当前路径，使新禁转立即体现在路径结果上（绕行或变为不可达）。
    onRestrictionsSaved: () => {
      pathSelection?.recompute();
    },
  });
  networkEditor = createNetworkEditor({
    onNetworkChanged: (info) => refreshNetworkFromGeneration(info),
    actionsContainer: networkActions,
    onSelectionChange: (selection: NetworkSelection | null) => {
      editorHighlightLayers = createNetworkSelectionLayers(selection);
      refreshLayers();
    },
    onPickModeChange: (mode) => {
      if (mode !== null) {
        pathSelection?.setActive(false);
        hideProperty();
        map.getCanvas().style.cursor = 'crosshair';
      } else if (pathSelection?.isActive() !== true) {
        map.getCanvas().style.cursor = '';
      }
    },
    resolveNodeAt: async (lon, lat) => {
      if (currentMode === null || currentMode === 'all') return null;
      const found = await fetchNearestIntersection(lon, lat, currentMode);
      return found === null ? null : { nodeId: found.nodeId, position: found.position };
    },
    resolveWayNodes: async (wayId) => {
      try {
        return (await loadWayNodesIndex()).get(wayId) ?? null;
      } catch {
        return null;
      }
    },
  });
  // 路网编辑器与转向编辑器进入左栏堆叠容器,彼此上下排布。
  leftStack.append(networkEditor.element, turnEditor.element);

  const refreshTransferPoints = (): void => {
    // 城市级缩放只画小点;放大到路口级后改用 Font Awesome 图标(DOM 覆盖层)。
    transferPointLayers = createTransferPointsLayers(transferPoints, map.getZoom(), mapTheme);
    refreshLayers();
    // 图标只画视口内的点,避免城市级下生成上千个 DOM 节点。
    const visible = shouldShowTransferLabels(map.getZoom())
      ? transferPoints.filter((point) => inViewport(point.position))
      : [];
    transferOverlay.setPoints(visible);
  };
  refreshTransferPointPresentation = refreshTransferPoints;

  async function activateMode(mode: DisplayMode, initial = false): Promise<void> {
    if (!initial && currentMode === mode) return;

    const loadStartedAt = performance.now();
    const token = ++modeRequestToken;
    const label = travelModeLabel(mode);
    hideProperty();
    turnEditor?.setMode(null);
    pathSelection?.setActive(false);
    pathSelection?.clear();
    modeControl.setBusy(true);
    modeControl.setStatus(`${label}路网加载中…`, 'pending');

    try {
      let network: RoadFeatureCollection;
      let points: TransferPoint[];
      if (mode === 'all') {
        network = await fetchNetwork();
        points = [];
      } else {
        [network, points] = await Promise.all([
          fetchNetworkByMode(mode),
          fetchTransferPoints(mode),
        ]);
      }
      if (token !== modeRequestToken) return;

      installRoadNetwork(network.features, loadStartedAt);
      transferPoints = points;
      transferPointLayers = createTransferPointsLayers(points, map.getZoom(), mapTheme);
      transferOverlay.setPoints(
        shouldShowTransferLabels(map.getZoom())
          ? points.filter((point) => inViewport(point.position))
          : [],
      );
      currentRoadNames.clear();
      currentRoadGeometries.clear();
      for (const feature of network.features) {
        currentRoadNames.set(
          feature.properties.id,
          feature.properties.name ?? `Way ${feature.properties.id}`,
        );
        currentRoadGeometries.set(feature.properties.id, feature.geometry.coordinates);
      }
      refreshLayers();
      currentMode = mode;
      modeControl.setMode(mode);
      turnEditor?.setMode(mode === 'all' ? null : mode);
      modeControl.setStatus(
        mode === 'all'
          ? `${label}基础路网 · ${network.features.length.toLocaleString()} 条道路`
          : `${label} · ${network.features.length.toLocaleString()} 条道路 · ${points.length.toLocaleString()} 个转换点`,
        'ok',
      );
    } catch (error) {
      if (token !== modeRequestToken) return;

      if (initial) {
        try {
          const fallbackStartedAt = performance.now();
          const baseNetwork = await fetchNetwork();
          if (token !== modeRequestToken) return;
          installRoadNetwork(baseNetwork.features, fallbackStartedAt);
          transferPoints = [];
          transferPointLayers = [];
          transferOverlay.setPoints([]);
          currentRoadNames.clear();
          currentRoadGeometries.clear();
          for (const feature of baseNetwork.features) {
            currentRoadNames.set(
              feature.properties.id,
              feature.properties.name ?? `Way ${feature.properties.id}`,
            );
            currentRoadGeometries.set(feature.properties.id, feature.geometry.coordinates);
          }
          refreshLayers();
          currentMode = 'all';
          modeControl.setMode('all');
          turnEditor?.setMode(null);
          modeControl.setStatus('多模态数据不可用，已切换到全量基础路网', 'error');
          return;
        } catch (fallbackError) {
          throw fallbackError instanceof Error ? fallbackError : error;
        }
      }

      modeControl.setMode(currentMode);
      turnEditor?.setMode(currentMode === 'all' ? null : currentMode);
      modeControl.setStatus(
        `${label}切换失败：${error instanceof Error ? error.message : '接口不可用'}`,
        'error',
      );
    } finally {
      if (token === modeRequestToken) modeControl.setBusy(false);
    }
  }

  /** 编辑/导入后的统一刷新：按 generation 去重，重建路网、转换点、LOD、统计与路径。 */
  function refreshNetworkFromGeneration(info: NetworkGenerationInfo): void {
    networkEditor?.setNetworkInfo(info);
    if (info.generation <= lastNetworkGeneration) return;
    lastNetworkGeneration = info.generation;
    wayNodesPromise = null;
    editorHighlightLayers = [];
    hideProperty();
    setChip(
      $('chip-api'),
      `API · ${info.nodeCount.toLocaleString('zh-CN')} 节点 / ${info.edgeCount.toLocaleString('zh-CN')} 边`,
      true,
    );
    void activateMode(currentMode ?? 'car', true)
      .then(() => {
        refreshTrafficStats?.();
        networkEditor?.setNetworkInfo(info);
      })
      .catch((error: unknown) => console.error('路网更新后刷新失败', error));
  }

  map.on('zoomend', refreshTransferPoints);
  map.on('moveend', refreshTransferPoints);
  map.on('moveend', () => updateRoadViewport());
  map.on('resize', () => updateRoadViewport());
  map.on('movestart', hideProperty);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideProperty();
  });

  fetchHealth()
    .then((h) => {
      networkEditor?.setNetworkInfo({
        generation: 0,
        nodeCount: h.nodeCount,
        edgeCount: h.edgeCount,
        wayCount: h.wayCount,
      });
      setChip(
        $('chip-api'),
        `API · ${h.nodeCount.toLocaleString()} 节点 / ${h.edgeCount.toLocaleString()} 边`,
        true,
      );
    })
    .catch(() => {
      setChip($('chip-api'), 'API · 不可用', false);
    });

  connectWebSocket(
    (msg: WSMessage) => {
      if (msg.type === 'hello') {
        setChip($('chip-ws'), `WS · 已连接(${msg.payload.edgeCount.toLocaleString()} 边)`, true);
      } else if (msg.type === 'network-updated') {
        setChip(
          $('chip-ws'),
          `WS · 已连接(${msg.payload.edgeCount.toLocaleString('zh-CN')} 边)`,
          true,
        );
        refreshNetworkFromGeneration(msg.payload);
      }
    },
    (status: WsStatus) => {
      if (status !== 'connected')
        setChip($('chip-ws'), `WS · ${status === 'connecting' ? '连接中…' : '断开,重连中…'}`, null);
    },
  );

  try {
    await activateMode('car', true);
  } catch (err) {
    console.error('路网数据加载失败', err);
    $('loading').textContent = '路网数据加载失败,请确认服务端已启动(/api/network)';
    return;
  }

  $('loading').remove();
  void initStatsPanel();
}

main().catch((err) => {
  console.error(err);
  $('loading').textContent = '初始化失败,详见控制台';
});
