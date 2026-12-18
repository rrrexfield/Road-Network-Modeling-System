# 编辑后路网重建与禁转匹配

2026-12-17，关联 #83；C 交付纯重建能力，A 负责 HTTP、运行时替换、缓存及 SQLite 策略。

```ts
const rebuilt = rebuildNetworkTopology(editedDocument, { modes: ['car'] });
// rebuilt.base：新的基础拓扑
// rebuilt.modal.car：重新过滤方向、道路及节点准入后的汽车图
// rebuilt.turns.car：该汽车图上的禁转边对、恢复诊断及OSM导入报告
// rebuilt.loaded：已清除旧meta/GeoJSON并重新生成的LoadedNetwork
```

输入是调用方完成增删改后的完整 NetworkDocument。默认只建 base，modes 显式指定且去重，不常驻四个模式。复用 buildTopology/buildModalTopology，传入当前 nodeTags 重新执行节点准入过滤；缺节点仍由原构图规则跳过相邻段，不跨缺口补边。旧 meta/geojson 不作为本次输出缓存，重新生成；meta.source 为 network-rebuild。其他附加业务数据按输入保留，调用方须提供编辑后有效的设施数据；本入口不核验换乘设施实景或重算接驳。

## 禁转恢复

每个请求构建的模式单独返回：

```ts
interface RebuiltModeTurns {
  source: 'snapshot' | 'osm';
  saved: boolean;
  pairs: { viaNode: number; fromEdge: number; toEdge: number }[];
  issues: {
    ordinal: number;
    reason: 'missing-segment' | 'ambiguous-segment' | 'geometry-changed';
  }[];
  importReport: ReturnType<typeof importOsmRestrictions>;
}
```

- 没有人工保存的快照（缺该模式或 saved=false）：从编辑后的 relations 重新导入 OSM 规则；saved=false 的旧 records 不是人工覆盖，不阻止新 OSM 关系生效。
- saved=true：用 records 作为当前完整禁转集合；空 records 明确保持清空，不回退 OSM。importReport 仍提供当前关系的来源/诊断供 A 使用。
- 匹配使用道路编号和入/出段端点，再严格比较三处坐标；输出边编号仅属于本次该模式的新图。不同模式数字可能重叠，绝不能跨图使用。
- issues.ordinal 是传入该模式 records 的零起始下标。路段缺失、同一稳定段有多个候选、坐标变化分别返回上述三种诊断，规则不模糊吸附。结构非法则抛错。

匹配直接复用 TurnRestrictionStore.match；SQLite restore 也调用同一函数，并把诊断下标映射回数据库 ordinal，因此不维护两套规则、不改变 SQLite schema。

## A 接线责任

输入人工快照可由各模式 PersistentTurnService.getStableSnapshot 取得，写入 editedDocument.turns。只构建明确需要的模式；未构建模式仍需在之后加载时按同样规则处理。

本函数返回候选新图及可恢复规则，不创建 PersistentTurnService，不自动写 SQLite，也不安装运行时。A 必须先检查 base.issues、modal 的准入/构图报告、turns[mode].issues 和 importReport.issues，再按 #83 的 409 保护口径决定是否发布。恢复部分成功不能当作完整成功；失败时保留旧运行时及原快照。成功发布由 A 创建新图/禁转索引，执行落库策略、generation 更新、缓存失效与 WS 广播；不能随后用旧数据集的服务覆盖本次已匹配规则。

## 本地验证

7 项固定夹具测试：默认只建基础图与缓存重建；增删节点/道路、修改单行及节点权限；各模式分别匹配重排后的 edgeId；移动/删除/准入改变的三种失配；未保存 OSM 与显式清空。既核对具体方向、端点和禁转结果，也与现有完整构图入口比较。与现有 SQLite/服务测试组合共 19 项通过。
