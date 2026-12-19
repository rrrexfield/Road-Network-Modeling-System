# 权重与统计 API 文档(D 目录 · Sprint 4)

本文档覆盖 `server/src/weights/` 提供的全部 REST 端点。路由由 `registerWeightRoutes(app, options)` 一次性注册(A 在 `server/src/index.ts` 组装);错误响应统一为信封 `{ "error": { "message": "..." } }`。字段以 `@gisalgo/shared` 冻结契约为准。

通用查询参数(两条链路共用,`parseWeightProfileParams` / `parseTrafficParams` 收口):

| 参数          | 取值                      | 缺省   | 说明                                     |
| ------------- | ------------------------- | ------ | ---------------------------------------- |
| `metric`      | `distance` / `time`       | `time` | 优化目标;distance 按里程,time 按通行时间 |
| `speedFactor` | > 0 的数                  | `1`    | 全局速度系数(乘在速度上)                 |
| `speedKmh`    | `motorway:100,primary:60` | —      | 等级限速覆盖(优先于默认表)               |
| `hour`        | 0–24(允许小数)            | 不启用 | 传入即启用拥堵时间槽                     |
| `congestion`  | `off`                     | 启用   | 显式关闭拥堵,只留事件                    |
| `events`      | `off`                     | `on`   | 忽略服务端预置事件场景                   |

合成口径(Sprint 3 冻结):`有效速度 = (覆盖限速 ?? 模态默认限速) × speedFactor ÷ 拥堵系数 × 事件乘子`;封闭事件 → Infinity 不可通行(time/distance 均生效);拥堵/降速只作用 time 口径。同一参数组合重复请求结果逐位相同。

## GET /api/weights/profile

默认权重配置与等级默认限速表。

```json
{
  "default": { "metric": "time", "speedFactor": 1, "speedOverridesKmh": {} },
  "speedTable": { "motorway": 100 }
}
```

## GET /api/weights/traffic

默认拥堵曲线(30 分钟槽)、等级敏感度与预置事件场景,供前端权重面板与时间轴动画对齐。

```json
{
  "congestion": {
    "slotMinutes": 30,
    "curve": [[0, 0.85]],
    "highwaySensitivity": { "primary": 1.05 }
  },
  "events": [],
  "notes": { "composition": "...", "determinism": "..." }
}
```

## GET /api/stats

网络统计(里程、时间、等级分布、边长分布、拓扑指标、属性完整率)。结果按参数缓存(上限 32,注册时预热默认配置)。`hour` 传入后时间口径随时间槽变化,里程口径不变;事件不计入统计。

- 200:`NetworkStats`(shared 契约;`topology` 为 null 时 `topologySource='pending'`,`attributeCompleteness` 在未传 ways 时缺省)。

## GET /api/accessibility

等时圈可达性(限界 Dijkstra 预算早停,时间权重与 `/api/path` 同源)。结果按参数缓存(上限 16)。

| 参数     | 必填 | 说明                            |
| -------- | ---- | ------------------------------- |
| `origin` | 是   | 起点节点 id(非负整数)           |
| `budget` | 否   | 预算分钟,默认 15,上限 120       |
| `mode`   | 否   | `car`(默认)/`walk`/`bike`/`bus` |

- 200:`AccessibilityReport`(节点/边/里程计数、`byHighway` 按里程降序、`truncated`、`notes` 口径说明)。里程按边统计、两端均可达才计入(way 横跨边界会高估)。
- 400:`{"error":{"message":"origin(起点节点 id,非负整数)为必填;budget(分钟,默认 15)可选"}}`
- 404:`{"error":{"message":"起点节点 <id> 不存在"}}`(issue #78:报告体只在 200 时返回)

## 行为备注(评审与排查用)

- `/api/stats` 缓存键包含 metric/speedFactor/覆盖表/hour/`congestionDisabled`(issue #78 修复:`hour=8.5` 与 `hour=8.5&congestion=off` 不再互相污染);事件不纳入键——事件按口径不计入统计。
- Infinity 是仓库既定"不可通行"口径(`speed.ts` 同款);可通行边满足 EdgeWeightFn 前置条件(≥ 0 且有限)。

## 编辑后的缓存一致性(作业四 issue #84)

`registerWeightRoutes` 的 `WeightRoutesOptions.getGeneration?: () => number` 由 A 在 `server/src/index.ts` 传入(`() => networkRuntime.generation`)。每次请求 `/api/stats` 与 `/api/accessibility` 前,D 比较当前 generation 与上次记录值:变化则清空两个缓存——编辑/导入后旧参数不会命中旧图结果。**A 侧无需额外失效调用**:编辑 REST 原子替换 `statsInput` 字段(原地 mutate,不换对象引用)并递增 generation,D 在下次请求时自动感知。

- 缓存键仍按 metric/speedFactor/覆盖表/hour/`congestionDisabled` 区分(issue #78);generation 通过"整表清空"而非进键实现,避免在缓存内永久保留每个历史版本的条目。
- `topology` 也可通过 `getTopology?: () => TopologyStats | undefined` 动态读取,避免编辑后拓扑指标陈旧。
- 测试覆盖:`server/src/weights/routes.test.ts` 的「网络编辑后的缓存一致性」组(3 项)——编辑后统计/可达性变化、旧参数不命中旧缓存、generation 未变时缓存仍生效。
