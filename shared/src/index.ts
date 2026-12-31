/**
 * 跨端契约:领域模型、API 出入参、WS 消息。
 * 本文件由 A 维护,变更需评审;前后端禁止各自重复定义契约类型。
 */

/** OSM 路网节点(WGS84 经纬度) */
export interface RoadNode {
  id: number;
  lat: number;
  lon: number;
}

/** 有向边:相邻 OSM 节点对,归属某条 way */
export interface RoadEdge {
  id: number;
  from: number;
  to: number;
  wayId: number;
}

/** 道路要素属性(点选面板展示内容) */
export interface WayProperties {
  id: number;
  name?: string;
  highway: string;
  tags: Record<string, string>;
}

export interface RoadFeature {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: WayProperties;
}

export interface RoadFeatureCollection {
  type: 'FeatureCollection';
  features: RoadFeature[];
}

/**
 * 路径结果（server 端 Dijkstra 输出，起点→终点）。
 *
 * 跨模态路径（`segments` 提供时）的口径：
 * - `distance` 为**各段代价之和**，换乘惩罚（等待 + 接驳步行）**不计入**；
 * - `nodeIds` 是各段节点序列的拼接（节点 id 是 OSM 节点 id，跨模态通用）；
 * - `edgeIds` 在跨模态时**为空**——边 id 只在所属模态内有效，
 *   跨段的边序列由 `segments[i].edgeIds` 承担。
 */
export interface PathResult {
  /**
   * 总代价；不可达为 Infinity（此时两个序列为空）。
   * 注意 Infinity 经 JSON.stringify 会变成 null，经 REST/WS 下发前须由 API 层转换。
   */
  distance: number;
  /** 起点→终点 节点 id 序列 */
  nodeIds: number[];
  /** 对应边 id 序列（比 nodeIds 少一项）；边 id 仅在同一次装载的图内有意义，不跨版本 */
  edgeIds: number[];
  /**
   * 跨模态路径的分段明细（作业二，issue #34 的 A 决策）。
   *
   * 缺省表示单段路径，客户端沿用 `nodeIds`/`edgeIds` 绘制；
   * 提供时为跨模态路径，各段之间以转换点相接，`distance` 为各段距离之和
   * （换乘惩罚属于时间/成本口径，不计入距离）。
   */
  segments?: PathSegment[];
}

/**
 * A* 搜索轨迹的一步：一个被结算的 (node, inEdge) 状态（作业四，issue #81/#82）。
 *
 * `edgeId` 为本次结算的入边；`nodeId` 为该入边的末端节点，即当前所在节点。
 */
export interface SearchTraceStep {
  /** 结算序号（从 1 起）。 */
  step: number;
  /** 本次结算的入边 id。 */
  edgeId: number;
  /** 当前节点 id（入边末端）。 */
  nodeId: number;
  /** g：起点到当前节点的已走代价。 */
  g: number;
  /** h：当前节点到终点的启发式下界。 */
  h: number;
  /** f = g + h。 */
  f: number;
}

/** frontier 快照中的一个候选（f 最小的前 k 个之一）。 */
export interface SearchTraceFrontierEntry {
  edgeId: number;
  f: number;
}

/** frontier 边界集合快照；按步采样并设数量上限，保证轨迹体积可控。 */
export interface SearchTraceFrontierSnapshot {
  /** 对应的结算序号。 */
  step: number;
  /** 采样时优先队列元素数（含惰性删除的过期条目）。 */
  queueSize: number;
  /** f 最小的前 `frontierSize` 个元素，按 f 升序。 */
  top: SearchTraceFrontierEntry[];
}

/**
 * A* 搜索轨迹（`GET /api/path?algorithm=astar&trace=1`）。
 *
 * 三态对应前端的回放动画：`steps` 为访问扩散顺序，`frontiers` 为边界集合，
 * `finalPath` 为最终路径。所有字段对相同输入完全确定（仅 `elapsedMs` 非确定性）。
 * 服务端内部类型为 graph 模块的 `AStarTrace`，其中 `path` 在本契约中命名为
 * `finalPath`，由 API 层映射。
 */
export interface SearchTrace {
  steps: SearchTraceStep[];
  frontiers: SearchTraceFrontierSnapshot[];
  /** 最终路径（与 `PathResult` 同口径）。 */
  finalPath: PathResult;
  /** 被结算（弹出且未过期）的有向边数。 */
  expandedEdges: number;
  /** 优先队列累计弹出条目数（含惰性删除的过期条目）。 */
  poppedEntries: number;
  /** 墙钟耗时（毫秒），唯一非确定性字段。 */
  elapsedMs: number;
}

/**
 * GET /api/path 的响应体。
 *
 * 相比 `PathResult` 补充了两类前端必需的信息：
 * - `from` / `to`：请求里的经纬度被吸附到的实际节点坐标（[lon, lat]）；
 * - `coordinates`：整条路径的折线（[lon, lat]），前端可直接绘制，
 *   无需再按 edgeId 反查 way 几何。
 *
 * 采用 `extends` 而非修改 `PathResult`：后者已冻结（issue #4），
 * 这里只做非破坏性扩展。
 */
export interface PathResponse extends PathResult {
  /** 起点吸附到的节点坐标 [lon, lat] */
  from: [number, number];
  /** 终点吸附到的节点坐标 [lon, lat] */
  to: [number, number];
  /** 路径折线 [lon, lat][]，长度等于 nodeIds 长度 */
  coordinates: [number, number][];
  /**
   * 跨模态路径的换乘罚时合计（秒）：等待 + 接驳步行。
   *
   * 按契约决策**不计入** `distance`（距离只表达各段里程/时间之和），
   * 故单独下发，便于前端在"最快时间"口径下把等待与接驳显示出来。
   * 单模态路径缺省。
   */
  transferPenaltySeconds?: number;
  /**
   * 路径是否以压缩图求解（作业三，issue #69）。
   *
   * 缺省表示请求未启用压缩；`applied=false` 表示端点落在被压缩节点上，
   * 已透明回退到原图求解（结果与不压缩一致）。
   */
  compression?: {
    applied: boolean;
    /** 求解时使用的禁转表版本号。 */
    turnVersion: number;
  };
  /**
   * A* 搜索轨迹（作业四）：仅当请求同时带 `algorithm=astar` 与 `trace=1` 时提供。
   * 缺省请求不改变响应形状。
   */
  trace?: SearchTrace;
}

/** 拓扑统计报告（graph 模块 computeTopologyStats 输出）。度均为有向度（入度 + 出度）。 */
export interface TopologyStats {
  nodeCount: number;
  /** 图装载后按边 id 去重的有向边数；与 C 的 TopologyReport（原始相邻段数）口径不同 */
  edgeCount: number;
  /** 弱连通分量数（边视为无向） */
  connectedComponentCount: number;
  largestComponentSize: number;
  /**
   * 悬挂节点数（有向度 = 1）。M1 采用有向度口径：双向道路尽头（有向度 = 2）不判悬挂；
   * 无向物理邻接度口径的取舍见 issue #5 讨论，变更须走契约评审。
   */
  danglingNodeCount: number;
  /** 孤立节点数（有向度 = 0） */
  isolatedNodeCount: number;
  /** 平均度 = 2·edgeCount / nodeCount */
  averageDegree: number;
  /** 有向度 → 节点数。Map 不可 JSON 序列化，仅进程内使用，下发前须由 API 层转换。 */
  degreeDistribution: Map<number, number>;
}

/** 权重配置（路径优化目标 + 等级限速 + 全局速度系数）。 */
export interface WeightProfile {
  /** 优化目标：distance = 里程最短（米），time = 用时最短（秒）。 */
  metric: 'distance' | 'time';
  /** 全局速度系数，>0；1 表示各等级按默认限速。仅 metric='time' 时影响结果。 */
  speedFactor: number;
  /** 等级 → 限速（km/h）覆盖表，优先于默认表。仅 metric='time' 时影响结果。 */
  speedOverridesKmh: Record<string, number>;
}

/** 单个 highway 等级的统计口径。 */
export interface HighwayStat {
  highway: string;
  edgeCount: number;
  lengthMeters: number;
  /** 里程占比（0–1），按里程而非按条数。 */
  lengthShare: number;
  /** 按 lengthMeters / travelSeconds 反算的平均速度（km/h）；不可通行时为 0。 */
  averageSpeedKmh: number;
  travelSeconds: number;
}

/** 边长分布直方图的一档；maxMeters 为 null 表示最后一档无上界。 */
export interface LengthBucket {
  label: string;
  minMeters: number;
  maxMeters: number | null;
  edgeCount: number;
}

/**
 * 可序列化的拓扑指标（响应体形态）。
 * 由 `TopologyStats` 派生：仅 `degreeDistribution` 由 Map 摊成按度升序的数组，
 * 其余字段直接继承，禁止平铺副本。
 */
export interface TopologyMetrics extends Omit<TopologyStats, 'degreeDistribution'> {
  /** 有向度 → 节点数，按度升序。 */
  degreeDistribution: { degree: number; count: number }[];
}

/** 拓扑指标来源标注；用语义名而非模块路径，避免目录改名就失效。 */
export type TopologyMetricsSourceTag = 'graph-engine' | 'pending';

/**
 * 单个属性的完整率。
 * 口径：**按 way 统计**（属性来自 way 标签），不是按有向边逐条统计——
 * 同一 way 的标签会被拆成多条有向边，按边统计会把完整率重复稀释。
 */
export interface AttributeCompleteness {
  /** 已填写该属性的 way 数。 */
  filled: number;
  /** 参与统计的 way 总数。 */
  total: number;
  /** 完整率，0–1；等于 filled / total。 */
  ratio: number;
}

/** 若干属性的完整率集合。 */
export interface AttributeCompletenessReport {
  name: AttributeCompleteness;
  maxspeed: AttributeCompleteness;
  lanes: AttributeCompleteness;
  surface: AttributeCompleteness;
  oneway: AttributeCompleteness;
}

/** 网络统计响应体（GET /api/stats）。 */
export interface NetworkStats {
  /** 坐标表节点数。 */
  nodeCount: number;
  /** 参与统计的边数（端点缺失的边不计入）。 */
  edgeCount: number;
  /** 出现过的 way 数（按边集去重）。 */
  wayCount: number;
  totalLengthMeters: number;
  /** 按当前限速估算的总通行时间；与 profile.metric 无关——metric 只决定路径优化的目标。 */
  totalTravelSeconds: number;
  minEdgeMeters: number;
  maxEdgeMeters: number;
  meanEdgeMeters: number;
  medianEdgeMeters: number;
  byHighway: HighwayStat[];
  lengthHistogram: LengthBucket[];
  /** 拓扑指标；图引擎未接入时为 null。 */
  topology: TopologyMetrics | null;
  topologySource: TopologyMetricsSourceTag;
  /**
   * 道路属性完整率。**按 way 统计**（属性来自 way 标签），服务端必定提供；
   * 口径与实现见 issue #23 与 `server/src/weights/stats.ts` 的 `computeAttributeCompleteness`。
   */
  attributeCompleteness: AttributeCompletenessReport;
  /** 本次统计所用的权重配置，便于前端回显。 */
  profile: WeightProfile;
}

/** 权重配置基线响应（GET /api/weights/profile）。 */
export interface WeightProfileResponse {
  default: WeightProfile;
  /** 各等级默认限速（km/h），前端面板据此渲染限速输入项。 */
  speedTable: Readonly<Record<string, number>>;
}

/* ==================== Sprint 2 · 转向限制与多模态 ==================== */

/**
 * 交通模态。Sprint 2 的四模态子图按此枚举过滤，与 `GET /api/network?mode=`、
 * `GET /api/transfer-points?mode=` 的 `mode` 取值一致。
 */
export type TravelMode = 'car' | 'walk' | 'bike' | 'bus';

/**
 * 跨模态路径的一段（作业二，issue #34 的 A 决策）。
 *
 * 一条跨模态路径由若干段组成：段内是同一模态的连续行驶，段与段之间是换乘。
 * 单模态路径不提供该结构（`PathResult.segments` 缺省），前端按整条路径绘制即可。
 */
export interface PathSegment {
  /** 本段的交通模态。 */
  mode: TravelMode;
  /** 本段代价（米；时间口径下为秒），与 `PathResult.distance` 同量纲。 */
  distance: number;
  /** 本段节点 id 序列（起点→终点）。 */
  nodeIds: number[];
  /** 本段边 id 序列；边 id 只在所属模态内有效，不可跨段跨模态复用。 */
  edgeIds: number[];
  /** 本段折线 [lon, lat][]，长度等于 nodeIds 长度。 */
  coordinates: [number, number][];
  /** 本段起点所在的转换点 id；首段缺省（起点是用户给定的坐标）。 */
  fromTransferPoint?: number;
  /** 本段终点所在的转换点 id；末段缺省。 */
  toTransferPoint?: number;
}

/**
 * 转向限制类型。含 OSM 的 only_* 变体（专用车道：除该方向外其余转向一律禁止）。
 * 存储与算法判定一律使用 (fromEdge, toEdge) 边对；本字段只描述禁转的语义类别。
 */
export type TurnRestrictionType =
  | 'no_left_turn'
  | 'no_right_turn'
  | 'no_u_turn'
  | 'no_straight_on'
  | 'only_left_turn'
  | 'only_right_turn'
  | 'only_straight_on'
  | 'only_u_turn';

/**
 * 转向动作的几何分类，**仅供展示**。
 * 方位角差落入明确区间才给出四分类；模糊地带回退 'ambiguous'，
 * 由前端改显「驶入<道路名>（左偏 75°）」。
 */
export type TurnKind = 'left' | 'right' | 'straight' | 'u_turn' | 'ambiguous';

/** 一条禁转规则：在 viaNode 处，禁止从 fromEdge 转入 toEdge。 */
export interface TurnRestriction {
  id: number;
  /** 禁转所在路口（节点）id。 */
  viaNode: number;
  /** 入口边 id。 */
  fromEdge: number;
  /** 目标边 id。 */
  toEdge: number;
  /**
   * 禁转语义类别。由服务端按几何方位角判定后写入；
   * 客户端只提交边对，不直接指定本字段。
   */
  type: TurnRestrictionType;
  /** 'osm' 为导入所得，'manual' 为用户在编辑器中设置。 */
  source: 'osm' | 'manual';
}

/** 路口的一个转向动作（编辑器清单的一行）。 */
export interface TurnAction {
  fromEdge: number;
  toEdge: number;
  /** 入口边所属 way id，用于显示道路名。 */
  fromWayId: number;
  /** 目标边所属 way id，用于显示道路名。 */
  toWayId: number;
  /** 几何分类，仅用于展示。 */
  turnKind: TurnKind;
  /** 方位角差（度）：目标边方位角 − 入口边方位角，顺时针（右）为正。 */
  angleDelta: number;
  /** 该转向当前是否被禁止。 */
  forbidden: boolean;
  /** 该禁转是否来自 OSM 导入（用于与用户手动设置区分展示）。 */
  fromOsm: boolean;
}

/** `GET /api/intersections/:nodeId/turns` 响应。 */
export interface IntersectionTurns {
  nodeId: number;
  /** 路口位置 [lon, lat]。 */
  position: [number, number];
  /** 该路口的全部转向动作。 */
  turns: TurnAction[];
}

/**
 * `PUT /api/intersections/:nodeId/turns` 请求体。
 * 语义为**整体覆盖该路口的禁转集合**（编辑器是「完整转向清单 + 勾选」），
 * 不是逐条增删，以避免部分成功导致的状态不一致。
 */
export interface SetIntersectionTurnsRequest {
  forbidden: Array<{ fromEdge: number; toEdge: number }>;
}

/** `PUT /api/intersections/:nodeId/turns` 响应。 */
export interface SetIntersectionTurnsResponse {
  ok: true;
  /** 覆盖后该路口的禁转规则条数。 */
  restrictionCount: number;
}

/**
 * `GET /api/intersections/nearest` 响应：点击地图后命中的最近可编辑路口。
 *
 * 用途：转向限制编辑器需要 OSM Node ID 才能查询转向，而路网 GeoJSON 按 Way 组织、
 * 不含节点 ID，故需要一个「坐标 → 路口」的查询接口。
 *
 * 路口判定口径（由服务端负责，前端不得自行推断）：
 * - 只在**当前模态的拓扑**中判定，不同模态可返回不同的路口集合；
 * - 该节点在当前模态下至少连接 3 个不同邻接节点（排除 degree = 2 的道路折点、
 *   普通中间节点、悬挂端点与孤立节点）；
 * - 按球面距离（haversine）计算命中距离，不用经纬度欧氏距离；
 * - **超出 `maxDistanceM` 阈值一律返回 404**，不返回"最近但很远"的节点，
 *   避免前端误选到画面外的路口。
 */
export interface NearestIntersectionResponse {
  nodeId: number;
  /** 路口位置 [lon, lat]。 */
  position: [number, number];
  /** 点击位置到路口的球面距离，单位：米。 */
  distanceMeters: number;
  /** 该路口在当前模态下的关联道路数（不同邻接节点数）。 */
  degree: number;
  /** 与该路口相连的 Way ID。 */
  connectedWayIds: number[];
  /** 可解析的道路名称；无名道路不计入。 */
  roadNames: string[];
}

/** 模态转换点（地铁站 / 公交站 / 停车场）。 */
export interface TransferPoint {
  id: number;
  kind: 'subway' | 'bus' | 'parking';
  /** 站名或停车场名；无名时缺省。 */
  name?: string;
  /** 位置 [lon, lat]。 */
  position: [number, number];
}

/* ==================== Sprint 3 · 压缩、拥堵与可达性 ==================== */

/**
 * 路网压缩前后规模统计（`GET /api/compression`，已冻结 issue #69）。
 *
 * 口径与 `/api/health` 的 `edgeCount` 一致：节点数为拓扑节点数，边数为**有向边**数
 * （双向道路计两条）。压缩不改变原图边集，只把可压缩的度-2 直行链合并为压缩边。
 */
export interface CompressionStats {
  originalNodeCount: number;
  originalEdgeCount: number;
  compressedNodeCount: number;
  compressedEdgeCount: number;
  /** 被压缩掉的节点数 = originalNodeCount - compressedNodeCount。 */
  contractedNodeCount: number;
  /** 节点压缩比（0–1）：1 - compressedNodeCount / originalNodeCount。 */
  nodeReduction: number;
  /** 边压缩比（0–1）：1 - compressedEdgeCount / originalEdgeCount。 */
  edgeReduction: number;
}

/**
 * `GET /api/compression?mode=` 响应（已冻结 issue #69）。
 *
 * 压缩图按 `(mode, 禁转表版本号)` 惰性构建，并缓存于该模态运行时实例：
 * `turnVersion` 变化（禁转被保存）后，下一次请求会重建；`buildMs` 是最近一次
 * 构建耗时，`cached` 表示本次请求是否直接命中已有缓存。
 */
export interface CompressionReportResponse {
  mode: TravelMode;
  /** 当前实际禁转 via 节点集合对应的版本号（实例内递增）。 */
  turnVersion: number;
  /** 压缩时进入保留集的节点数（禁转 via + 换乘端点 + 属性/方向边界等）。 */
  protectedNodeCount: number;
  /** 最近一次压缩构建耗时（毫秒）。 */
  buildMs: number;
  /** 本次请求是否命中缓存（false 表示刚完成一次构建）。 */
  cached: boolean;
  stats: CompressionStats;
}

/** 可达里程按 highway 等级聚合的一档（按里程降序）。 */
export interface AccessibilityByHighway {
  highway: string;
  edgeCount: number;
  lengthMeters: number;
  /** 该等级可达里程占全部可达里程的比例，0–1。 */
  lengthShare: number;
}

/** 可达性计算的交通条件回显；未启用拥堵/事件时整项为 null。 */
export interface AccessibilityTrafficSummary {
  hourOfDay: number;
  congestionEnabled: boolean;
  appliedEventCount: number;
}

/**
 * 等时圈可达性报告（`GET /api/accessibility`，已冻结 issue #69）。
 *
 * 口径（实现理由见 `server/src/weights/accessibility.ts`）：
 * - 按**边**统计里程，且**两端均可达**才计入（way 横跨可达边界会高估）；
 * - 时间权重与 `/api/path` 同源（模态速度 + 权重配置 + 拥堵时间槽 + 事件）。
 */
export interface AccessibilityReport {
  originNode: number;
  /** 时间预算（秒）。 */
  budgetSeconds: number;
  mode: TravelMode;
  /** 预算内可达节点数（含起点）。 */
  reachableNodeCount: number;
  /** 两端均可达的有向边数。 */
  reachableEdgeCount: number;
  reachableLengthMeters: number;
  byHighway: AccessibilityByHighway[];
  /** 是否触达搜索安全上限（正常为 false）。 */
  truncated: boolean;
  /** 参与计算的权重配置，便于前端回显。 */
  profile: WeightProfile;
  /** 交通条件回显；未启用拥堵/事件时为 null。 */
  traffic: AccessibilityTrafficSummary | null;
}

/** 拥堵曲线锚点：[钟点 0–24, 拥堵系数]。 */
export type CongestionAnchor = readonly [hour: number, factor: number];

/**
 * 拥堵时间槽参数（`GET /api/weights/traffic`，已冻结 issue #69）。
 *
 * 槽内系数恒定 = 曲线在槽中点的线性插值 × 等级敏感度。
 * 拥堵系数**乘在时间上**（1 = 不拥堵，1.85 = 慢 85%）。
 */
export interface CongestionProfile {
  /** 时间槽长度（分钟），默认 30。 */
  slotMinutes: number;
  /** 日曲线锚点；按钟点排序后线性插值。 */
  curve: readonly CongestionAnchor[];
  /** highway 等级 → 拥堵敏感度；未收录按 1。 */
  highwaySensitivity: Record<string, number>;
}

/** 交通事件类型：closure = 路段封闭（不可通行）；incident = 事故降速。 */
export type TrafficEventKind = 'closure' | 'incident';

/**
 * 确定性交通事件（已冻结 issue #69）。
 *
 * 事件按 **way** 粒度生效：任一 closure 命中即不可通行；多个 incident 的
 * speedFactor 连乘。`activeHours` 为 [start, end) 钟点区间，缺省全天。
 */
export interface TrafficEvent {
  wayIds: readonly number[];
  kind: TrafficEventKind;
  /** incident 的剩余通行能力乘子（0–1）；closure 忽略。 */
  speedFactor?: number;
  /** 生效钟点区间 [start, end)，0–24。 */
  activeHours?: readonly [number, number];
}

/** 派生数据文件元信息 */
export interface NetworkMeta {
  source: string;
  generatedAt: string;
  nodeCount: number;
  wayCount: number;
  /** 原始相邻节点段数(方向处理前);方向化后的有向边数由服务端装载后的 edges 长度给出 */
  segmentCount: number;
  bbox: [minLon: number, minLat: number, maxLon: number, maxLat: number];
}

export interface HealthResponse {
  status: 'ok';
  nodeCount: number;
  edgeCount: number;
  wayCount: number;
  uptime: number;
}

/** 作业四：路网导入/导出与编辑契约（issue #81/#83）。 */
export type NetworkImportFormat = 'osm' | 'geojson' | 'gisalgo-custom';
export type NetworkExportFormat = 'geojson' | 'gisalgo-custom';

/** 导入诊断条目：OSM 解析为元素级（elementType/elementId），GeoJSON 为要素级（featureIndex）。 */
export interface NetworkImportDiagnostic {
  code: string;
  message?: string;
  elementType?: 'node' | 'way' | 'relation';
  elementId?: number;
  featureIndex?: number;
}

/** 当前内存路网的版本与规模；编辑/导入成功后 generation 递增。 */
export interface NetworkGenerationInfo {
  generation: number;
  nodeCount: number;
  edgeCount: number;
  wayCount: number;
}

export interface NetworkImportResponse extends NetworkGenerationInfo {
  format: NetworkImportFormat;
  /** 诊断总数；diagnostics 明细可能有上限（OSM 为 100 条）。 */
  diagnosticCount: number;
  diagnostics: NetworkImportDiagnostic[];
}

export type NetworkEditResponse = NetworkGenerationInfo;

/** PUT /api/network/nodes/:nodeId 请求体；坐标为 WGS84 经纬度。 */
export interface NodeUpsertRequest {
  lon: number;
  lat: number;
  /** 可选节点标签；给出则整体替换该节点标签，缺省保持原值。 */
  tags?: { k: string; v: string }[];
}

/** PUT /api/network/ways/:wayId 请求体；nds 为节点 ID 序列（至少 2 个且端点均存在）。 */
export interface WayUpsertRequest {
  highway: string;
  name?: string;
  tags?: Record<string, string>;
  nds: number[];
}

/** 批量原子编辑操作（POST /api/network/batch）：整批一次重建、一次提交或整批回滚。 */
export type NetworkBatchOperation =
  | { op: 'upsertNode'; nodeId: number; input: NodeUpsertRequest }
  | { op: 'deleteNode'; nodeId: number }
  | { op: 'upsertWay'; wayId: number; input: WayUpsertRequest }
  | { op: 'deleteWay'; wayId: number };

export interface NetworkBatchRequest {
  operations: NetworkBatchOperation[];
}

/** 节点详情与引用道路（画布编辑与删除影响范围提示用）。 */
export interface NetworkNodeDetail {
  nodeId: number;
  lon: number;
  lat: number;
  tags: { k: string; v: string }[];
  referencingWays: { wayId: number; name?: string; highway: string }[];
}

/** 道路详情与折点坐标（positions 为 [lon, lat]，与 nds 一一对应，缺失节点坐标为 null）。 */
export interface NetworkWayDetail {
  wayId: number;
  highway: string;
  name?: string;
  tags: Record<string, string>;
  nds: number[];
  positions: ([number, number] | null)[];
}

/** 最近任意节点（不限路口度，供画布点击吸附）。 */
export interface NearestNetworkNodeResponse {
  nodeId: number;
  position: [number, number];
  distanceMeters: number;
}

/** 后台模态预热状态。 */
export interface ModalWarmupStatus {
  phase: 'idle' | 'warming' | 'ready' | 'error';
  current: string | null;
  completed: string[];
  message?: string;
}

/** WS 消息信封,type 为判别字段 */
export type WSMessage =
  | { type: 'hello'; payload: { nodeCount: number; edgeCount: number; wayCount: number } }
  | { type: 'ping'; payload: { t: number } }
  | { type: 'pong'; payload: { t: number } }
  | { type: 'network-updated'; payload: NetworkGenerationInfo }
  | { type: 'network-updating'; payload: { generation: number; stage: 'rebuilding' } };

/** highway 等级 → RGBA(0-255),深色底图配色 */
export const HIGHWAY_COLORS: Record<string, [number, number, number, number]> = {
  motorway: [255, 160, 70, 235],
  motorway_link: [255, 160, 70, 180],
  trunk: [255, 200, 100, 235],
  trunk_link: [255, 200, 100, 180],
  primary: [255, 225, 140, 225],
  primary_link: [255, 225, 140, 180],
  secondary: [190, 225, 170, 205],
  secondary_link: [190, 225, 170, 170],
  tertiary: [150, 200, 205, 195],
  residential: [130, 140, 165, 170],
  unclassified: [130, 140, 165, 170],
  living_street: [110, 120, 145, 150],
  service: [100, 110, 135, 140],
  pedestrian: [105, 115, 145, 120],
  footway: [105, 115, 145, 120],
  path: [105, 115, 145, 120],
  steps: [105, 115, 145, 110],
  cycleway: [120, 190, 150, 140],
  track: [115, 125, 150, 130],
};

const DEFAULT_COLOR: [number, number, number, number] = [125, 135, 160, 150];

export function highwayColor(highway: string): [number, number, number, number] {
  return HIGHWAY_COLORS[highway] ?? DEFAULT_COLOR;
}

/** highway 等级 → 线宽(米),配合 widthMinPixels 使用 */
const HIGHWAY_WIDTHS: Record<string, number> = {
  motorway: 10,
  motorway_link: 6,
  trunk: 9,
  trunk_link: 6,
  primary: 8,
  primary_link: 6,
  secondary: 7,
  secondary_link: 5,
  tertiary: 6,
  residential: 4.5,
  unclassified: 4.5,
  living_street: 4,
  service: 3,
  pedestrian: 2,
  footway: 1.5,
  path: 1.5,
  steps: 1.5,
  cycleway: 2,
  track: 2.5,
};

const DEFAULT_WIDTH = 3.5;

export function highwayWidth(highway: string): number {
  return HIGHWAY_WIDTHS[highway] ?? DEFAULT_WIDTH;
}
