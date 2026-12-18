# C作业四：导入导出与编辑重建

2026-12-08启动，2026-12-17更新；关联#83。A已确认接口主线。第一批feature/osm-xml-core已提交PR #88待审；第二批feature/custom-network-format本地进行中，尚未接REST。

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

第一批不含人工禁转导出。第二批已定义StableTurnRecord和可选NetworkDocument.turns，PersistentTurnService.getStableSnapshot导出当前规则与saved状态；不将LoadedNetwork本来没有的人工规则宣称为自动保留，调用方需显式取得各模式快照。旧LoadedNetwork的transferPoints与dataWarnings会保留。

## 第二批本地进展

完成importCustomNetwork/exportCustomNetwork及版本化格式，保留业务字段与按模式的稳定禁转，用户明确清空不会与未保存混淆。复用SQLite已有稳定段编码和校验，不改变表结构。结构错误抛错；缺节点等拓扑问题仍交给构图诊断。返回独立副本，剔除可重建meta/geojson缓存。20项相关测试通过，覆盖JSON往返、来源与标签、稳定禁转、清空重启、恢复失配拒绝导出及损坏输入；三包typecheck与ESLint通过。格式与使用方式见[自定义格式说明](../custom-network-v1.md)。

## 后续

编辑重建本地已完成：io公开rebuildNetworkTopology，返回loaded/base/modal/turns；默认只构建base，按显式模式重新过滤节点权限，旧meta/geojson重新生成。saved=true的规则复用SQLite纯匹配，失配按模式返回输入ordinal与三类原因；saved=false从当前OSM关系导入。接口与A发布前检查说明见[重建文档](../network-rebuild.md)。

GeoJSON本地已完成：io公开importGeoJson/exportGeoJson，普通LineString无共享节点时按way独立建点并诊断；可选gisalgo:network扩展复用自定义格式，恢复原始业务数据并校验与标准线的一致性，避免旧扩展掩盖几何编辑。6项针对性测试通过；调用、内存代价和限制见[GeoJSON说明](../geojson-network.md)。

当前第二批全仓验证：60文件通过、1文件跳过，515项通过、1项跳过；三包typecheck、ESLint通过。测试临时文件放D盘，未生成或提交大数据文件。

2026-12-18重建后验证：61文件通过、1文件跳过，522项通过、1项跳过；三包typecheck、ESLint通过。7项新测试核对具体方向/节点/禁转、模式过滤和编辑后的全量构图一致性。

武汉真实子集证据已完成，见[性能记录](../sprint4-wuhan-benchmark.md)：53,131节点/5,000道路，base+car重建264.58ms。1条汽车关系missing-edge-pair如实记录。复现脚本在server/src/io/sprint4-benchmark.ts；单次进程内存含准备/前序阶段，不冒充独立峰值。

C本批格式与重建实现、文档和验证已发布PR #89。2026-12-18首批PR #88已合入main（2d501dc），按A要求将#89对齐main并转正式评审；rebase仅CHANGELOG新增条目冲突，保留双方记录。HTTP/运行时安装/缓存/WS接线仍由A完成，不将本地实现视作整个#83已上线。
