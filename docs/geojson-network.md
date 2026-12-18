# GeoJSON 道路交换

关联 #83；入口为 io 的 `exportGeoJson` / `importGeoJson`，无 HTTP、文件写入或运行时替换。

## 使用

```ts
const plain = exportGeoJson(document);
const withTopology = exportGeoJson(document, { includeTopology: true });
const result = importGeoJson(JSON.parse(JSON.stringify(withTopology)));
// result.network 交给后续重建；result.diagnostics 由 A 展示。
```

输出为 RFC 7946 的 WGS84 二维 `[lon, lat]` LineString FeatureCollection。properties 沿用 id/highway/name/tags。线从当前 nodes/ways 生成，忽略可能过期的 geojson 缓存；缺节点处拆成连续片段，不跨缺口连线。返回对象不引用原输入的可变标签。

依据：[RFC 7946 §3.1.1、§3.1.4、§3.3、§6.1](https://www.rfc-editor.org/rfc/rfc7946.html)。foreign members 可携带业务信息，不改变标准 geometry 的含义。

## 普通 GeoJSON

只接收 FeatureCollection 内的道路 LineString；每个道路须有字符串 properties.highway，可带 name、tags，以及 oneway/maxspeed/access 等平铺字符串属性。嵌套 tags 和平铺字符串属性合并，平铺值优先。安全整数 properties.id（其次 Feature.id）作为道路 ID，否则生成未占用的负整数；重复道路 ID 拒绝导入。

所有坐标须为合法二维经纬度，三维坐标不自动截断。未知几何、空几何、无道路属性或非法坐标跳过整个要素并返回 featureIndex 诊断；自定义 crs 声明拒绝导入，不执行坐标投影。

没有共享节点编号时，每条道路独立建点，不按跨道路坐标重合或二维交点创建连接，并返回 missing-topology 提示。因此普通线数据能显示，不代表其路口连通关系和禁转已恢复；不虚构这些缺失信息。

## 可选自有拓扑扩展

includeTopology=true 时，顶层 `gisalgo:network` 携带版本化自定义数据，包括原节点 ID/坐标、孤立节点、道路 nds、节点标签、关系、可选设施来源与按模式禁转快照，复用 [自定义格式 v1](custom-network-v1.md) 的验证。

导入时先验证扩展，再用扩展生成的道路线与文件中的 features 比较，检查几何、道路属性及标签。两者不一致则拒绝导入，避免外部工具只改线后仍恢复旧拓扑；对象键顺序不影响比较。仅删除扩展后再导入将按普通线数据处理，不能再声称原节点/禁转保真。

扩展会增大文件和内存用量，默认不携带；完整业务数据往返首选 gisalgo-custom。GeoJSON 输出需要内存中的完整对象，没有流式序列化承诺。文件内禁转在本批仅编码/解码，应用到新运行时仍由后续重建与 A 接线负责。

## 验证

6 项针对性测试覆盖：经纬度及拓扑往返、普通线不误接、缺口拆线、编辑/旧缓存一致性、对象键顺序、未知几何与三维/坏坐标诊断。
