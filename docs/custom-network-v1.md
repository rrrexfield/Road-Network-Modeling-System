# 自定义路网 JSON v1

关联 #83；C 的纯数据接口，经 `server/src/io/index.ts` 公开。调用方负责 JSON.parse / JSON.stringify、上传与下载。本模块不会自动覆盖原始文件或写 SQLite。

## 文件结构

```json
{
  "format": "gisalgo-custom",
  "version": 1,
  "nodes": [[1, 30, 114], [2, 30.1, 114.1]],
  "ways": [{"id": 10, "highway": "residential", "tags": {"oneway": "yes"}, "nds": [1, 2]}],
  "nodeTags": [[2, [{"k": "name", "v": "节点名称"}]]],
  "relations": []
}
```

必填数组为 nodes、ways、nodeTags、relations。nodes 使用 `[id, lat, lon]`，不是 GeoJSON 坐标顺序。节点、道路、关系各自命名空间内 ID 唯一，ID 为安全整数。坐标有限且在经纬度范围内。道路保留有序 nds、highway、tags 和可选 name；节点与关系标签保留 k/v 数组；关系成员保留 type/ref/role。短于两个节点的道路与未知版本拒绝导入。

可选字段为 turns、transferPoints、dataWarnings。设施保留 points/sources/issues，包括来源和交通方式。meta、geojson 是运行时缓存，不写入文件；导入后交由 toLoadedNetwork 重新生成，避免旧缓存遮盖最新节点/道路。这里的往返一致指上述业务字段一致，不承诺缓存、空白、对象键顺序或原始文件字节一致。

## 稳定禁转

```ts
const { mode, ...snapshot } = service.getStableSnapshot();
const document = { ...fromLoadedNetwork(loaded), turns: { [mode]: snapshot } };
const json = JSON.stringify(exportCustomNetwork(document));
const result = importCustomNetwork(JSON.parse(json));
```

turns 按 car/walk/bike/bus 分开；每个值为 `{ saved, records }`。仅加入实际已取得快照的模式，不为尚未加载的模式伪造空规则。records 是当前有效规则，包含仍有效的 OSM 禁转及人工调整，不是仅人工增量。

每条记录含 viaNode、from、to、positions：from/to 都是 `{ wayId, from, to }` 有向道路段，positions 依次是入段起点、路口、出段终点的 `[lat, lon]`。不存当前 edgeId；道路段重匹配沿用已有 SQLite 的严格坐标与唯一性规则。

- 模式缺省：文件未提供该模式快照。
- saved=false：尚无人工保存快照，规则来自当前 OSM 关系。
- saved=true：已有用户保存结果；records=[] 明确表示清空，不能回退重新启用 OSM 禁转。

getStableSnapshot 不再读取数据库，返回独立记录；若启动恢复存在失配则抛错，避免丢失旧规则。成功 setTurns 后 saved 变为 true；写入失败不改变状态。SQLite 表结构和已有启动行为保持原状。

## 输入检查与当前边界

结构错误、重复 ID、非法坐标、非法稳定禁转和设施字段抛错。结构检查不删除缺失节点引用或关系成员，构图仍由现有拓扑诊断处理，不能跨缺口补边。当前 importCustomNetwork 的 diagnostics 为空数组，表示该入口只做结构校验，不表示数据没有拓扑问题。

导入和导出返回独立业务数据，不修改输入。该 JSON 接口需要内存中的完整对象，未宣称流式解析；导出校验复用规则且只深拷贝一次完整输出。XML 大文件流式读取由 importOsmXml 负责。

当前完成文件编码/解码与服务快照导出。文件里的 turns 尚不自动施加到运行时；后续编辑重建入口负责按新拓扑重匹配、返回失配诊断，A 再负责原子替换运行时、缓存失效及 HTTP 接线。GeoJSON 导入导出另行交付。
