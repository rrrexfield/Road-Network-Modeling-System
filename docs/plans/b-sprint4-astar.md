# B 作业四：A* 路径搜索 + 搜索轨迹 + 大规模性能

2026-12-03；关联 issue #82；基于 main `12c7695`（A 的集成单 #81）。分支 `feature/graph-compression`。

## 1. 交付内容（均在 `server/src/graph/`）

- `astar.ts`：`astar`（A* 最短路，复用禁转 + `ReadonlyAdjacency`）+ `createHaversineHeuristic`（球面距离/最大速度启发式）+ 搜索轨迹类型（`AStarTrace` / `AStarTraceStep` / `AStarFrontierSnapshot` / `AStarTraceOptions`）。
- `priority-queue.ts`：新增只读诊断方法 `peekTop(k)`（供 frontier 快照取 f 最小的前 k 个，不破坏堆）。
- `astar.test.ts`：11 项单元测试。
- `astar.bench.test.ts`：真实武汉数据基准（默认 skip，`RUN_BENCH=1` 时跑）。
- 本说明（原理 + 启发式证明 + 轨迹口径 + 实测数据）。

不新增 shared 契约（轨迹类型先定义在 graph 模块，交 A 冻结进 shared）、不改 API、不改 A/C/D/E 目录。A* 复用已合入的 `TurnRestrictionPredicate`、`ReadonlyAdjacency`、`CompressedGraph`、`compressEdgeWeight`，不重复压缩算法。

## 2. A* 算法

入口签名与 `dijkstraWithTurnRestrictions` 对齐（前 5 个参数完全一致，追加 `heuristic` 与 `trace` 两个可选参数）：

```ts
astar(graph, source, target, isTurnForbidden?, weight?, heuristic?, trace?)
```

状态空间、禁转判定、路径重建与 `dijkstraWithTurnRestrictions` 逐行同构，唯一差异是**优先队列 key 由 `g` 换成 `f = g + h(node)`**：

- 起点出边直接入队，key = `weight(e) + h(e.to)`；
- 松弛出边 `out` 时 key = `du + weight(out) + h(out.to)`；
- 终止条件不变：首次结算到末端为目标节点的入边即止。

`CompressedGraph` 实现 `ReadonlyAdjacency`，本函数可直接在其上运行；压缩图边权用 `compressEdgeWeight` 或 `(e) => e.distance`，启发式在压缩图保留节点上算 haversine 仍一致（见 §3.3）。

复杂度 O((V+E) log E)（同 Dijkstra）；一致启发式下结算数不增。

## 3. 启发式

### 3.1 定义

`createHaversineHeuristic(graph, target, maxSpeedMetersPerSecond = 1)` 返回 `h(node) = haversine(node, target) / maxSpeed`：

- 距离域（`maxSpeed = 1`，缺省）：`h = haversine`，与缺省边权（米）同域；
- 时间域：`maxSpeed` 取**全网边速度上界**（米/秒）。

坐标缺失保守返回 0（0 恒为合法下界）。

### 3.2 可采纳性与一致性证明

haversine 是球面度量，满足三角不等式：`haversine(u,t) ≤ haversine(u,v) + haversine(v,t)`。
对常数 `vmax > 0`：

```
h(u) = haversine(u,t)/vmax
     ≤ haversine(u,v)/vmax + haversine(v,t)/vmax   （三角不等式）
     ≤ w(u,v) + h(v)                                （w(u,v) ≥ haversine(u,v)/vmax）
```

故 `h` **一致（consistent）**，一致 ⇒ 可采纳（admissible）。一致启发式下 A* 无需 reopen：首次结算某状态时其 `g` 已最优，首次结算目标状态即得最优解，且结算数不多于 Dijkstra。

### 3.3 压缩图上的一致性

压缩边 `u→v` 权重 `w = Σ 原边 haversine ≥ haversine(u,v)`（三角不等式），故上式仍成立；`h` 在压缩图保留节点上依旧一致/可采纳。

### 3.4 约束

`maxSpeedMetersPerSecond` **必须是全网边速度上界**。若高估（取的值小于某边真实速度），`h` 不可采纳，A* 可能返回次优解。缺省距离域 `maxSpeed = 1` 恒安全。文档不提供“从路网自动取上界”的推断——上界由调用方（A/D 的权重模型）给出。

## 4. 搜索轨迹（trace）

### 4.1 结构与采样口径

```ts
AStarTraceStep { step, edgeId, nodeId, g, h, f }      // 每结算一步：g/h/f + 当前节点
AStarFrontierSnapshot { step, queueSize, top[] }      // frontier 快照：队列规模 + f 最小前 k 个
AStarTrace { steps[], frontiers[], path, expandedEdges, poppedEntries, elapsedMs }
AStarTraceOptions { maxSteps=10000, frontierEvery=1, maxFrontierSnapshots=1000, frontierSize=16 }
```

- `steps`：按结算顺序记录，`maxSteps` 上限，超过后停记（仍累计 `expandedEdges` 并记录 frontiers）。
- `frontiers`：每 `frontierEvery` 步采样一次，总数 ≤ `maxFrontierSnapshots`；每次记录队列规模 + f 最小的前 `frontierSize` 个（经 `PriorityQueue.peekTop` 取，不破坏堆）。
- `path`：最终路径，与 `PathResult` 同口径（`path.distance === steps[last].g`）。
- `expandedEdges` / `poppedEntries`：结算边数 / PQ 累计弹出条目数（后者含惰性删除的过期条目）。
- `elapsedMs`：墙钟耗时，**唯一非确定性字段**。

### 4.2 确定性与内存上限

算法无随机性（Map 迭代序、堆序、采样均确定），故 `steps`/`frontiers`/`path` 对相同输入完全可复现。内存上限 O(maxSteps + maxFrontierSnapshots · frontierSize)。`trace` 缺省关闭 → 零额外开销；`trace: true` 用默认口径，`trace: AStarTraceOptions` 覆盖字段。轨迹耗时随 `frontierEvery`/`frontierSize` 增长（每快照 O(n log n) 取 top-k），大图回放应调大 `frontierEvery`，量化见 §7。

## 5. 与 A 的接口对齐（待 A 接线）

- B 提供 `astar(graph, source, target, isTurnForbidden?, weight?, heuristic?, trace?)` + `createHaversineHeuristic` + 轨迹类型。
- A 接线 `GET /api/path?algorithm=astar&trace=1` 的映射：`algorithm=astar` → 用 `astar`；`trace=1` → 传 `trace: true`（或按前端需求覆盖采样口径）。`weight` 用 D 的权重模型，`heuristic` 用 `createHaversineHeuristic(graph, target, maxSpeedMps)`（时间域上界由 D 提供；缺省距离域不传即可）。
- **轨迹契约冻结在 A**：轨迹类型字段由本模块先行定义并导出，A 评审后纳入 `shared/src/index.ts`，B 不碰 shared。`elapsedMs` 下发前需处理（浮点毫秒，无需 Infinity 转换；`path.distance` 为 Infinity 时仍需 A 按既有口径转换）。
- **压缩图集成点**（沿用 issue #64 结论）：压缩图只含保留节点，坐标吸附命中被压缩节点时须先落邻近保留节点；压缩边端点落在禁转 via 节点时，`fromEdge`/`toEdge` 是压缩边 id、非原图边 id，A 需用 `originalEdgeIds` 首/尾原边 id 查禁转表。

## 6. 测试

`astar.test.ts`（11 项，全绿）覆盖：

1. 最优性：不提供禁转时与 `dijkstraWithTurnRestrictions` 代价一致（单位边权 + 默认 haversine 边权）。
2. 禁转一致：禁左转后绕行代价与 Dijkstra 一致、被禁边对不出现；同一路口不同入边互不影响；不可达/同点/缺端点边界。
3. 压缩图一致：A* 代价 ≈ 原图 Dijkstra，`expandPath` 后 node/edge 序列逐位相等。
4. 时间域启发式：矩形两条等距异速路线，`haversine/maxSpeed` 启发式下 A* 仍选时间最优点，与 Dijkstra 一致。
5. 轨迹一致：`trace.path` 与结果一致、`steps[last].g === distance`、每步 `f === g + h`、两次运行 `steps`/`frontiers` 逐位相同（忽略 `elapsedMs`）。
6. 采样口径：`maxSteps`/`frontierEvery`/`frontierSize` 生效；关闭 trace 时结果不含 `trace` 字段。
7. 性能烟测：合成 ~10 万边网格，无 trace 单次查询有宽松上限（防回归，非任务书预算）。

## 7. 武汉实测（真实派生数据）

环境：Node v24.18.0，Windows 11（10.0.26200），AMD Ryzen 7 7735H / 16 线程 / 15.2 GB 内存。数据 `data/derived/wuhan-roads.json`（69,382 ways / 627,900 nodes / 673,120 segments，生成于 2026-11-25），基线 main `12c7695`。命令 `RUN_BENCH=1 npx vitest run server/src/graph/astar.bench.test.ts`（结果见 `astar.bench.test.ts` 注释与 `%TEMP%/astar-bench-results.json`）。

构图（`buildTopology`，未按模态过滤的基图）：

| 指标 | 原始基图 | 压缩图 | 压缩比 |
|---|---|---|---|
| 节点数 | 627,898 | 100,905 | **83.9%** |
| 有向边数 | 1,194,218 | 252,254 | **78.9%** |

5 组固定起终点（按边数组等间隔取端点，覆盖全图不同区域，确定性可复现），全部可达：

| source | target | Dijkstra(原图) ms | A*(原图) ms | A*(压缩图) ms |
|---|---|---|---|---|
| 8774459296 | 1236031488 | 3,219.62 | 410.19 | 0.18 |
| 8642162421 | 13610470952 | 2,945.00 | 1,161.42 | 0.02 |
| 11542421258 | 13609462329 | 3,007.02 | 735.85 | 0.02 |
| 8774726975 | 13568497370 | 2,285.21 | 1,321.96 | 0.02 |
| 8774504904 | 13610599227 | 4,500.73 | 510.25 | 0.02 |

结论：

- **压缩图（252,254 有向边，> 10 万）A* 单次查询 0.02–0.18 ms，远低于任务书 100 ms 预算。** 这是作业四「大规模性能」的落地口径：A 把压缩图接入 `/api/path` 后即达标。
- 原始基图（1,194,218 有向边，未过滤）上 A* 410–1,322 ms，是 Dijkstra（2,285–4,501 ms）的 **1.7–8.8×** 提速；但受图规模（119 万边）+ 逐边现算 Haversine（`createAdjacencyView` 口径，见 PR #62 的内存/CPU 取舍）限制，仍 > 100 ms。这正说明「压缩 + A*」缺一不可：压缩降图规模（~79% 边）、A* 降探索量（启发式引导），二者叠加才把城市级查询压进亚毫秒。

轨迹开销（原图，第 1 组起终点，默认采样口径 `maxSteps=10000`/`frontierEvery=1`/`maxFrontierSnapshots=1000`/`frontierSize=16`）：该查询结算 133,712 条边、弹出 133,712 条（无过期条目），`steps` 触及 10,000 上限、`frontiers` 触及 1,000 上限；带轨迹耗时 464.58 ms，对比无轨迹 410.19 ms，**额外开销约 54 ms（~13%）**，主要来自 1,000 次 frontier 快照各对当前 frontier 取 f 前 16。大图回放可调大 `frontierEvery` 进一步压开销。

