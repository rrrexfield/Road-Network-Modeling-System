# C作业四：导入导出与编辑重建

2026-12-08启动，2026-12-17更新；关联#83。A已确认接口主线。分支feature/osm-xml-core，第一批已完成本地实现，尚未提交或接REST。

## 已完成

server/src/io/osm-xml.ts提供importOsmXml，接收AsyncIterable<Uint8Array>，使用持续UTF-8解码和分块标签读取，不整文件readFile、不依赖通用XML解析库。现经io/index.ts公开，返回network、diagnostics、diagnosticCount和progress；options含可选totalBytes（仅接收提示，不据此伪造百分比）与onProgress。

结果复用现有nodes坐标Map、LoadedWay、OsmRelation和nodeTags。保留有效节点，筛选highway道路，保留关系和标签。可处理node/way/relation、tag/nd/member、bounds、声明、注释、实体、单/双引号和跨块中文；引用顺序不受限制。

限定OSM快照，不支持osmChange、DTD、外部实体或CDATA。语法残缺抛错，不返回部分成功。非法坐标、重复ID、非法子元素、短道路、未知方向和缺道路节点引用记录诊断；明细最多100项，总计数不丢。缺节点保留原nds，由现有构图跳过原始段，不跨缺口连线。关系缺node/way/relation成员引用也返回诊断，检查时考虑读取顺序。

进度报告读取字节和已读三类元素数，不报告虚假百分比。最终数据仍随规模占内存，不宣称常量内存。

## 验证

10项针对性测试通过，覆盖原8项及XML→LoadedNetwork→模式构图、转换点、关系引用诊断、完整LoadedNetwork往返和缺口GeoJSON拆分。三包类型检查和全仓ESLint通过。全仓58文件通过、1文件跳过，491项通过、1项跳过；首次沙箱限制本机HTTP访问导致8项EACCES，授权环境重跑后全部通过。

单次合成规模验证：111,975,991字节（约106.79MiB），100,000节点及一条引用全部节点的道路，诊断0；解析约0.327秒，进度回调采样的进程RSS峰值约146.04MiB，Node v24.20.0。大部分体积为XML注释填充，输入由异步生成器产生，无文件IO；该数字只证明长流/节点规模可处理，不代表武汉复杂路网吞吐或总内存上限。武汉子集性能/内存记录仍待用真实输入补齐，不与合成结果混用。

## 统一输入与A接线

`NetworkDocument`复用nodes/ways/nodeTags/relations，可携带meta/geojson/transferPoints/dataWarnings。`fromLoadedNetwork`与`toLoadedNetwork`已公开，已有运行时的完整字段可原样往返；转换共享只读引用，不额外深拷贝全部路网。

新XML会提取节点及面状设施转换点；toLoadedNetwork生成缺省meta/GeoJSON，坐标转为[lon,lat]，缺节点处拆分成连续线段，避免跨缺口画线。已有meta/geojson视为缓存；**编辑后创建新document时必须清除旧meta/geojson**，再生成；后续C编辑重建入口会统一处理，不让A手动维护缓存。

```ts
const result = await importOsmXml(requestStream, { onProgress });
const loaded = toLoadedNetwork(result.network);
// A先处理result诊断，再原子替换运行时；C不修改全局状态或写入用户文件。
```

第一批还未定义StableTurnRecord，因为人工禁转导出与恢复属于后两批；不将LoadedNetwork本来没有的人工规则宣称为已保留。旧LoadedNetwork的transferPoints与dataWarnings会保留。

## 后续

GeoJSON/版本化自定义格式往返、稳定人工禁转导出、编辑重建及HTTP/缓存/WS接线仍未完成，不把第一批视作整个#83交付。A可先按上述公开入口接XML导入，后两批沿A已确认的方案继续。
