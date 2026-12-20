# GISAlgo · 路网建模与拓扑构建系统（G2 组）

面向 GIS 算法课程的 B/S 架构路网建模系统：Node.js 服务端持有路网图模型与全部算法，浏览器端负责可视化与交互编辑。

## 功能概览

- **拓扑与图算法**：OSM 道路预处理、方向判定与有向拓扑构建、Dijkstra、禁转感知搜索、A* 搜索与 `SearchTrace` 搜索轨迹、度-2 压缩与路径还原。
- **多模态与换乘**：汽车 / 步行 / 自行车 / 公交四模态子图、节点准入过滤、转换点与接驳表、跨模态分段路径（`PathResult.segments`）。
- **数据与持久化**：OSM XML 流式导入、GeoJSON 与 `gisalgo-custom` v1 双向导入导出、编辑后拓扑重建、禁转快照 SQLite 持久化（`data/derived/wuhan-turns.sqlite`）。
- **权重与统计**：按等级限速与速度系数、确定性拥堵时间槽与路段事件、可达性等时圈、里程/等级/连通性/属性完整率统计、压缩效果对比。
- **导入导出与在线编辑 REST**：提供 `POST /api/import/*`、`GET /api/export`、节点/道路增改删端点及 WS `network-updated` 广播；编辑/导入只替换内存运行时，不自动覆盖 `data/derived/`。
- **前端**：MapLibre GL + deck.gl 路网渲染，等级/车速/拥堵着色与地图主题，0–24h 时段回放，起终点选路与 A\* 回放面板，道路属性面板与转向限制编辑器，视口裁剪、三档 LOD 与性能采样徽标。

## 技术栈

| 层     | 选型                                                                      |
| ------ | ------------------------------------------------------------------------- |
| 服务端 | Node.js 22 LTS · TypeScript · Fastify 5 · WebSocket（@fastify/websocket） |
| 前端   | Vite · TypeScript · MapLibre GL JS · deck.gl（PathLayer）· ECharts        |
| 契约   | npm workspaces monorepo，跨端类型统一定义于 `shared/src/index.ts`         |
| 质量   | Vitest · ESLint · Prettier                                                |

## 目录结构

```
GISAlgo/
├── server/              # Fastify 服务（端口 3100）
│   └── src/
│       ├── api/         # REST + WS 路由、多模态运行时、路网运行时编辑/导入导出
│       ├── io/          # 派生数据装载、OSM/GeoJSON/自定义格式、禁转持久化、编辑重建
│       ├── topology/    # 道路方向与构边、节点准入、转向几何/禁转表、多模态子图
│       ├── graph/       # Graph、Dijkstra、A*、度-2 压缩、拓扑统计
│       ├── weights/     # 权重、拥堵/事件、可达性、网络统计与 REST 路由
│       └── index.ts     # 组装与启动
├── web/                 # Vite 前端（端口 5173，代理 /api、/ws 到 3100）
│   └── src/
│       ├── main.ts             # 地图、图层与面板装配
│       ├── api-client.ts       # REST+WS 客户端
│       ├── map/                # 底图/主题/着色、时段回放、LOD、性能采样、起终点选路
│       ├── replay/             # A* 搜索轨迹帧模型、几何映射、三态图层与回放面板
│       ├── charts/             # ECharts 按需装配、深色主题、图表工厂
│       └── panels/
│           ├── stats/          # 统计仪表盘 + 独立预览页 demo.html
│           ├── weight/         # 权重配置面板
│           ├── editor/         # 转向限制、路网编辑与导入导出
│           └── property/       # 道路属性面板
├── shared/              # 跨端契约：领域模型 / API 出入参 / WS 消息 / 路网配色
├── scripts/             # prepare-data.ts 数据预处理 · dev.mjs 启动编排 · package-submission.mjs 打包
├── .github/             # CODEOWNERS 目录所有权 · CI 工作流 · PR 模板
├── data/                # 原始数据（不入库）；data/derived/ 为生成物（不入库）
└── docs/                # 立项文档、验收清单、设计与接口说明、CHANGELOG、AI 日志
```

## 快速开始

环境要求：Node.js ≥ 22.13（22.13.0 起 `node:sqlite` 不再需要 `--experimental-sqlite` 标志；开发机验证于 22.23.4），npm 10+。

```bash
npm install
npm run dev
```

`npm run dev` 会依次完成：

1. 检测 `data/derived/wuhan-roads.json`，缺失时自动执行数据预处理（从 `data/wuhan.json` 过滤路网）；
2. 启动服务端（127.0.0.1:3100），将路网载入内存；
3. 启动前端（http://localhost:5173）并自动打开浏览器。

打开后应看到：底图上的武汉路网（支持等级/车速/拥堵三种着色与深色/白色/正常主题；“按拥堵”接入 `/api/weights/traffic` 的真实时间槽并支持播放/暂停、倍速与拖动时段回放）；点击道路弹出属性；左侧最上方为“导入/导出”按钮，下方选路卡默认折叠，点击“起终点选路”后展开优化目标/求解演示/跨模态，并可切换 Dijkstra 与 A* 回放，回放条支持播放/暂停、0.5–4× 倍速、进度拖动与已访问/frontier/最终路径三态图层；路网编辑面板可展开进入编辑态，支持节点/道路增改删与地图取点/选路并高亮目标，通过 WS 实时刷新；底部单行状态条显示 API / WS / 底图 / 性能采样徽标，比例尺位于交通模式右侧、指标条上方；右侧为统计仪表盘与权重配置面板；界面中提供转向限制编辑器；悬停可点选道路时光标变为 pointer。

> 离线环境：底图（OpenFreeMap Dark，免 key）加载失败会自动降级为纯色背景，路网渲染与点选不受影响。

## 数据管线

```
data/wuhan.json（教师备份，162 MB，不入库——经教师/组内渠道获取后置于 data/）
   │  npm run prepare:data
   ▼
data/derived/wuhan-roads.json（约 39 MB，不入库）
   │  server/src/io/loader.ts 启动时载入
   ▼
内存路网：627,898 节点 / 1,194,218 条有向边 / 69,382 条道路
```

- 源数据 `data/wuhan.json` 与 `data/hubei.json` 已从 Git 历史移除，不随仓库分发；克隆后需自行获取 `wuhan.json` 放入 `data/`，或直接向组内索取现成的 `data/derived/wuhan-roads.json` 放到同路径使用；
- 预处理只保留带 `highway` 标签的 way 及其关联节点，保留 OSM 节点 ID（`nds`）；
- `NetworkMeta.segmentCount` 是方向处理前的原始相邻节点段数；服务端 `/api/health` 与 WS 的 `edgeCount` 是方向化后的有向边数（双向道路计两条），统计接口使用同一有向边集；
- 处理脚本读取 162 MB JSON 需要较大堆内存，已通过 `--max-old-space-size=6144` 注入，无需手动设置。

## 可用脚本

| 命令                              | 说明                                       |
| --------------------------------- | ------------------------------------------ |
| `npm run dev`                     | 一键启动（自动补数据 + 服务端 + 前端）     |
| `npm run prepare:data`            | 单独执行数据预处理                         |
| `npm test`                        | Vitest 单元测试                            |
| `npm run typecheck`               | shared / server / web 三包 TypeScript 检查 |
| `npm run lint` / `npm run format` | ESLint / Prettier                          |
| `npm run build`                   | 前端产物构建（`web/dist`）                 |

## 服务端 API

| 方法         | 路径                                                           | 说明                                                                                                                                                                                                                                                                                       |
| ------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET          | `/api/health`                                                  | 健康检查：节点 / 有向边 / way 计数与运行时长                                                                                                                                                                                                                                               |
| GET          | `/api/network`                                                 | 全量路网 GeoJSON（每 way 一条 LineString，属性含 id/name/highway/tags）                                                                                                                                                                                                                    |
| GET          | `/api/network?mode=car\|walk\|bike\|bus`                       | 指定模态的路网 GeoJSON：只含该模态准入且真正产生有向边的道路；不带 `mode` 时行为不变                                                                                                                                                                                                       |
| GET          | `/api/transfer-points?mode=car\|walk\|bike\|bus`               | 模态转换点（`TransferPoint[]`，位置为 `[lon, lat]`），按模态筛选站点类型                                                                                                                                                                                                                   |
| GET          | `/api/intersections/nearest?lon=&lat=&mode=&maxDistanceM=`     | 点击坐标反查可编辑路口（`NearestIntersectionResponse`）：只在当前模态中判定、邻接节点数 ≥ 3、按球面距离计算；超出阈值返回 404                                                                                                                                                              |
| GET          | `/api/intersections/:nodeId/turns?mode=`                       | 某路口的全部转向动作（`IntersectionTurns`）：`turnKind`/`angleDelta` 仅供展示，`forbidden` 为当前禁转状态，`fromOsm` 区分 OSM 导入与手动设置；`mode` 缺省 `car`                                                                                                                            |
| PUT          | `/api/intersections/:nodeId/turns?mode=`                       | 整体覆盖该路口禁转集合，body `{ forbidden: [{ fromEdge, toEdge }] }`，返回 `{ ok, restrictionCount }`；写盘优先，写盘失败时旧规则不变                                                                                                                                                      |
| POST         | `/api/import/osm`                                              | OSM XML 流式导入（`Content-Type: application/xml` 或 `text/xml`，原始字节流）；返回 `NetworkImportResponse`（generation、规模计数、`diagnosticCount` 与限量 `diagnostics`）                                                                                                                |
| POST         | `/api/import/geojson`                                          | GeoJSON `FeatureCollection` 导入；带 `gisalgo:network` 扩展时恢复共享拓扑与禁转，普通道路线各 way 独立建点并返回 `missing-topology` 诊断；返回 `NetworkImportResponse`                                                                                                                     |
| POST         | `/api/import/custom`                                           | `gisalgo-custom` v1 JSON 导入（格式见 `docs/custom-network-v1.md`）；结构非法返回 400，成功返回 `NetworkImportResponse`                                                                                                                                                                    |
| GET          | `/api/export?format=geojson\|gisalgo-custom&includeTopology=1` | 导出当前内存路网（附已初始化模态的稳定禁转快照）；GeoJSON 为 `application/geo+json`，custom 为 `application/json`；响应头 `X-Network-Generation`；禁转恢复失配返回 409                                                                                                                     |
| PUT / DELETE | `/api/network/nodes/:nodeId`                                   | 创建/更新节点（body `{ lon, lat, tags?: [{ k, v }] }`）或删除节点；删除仍被道路引用的节点返回 409；返回 `NetworkEditResponse`（generation 与规模计数）                                                                                                                                     |
| PUT / DELETE | `/api/network/ways/:wayId`                                     | 创建/更新道路（body `{ highway, name?, tags?, nds }`，`nds` 为已存在节点的整数数组且至少 2 个）或删除道路；返回 `NetworkEditResponse`                                                                                                                                                      |
| GET          | `/api/path`                                                    | 起终点选路：`from=lon,lat&to=lon,lat&metric=distance\|time`，服务端吸附到最近节点后跑 Dijkstra，返回 `PathResult` + 吸附坐标 + 路径折线；不可达返回 404。支持 `speedFactor`、`speedKmh=等级:限速,…`（与 `/api/stats` 同口径）                                                              |
| GET          | `/api/path?mode=car\|walk\|bike\|bus`                          | 同上，但走该模态子图并施加该模态的禁转；时间口径按该模态速度表换算；不带 `mode` 时走基础图、不施加禁转                                                                                                                                                                                     |
| GET          | `/api/path?modes=car,walk`                                     | 跨模态路径：`modes` 是逗号分隔的有序模态序列（至少两个），服务端在模态子图之间按转换点换乘，返回 `segments` 分段明细（段间以 `TransferPoint.id` 相接）；`transferPenaltySeconds` 单独给出换乘罚时（不计入 `distance`）；与 `mode` 互斥，无可用换乘连接或不可达返回 404                     |
| GET          | `/api/path?...&hour=&congestion=&events=&compressed=1`         | `hour=8.5` 启用拥堵时间槽（缺省不启用），`congestion=off` 只关拥堵、`events=off` 只关事件；`compressed=1` 在压缩图上求解（必须与单模态 `mode` 同用、与 `modes=` 互斥），结果按 `expandPath` 还原为原图节点/边，响应 `compression.applied` 标明是否实际使用压缩                             |
| GET          | `/api/path?...&algorithm=astar&trace=1`                        | A* 回放：`algorithm=astar` 用可采纳的 haversine 启发式求解（时间口径按当前权重与拥堵构造速度上界），缺省仍为 Dijkstra；`trace=1` 仅与 `algorithm=astar` 同用，且与 `modes=`、`compressed=1` 互斥，响应附 `trace`（`steps` 访问扩散、`frontiers` 边界集合、`finalPath` 最终路径与扩展统计） |
| GET          | `/api/compression?mode=car\|walk\|bike\|bus`                   | 压缩图统计（`CompressionReportResponse`）：压缩前后节点/有向边、压缩比、保留节点数、构建耗时、禁转表版本；首次请求触发构建（约 5–9 s），之后按 `(mode, 禁转版本号)` 命中运行时缓存                                                                                                         |
| GET          | `/api/accessibility?origin=&budget=&mode=&hour=`               | 等时圈可达性：预算（分钟，默认 15，上限 120）内可达节点/边/里程与分等级里程；按边统计、两端均可达才计入，时间权重与 `/api/path` 同源；`origin` 缺失 400、未知 404                                                                                                                          |
| GET          | `/api/weights/traffic`                                         | 拥堵曲线（默认 30 分钟槽 + 11 锚点）、等级敏感度与预置事件列表，供权重面板与时间轴动画对齐                                                                                                                                                                                                 |
| GET          | `/api/weights/profile`                                         | 权重基线：默认 `WeightProfile` + 各等级默认限速表                                                                                                                                                                                                                                          |
| GET          | `/api/stats`                                                   | 网络统计：里程/等级分布/边长分布/通行时间/拓扑指标；支持 `metric`、`speedFactor`、`speedKmh=等级:限速,…`；结果按配置缓存                                                                                                                                                                   |
| WS           | `/ws`                                                          | 消息信封 `{ type, payload }`；连接即推 `hello`（有向边数），支持 `ping`/`pong`；导入/编辑/删除成功后向已连接客户端广播 `{ type: 'network-updated', payload: { generation, nodeCount, edgeCount, wayCount } }`                                                                              |

错误响应统一为 `{ "error": { "message": "..." } }`；契约类型见 `shared/src/index.ts`，前后端禁止重复定义。

> **运行时编辑与持久化口径**：导入/编辑只替换进程内运行时，不自动覆盖 `data/derived/` 下的源文件或生成物；需要保留修改请显式调用 `/api/export`。每次成功变更先全量重建并原子替换，再把 `generation` +1，`/api/stats` 与 `/api/accessibility` 的缓存随之失效，`/api/path`、`/api/network`、`/api/health` 立即看到新路网；重建失败时旧运行时与 generation 不变。导入文件内携带的 `turns` 仅随当前文档保留并参与导出，不会自动写入 SQLite 禁转库。

> **转向边的 ID 只在所属模态内有效**：边 ID 按构边顺序生成，不同模态的准入与方向规则不同，同一路口在 `car` 与 `walk` 下的 `fromEdge`/`toEdge` 不通用。编辑器读写必须带同一个 `mode`，否则服务端返回 400。

## 相关文档

- [立项文档](docs/立项文档.md) · [拓扑验证报告](docs/拓扑验证报告.md) · [多模态路网设计](docs/多模态路网设计.md)
- [作业二验收清单](docs/作业二验收清单.md) · [作业三验收清单](docs/作业三验收清单.md) · [压缩效果对比报告](docs/压缩效果对比报告.md)
- [权重与统计 API](docs/api-weights.md) · [自定义格式 v1](docs/custom-network-v1.md) · [GeoJSON 交换](docs/geojson-network.md) · [编辑重建接口](docs/network-rebuild.md) · [武汉子集性能记录](docs/sprint4-wuhan-benchmark.md)
- [CHANGELOG](docs/CHANGELOG.md) · [AI 使用日志](docs/AI日志.md)

## 开发约定

- **协作规范（必读）**：根目录 `CLAUDE.md` 与 `AGENTS.md`——角色门禁、Git 分支/提交规范、API 与命名约定、前端样式基线；
- 里程碑与 Sprint 计划：`docs/立项文档.md`；变更记录：`docs/CHANGELOG.md`；AI 使用日志：`docs/AI日志.md`（课程硬性要求）；
- 目录所有权：见立项文档 §4.1，跨目录只允许引用对方公开入口；`.github/CODEOWNERS` 把该表映射为 GitHub 强制审批；
- 提交门禁：`main` 受 ruleset 保护（禁止直推/强推，PR 需 1 个批准 + CI 通过），CI 跑 typecheck / ESLint / Vitest / 前端构建；
- 核心算法（图引擎 `server/src/graph/`）自 Sprint 1 起实现，Vitest 测试全绿是合入门槛。

## 已知注意点

- Node.js 22 LTS（`engines` 要求 `>=22.13.0`）搭配 Vite 6；`maplibre-gl` v6 需在 `vite.config.ts` 中排除依赖预构建（`optimizeDeps.exclude`），已配置；
- `node:sqlite`（禁转快照）在 22.13.0 起无需 `--experimental-sqlite` 标志，但仍会打印 `ExperimentalWarning`——这是上游 API 仍处实验阶段的事实，不做屏蔽；
- 多模态按需构建：首次请求某模态时现建该模态子图与禁转表（武汉全量约 5 秒），因此切换模态后第一次请求会明显变慢，属预期行为；内存策略见 `docs/多模态路网设计.md`；
- **跨模态路径的内存代价**：一次跨模态查询要同时持有两个模态的图与禁转索引（武汉实测 car + walk 约 2.3 GB 堆），比单模态查询重得多；换乘连接表按模态集合缓存（全量四模态构建约 4 s），避免每次请求重算；
- Carto 瓦片自 2025 年起需要 API key（带水印），底图已改用 OpenFreeMap Dark；
- 端口占用：服务端 3100、前端 5173，启动前确保空闲。服务端端口原为 3000，因部分 Windows 机器的系统保留段（Hyper-V/WSL 动态端口）会覆盖 3000 导致 `listen EACCES`，已统一改为 3100（`server/src/index.ts` 与 `web/vite.config.ts` 代理目标需同步）；
- 编辑能力边界：服务端已提供节点/道路增改删 REST、导入导出与 WS `network-updated`；前端地图上直接增删改节点道路的交互编辑器 UI 尚未接入（转向限制编辑器、属性面板、A* 回放、LOD 与性能采样已可用）。
