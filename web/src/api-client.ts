import type {
  CongestionProfile,
  HealthResponse,
  IntersectionTurns,
  ModalWarmupStatus,
  NearestIntersectionResponse,
  NearestNetworkNodeResponse,
  NetworkBatchOperation,
  NetworkEditResponse,
  NetworkNodeDetail,
  NetworkWayDetail,
  PathResponse,
  RoadFeatureCollection,
  SetIntersectionTurnsResponse,
  TrafficEvent,
  TransferPoint,
  TravelMode,
  WSMessage,
} from '@gisalgo/shared';

/**
 * 服务端**已应答**但状态码为错误。
 *
 * 与「网络层失败(连接被拒)」区分开:前者说明服务端已经就绪、只是拒绝了这次请求,
 * 重试没有意义;后者多半是 `npm run dev` 的启动竞态(前端先加载、服务端还在载入
 * 38 MB 派生数据),需要重试。两者混为一谈会让界面永久停在「多模态数据不可用」。
 */
export class ApiHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

/**
 * 网络层失败(服务端尚未就绪)时重试;服务端已应答的错误不重试。
 *
 * @param fn 待执行的请求。
 * @param attempts 总尝试次数(含第一次)。
 * @param delayMs 两次尝试之间的间隔。
 * @returns 第一次成功的返回值。
 * @remarks `npm run dev` 下服务端要载入派生数据并重建拓扑,冷启动约 3–5 s,
 * 前端通常先加载完成;没有这段重试,首次进入就会永久降级。
 */
export async function retryWhenServerNotReady<T>(
  fn: () => Promise<T>,
  attempts = 12,
  delayMs = 700,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ApiHttpError) throw error;
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/** 服务端冷启动(载入 67 万边)慢于前端时自动重试,容忍 `npm run dev` 的启动竞态 */
async function fetchWithRetry(url: string, retries = 10, delayMs = 800): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastErr = new Error(`${url} ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, delayMs));
  }
  throw lastErr;
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetchWithRetry('/api/health');
  return (await res.json()) as HealthResponse;
}

export async function fetchNetwork(): Promise<RoadFeatureCollection> {
  const res = await fetchWithRetry('/api/network');
  return (await res.json()) as RoadFeatureCollection;
}

export type WsStatus = 'connecting' | 'connected' | 'disconnected';

/** 连接 /ws,自动重连;返回清理函数 */
export function connectWebSocket(
  onMessage: (msg: WSMessage) => void,
  onStatus: (status: WsStatus) => void,
): () => void {
  let closedByUser = false;
  let retry = 0;
  let timer: number | undefined;
  let ws: WebSocket | undefined;

  const connect = (): void => {
    onStatus('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      onStatus('connected');
    };
    ws.onmessage = (ev) => {
      try {
        onMessage(JSON.parse(ev.data as string) as WSMessage);
      } catch {
        // 忽略非 JSON 消息
      }
    };
    ws.onclose = () => {
      if (closedByUser) return;
      onStatus('disconnected');
      const delay = Math.min(1000 * 2 ** retry, 5000);
      retry += 1;
      timer = window.setTimeout(connect, delay);
    };
  };

  connect();
  return () => {
    closedByUser = true;
    if (timer !== undefined) clearTimeout(timer);
    ws?.close();
  };
}

/** /api/path 的返回；把「不可达」与「接口故障」分开表达，便于界面给出不同提示。 */
export type PathFetchResult =
  | { ok: true; path: PathResponse }
  | { ok: false; reason: 'unreachable' | 'error' };

/**
 * 构造 `/api/path` 的查询串（不含前导 `?`）。
 *
 * 抽成纯函数便于单测：既覆盖单模态的 `mode` 下发规则，也覆盖跨模态的 `modes` 序列。
 *
 * - `mode` 缺省不下发（服务端走基础图、不施加转向限制），与作业一行为一致；
 * - `modes` 缺省不下发；长度不足 2 时视为未启用跨模态，同样不下发。
 */
/**
 * 路径请求可携带的全局权重参数(issue #45)。
 *
 * 与 `/api/stats` 的 `speedFactor` / `speedKmh` 参数同一套口径:
 * 权重面板调整全局速度系数与等级限速覆盖后,统计与路径按同一配置重算。
 */
export interface PathWeightParams {
  /** 全局速度系数,>0;缺省用服务端默认值。 */
  speedFactor?: number;
  /** 等级 → 限速(km/h)覆盖表。 */
  speedOverridesKmh?: Record<string, number>;
  /** 参考钟点(0–24);给出即启用时段模拟并下发 `hour`,缺省不下发。 */
  hour?: number;
  /** 是否启用拥堵;显式 `false` 下发 `congestion=off`,缺省/`true` 不下发。 */
  congestion?: boolean;
  /** 是否启用事件;显式 `false` 下发 `events=off`,缺省/`true` 不下发。 */
  events?: boolean;
}

/** 路径求解算法与回放选项（作业四，issue #81/#82）。 */
export interface PathRunOptions {
  /** 求解算法；缺省 dijkstra，保持既有行为。 */
  algorithm?: 'dijkstra' | 'astar';
  /** 是否请求 A* 搜索轨迹；仅 `algorithm === 'astar'` 时有效。 */
  trace?: boolean;
}

/**
 * 构造 `/api/path` 的查询串(纯函数,便于单测)。
 *
 * @param from 起点 [经度, 纬度]
 * @param to 终点 [经度, 纬度]
 * @param metric 优化目标
 * @param mode 单模态交通模态;缺省表示走基础图
 * @param modes 跨模态的有序模态序列;少于 2 个不下发
 * @param profile 全局权重参数;缺省则用服务端默认值
 * @param run 求解算法与 A* 轨迹选项;缺省不下发,保持既有请求不变
 */
export function buildPathQuery(
  from: [number, number],
  to: [number, number],
  metric: 'distance' | 'time' = 'distance',
  mode?: TravelMode,
  modes?: TravelMode[],
  profile?: PathWeightParams,
  run?: PathRunOptions,
): string {
  const query = new URLSearchParams({
    from: `${from[0]},${from[1]}`,
    to: `${to[0]},${to[1]}`,
    metric,
  });
  if (mode !== undefined) query.set('mode', mode);
  // 全局权重参数(issue #45):与 /api/stats 同一套参数名与口径,
  // 保证"面板改权重 → 统计与路径按同一配置重算"。
  if (profile?.speedFactor !== undefined) query.set('speedFactor', String(profile.speedFactor));
  const overridePairs = Object.entries(profile?.speedOverridesKmh ?? {});
  if (overridePairs.length > 0) {
    query.set('speedKmh', overridePairs.map(([highway, speed]) => `${highway}:${speed}`).join(','));
  }
  // 时段参数(作业三/四,issue #93):仅显式给出时下发,缺省请求形状不变。
  if (profile?.hour !== undefined) query.set('hour', String(profile.hour));
  if (profile?.congestion === false) query.set('congestion', 'off');
  if (profile?.events === false) query.set('events', 'off');
  // 作业四(issue #81/#82):算法与轨迹参数只在显式给出时下发。
  if (run?.algorithm !== undefined) query.set('algorithm', run.algorithm);
  if (run?.trace !== undefined) query.set('trace', run.trace ? '1' : '0');
  const base = query.toString();
  // 跨模态：有序的模态序列，逗号分隔；少于 2 个不构成跨模态，按单模态处理。
  // 逗号是 RFC 3986 允许直接出现在查询串中的字符，这里保留字面量以便阅读与调试。
  if (modes !== undefined && modes.length >= 2) {
    return `${base}&modes=${modes.join(',')}`;
  }
  return base;
}

/**
 * 请求最短 / 最快路径。
 *
 * @param from 起点 [经度, 纬度]；服务端会吸附到最近的图节点
 * @param to 终点 [经度, 纬度]
 * @param metric distance = 里程最短；time = 用时最短
 * @param mode 交通模态。**缺省（undefined）走基础图、不施加转向限制**，与作业一行为一致；
 *   显式给 mode 则走该模态子图，并由服务端按该模态的禁转表判定转向——禁转边对与边 ID
 *   只在所属模态内有效，故 mode 必须与编辑禁转时使用的模态相同。
 * @param modes 跨模态的**有序**模态序列（至少 2 个）。缺省或长度不足 2 时不下发，
 *   响应为单模态路径（无 `segments`）。
 * @param profile 全局权重参数（速度系数与等级限速覆盖）；缺省则用服务端默认值。
 * @param run 求解算法与 A* 轨迹选项；缺省不下发，保持既有请求不变。
 */
export async function fetchPath(
  from: [number, number],
  to: [number, number],
  metric: 'distance' | 'time' = 'distance',
  mode?: TravelMode,
  modes?: TravelMode[],
  profile?: PathWeightParams,
  run?: PathRunOptions,
): Promise<PathFetchResult> {
  const query = buildPathQuery(from, to, metric, mode, modes, profile, run);
  try {
    const res = await fetch(`/api/path?${query}`);
    if (res.status === 404) return { ok: false, reason: 'unreachable' };
    if (!res.ok) return { ok: false, reason: 'error' };
    return { ok: true, path: (await res.json()) as PathResponse };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/* ==================== 作业二：多模态与转向限制 ==================== */

/** 服务端错误体：{ error: { message } }。 */
interface ApiErrorBody {
  error?: { message?: string; restoreIssues?: unknown };
}

/** 取出服务端给出的错误消息；网络异常时给出兜底文案。 */
async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    return body.error?.message ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * 取指定交通模态的路网。
 *
 * 服务端按模态过滤道路，**转向边的 ID 只在该模态内有效**：
 * 编辑器提交禁转时必须带上同一个 mode，否则服务端无法匹配边对。
 *
 * @throws 服务端已应答但状态码为错误时抛 `ApiHttpError`；网络层失败会先重试。
 */
export async function fetchNetworkByMode(
  mode: TravelMode,
  options?: { signal?: AbortSignal },
): Promise<RoadFeatureCollection> {
  return retryWhenServerNotReady(async () => {
    const res = await fetch(`/api/network?mode=${mode}`, {
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    if (!res.ok) {
      throw new ApiHttpError(res.status, await readErrorMessage(res, `获取 ${mode} 路网失败`));
    }
    return (await res.json()) as RoadFeatureCollection;
  });
}

/**
 * 取指定交通模态的转换点（地铁站 / 公交站 / 停车场）。
 *
 * @throws 服务端已应答但状态码为错误时抛 `ApiHttpError`；网络层失败会先重试。
 */
export async function fetchTransferPoints(mode: TravelMode): Promise<TransferPoint[]> {
  return retryWhenServerNotReady(async () => {
    const res = await fetch(`/api/transfer-points?mode=${mode}`);
    if (!res.ok) {
      throw new ApiHttpError(res.status, await readErrorMessage(res, `获取 ${mode} 转换点失败`));
    }
    return (await res.json()) as TransferPoint[];
  });
}

/** 取某路口的全部转向动作；mode 缺省为 car，与服务端一致。 */
export async function fetchIntersectionTurns(
  nodeId: number,
  mode: TravelMode = 'car',
): Promise<IntersectionTurns> {
  const res = await fetch(`/api/intersections/${nodeId}/turns?mode=${mode}`);
  if (!res.ok) throw new Error(await readErrorMessage(res, `获取路口 ${nodeId} 转向失败`));
  return (await res.json()) as IntersectionTurns;
}

/**
 * 查询点击位置附近的可编辑路口。
 *
 * 转向限制编辑器需要 OSM Node ID，而路网 GeoJSON 按 Way 组织、不含节点 ID，
 * 故用坐标反查路口。服务端只返回**当前模态**中邻接节点数 >= 3 的真实交叉路口，
 * 道路折点与中间节点不会被误判。
 *
 * @param lon 点击经度
 * @param lat 点击纬度
 * @param mode 交通模态；缺省为 car
 * @param maxDistanceM 命中半径（米），服务端默认 15
 * @returns 命中的路口；阈值内没有可编辑路口时返回 null（服务端返回 404）
 */
export async function fetchNearestIntersection(
  lon: number,
  lat: number,
  mode: TravelMode = 'car',
  maxDistanceM?: number,
): Promise<NearestIntersectionResponse | null> {
  const query = new URLSearchParams({ lon: String(lon), lat: String(lat), mode });
  if (maxDistanceM !== undefined) query.set('maxDistanceM', String(maxDistanceM));
  const res = await fetch(`/api/intersections/nearest?${query.toString()}`);
  // 阈值内没有路口是正常结果（用户点到了普通道路或点得太远），不是接口故障。
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(await readErrorMessage(res, '查询附近路口失败'));
  return (await res.json()) as NearestIntersectionResponse;
}

/* ==================== 作业三/四：交通时段配置 ==================== */

/**
 * `GET /api/weights/traffic` 的响应（拥堵曲线、敏感度与预置事件场景）。
 *
 * 仅为前端读取类型，由 A 的 api-client 收编（issue #93）；`congestion` / `events`
 * 复用 shared 已冻结的契约类型，不新增 shared/server 契约。
 */
export interface TrafficProfileResponse {
  congestion: CongestionProfile;
  events: TrafficEvent[];
  notes?: { composition?: string; determinism?: string };
}

/**
 * 读取服务端下发的拥堵时间槽配置与事件场景。
 *
 * 与 `fetchNetworkByMode` 同一错误口径：网络层失败先重试（冷启动竞态），服务端已应答的
 * 错误抛 `ApiHttpError`（不重试），便于调用方区分降级与接口故障。
 */
export async function fetchTrafficProfile(): Promise<TrafficProfileResponse> {
  return retryWhenServerNotReady(async () => {
    const res = await fetch('/api/weights/traffic');
    if (!res.ok) {
      throw new ApiHttpError(res.status, await readErrorMessage(res, '获取交通配置失败'));
    }
    return (await res.json()) as TrafficProfileResponse;
  });
}

/** 禁转快照恢复失配的明细。 */
export interface RestoreIssue {
  ordinal: number;
  reason: 'missing-segment' | 'ambiguous-segment' | 'geometry-changed';
}

/** 覆盖式保存禁转的结果。 */
export type SetTurnsResult =
  | { ok: true; restrictionCount: number }
  | {
      ok: false;
      reason: 'restore-mismatch' | 'error';
      message: string;
      restoreIssues?: RestoreIssue[];
    };

/**
 * 覆盖式保存某路口的禁转集合（不是逐条增删）。
 *
 * 服务端先写盘再改内存，写盘失败时旧规则不变；返回 409 表示磁盘快照恢复失配，
 * 此时禁止覆盖旧快照，前端应提示用户先处理数据变化。
 */
export async function setIntersectionTurns(
  nodeId: number,
  forbidden: { fromEdge: number; toEdge: number }[],
  mode: TravelMode = 'car',
): Promise<SetTurnsResult> {
  try {
    const res = await fetch(`/api/intersections/${nodeId}/turns?mode=${mode}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forbidden }),
    });
    if (res.status === 409) {
      const body = (await res.json()) as ApiErrorBody;
      return {
        ok: false,
        reason: 'restore-mismatch',
        message: body.error?.message ?? '禁转快照恢复存在失配,禁止覆盖旧快照',
        restoreIssues: body.error?.restoreIssues as RestoreIssue[] | undefined,
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        reason: 'error',
        message: await readErrorMessage(res, `保存路口 ${nodeId} 禁转失败`),
      };
    }
    const body = (await res.json()) as SetIntersectionTurnsResponse;
    return { ok: true, restrictionCount: body.restrictionCount };
  } catch (error) {
    return {
      ok: false,
      reason: 'error',
      message: error instanceof Error ? error.message : '保存路口禁转失败',
    };
  }
}

/** 查询后台模态预热状态（用于首次加载进度提示）。 */
export async function fetchModalStatus(): Promise<ModalWarmupStatus> {
  const res = await fetch('/api/modal-status');
  if (!res.ok) {
    throw new ApiHttpError(res.status, await readErrorMessage(res, '读取预热状态失败'));
  }
  return (await res.json()) as ModalWarmupStatus;
}

/** 提交一批原子编辑操作：整批一次重建、一次 generation 递增；失败整批回滚。 */
export async function postNetworkBatch(
  operations: NetworkBatchOperation[],
  options?: { signal?: AbortSignal },
): Promise<NetworkEditResponse> {
  const res = await fetch('/api/network/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operations }),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (!res.ok) {
    throw new ApiHttpError(res.status, await readErrorMessage(res, '批量编辑提交失败'));
  }
  return (await res.json()) as NetworkEditResponse;
}

/** 读取节点详情与引用道路（404 抛 ApiHttpError）。 */
export async function fetchNodeDetail(
  nodeId: number,
  options?: { signal?: AbortSignal },
): Promise<NetworkNodeDetail> {
  const res = await fetch(`/api/network/nodes/${encodeURIComponent(nodeId)}`, {
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (!res.ok) {
    throw new ApiHttpError(res.status, await readErrorMessage(res, `读取节点 ${nodeId} 失败`));
  }
  return (await res.json()) as NetworkNodeDetail;
}

/** 读取道路详情与折点坐标（404 抛 ApiHttpError）。 */
export async function fetchWayDetail(
  wayId: number,
  options?: { signal?: AbortSignal },
): Promise<NetworkWayDetail> {
  const res = await fetch(`/api/network/ways/${encodeURIComponent(wayId)}`, {
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  if (!res.ok) {
    throw new ApiHttpError(res.status, await readErrorMessage(res, `读取道路 ${wayId} 失败`));
  }
  return (await res.json()) as NetworkWayDetail;
}

/** 取坐标附近最近的任意节点（不限路口度）；超阈值（404）返回 null。 */
export async function fetchNearestNode(
  lon: number,
  lat: number,
  maxDistanceM?: number,
): Promise<NearestNetworkNodeResponse | null> {
  const query = new URLSearchParams({ lon: String(lon), lat: String(lat) });
  if (maxDistanceM !== undefined) query.set('maxDistanceM', String(maxDistanceM));
  const res = await fetch(`/api/network/nodes/nearest?${query.toString()}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new ApiHttpError(res.status, await readErrorMessage(res, '查询最近节点失败'));
  }
  return (await res.json()) as NearestNetworkNodeResponse;
}
