# 更新日志

格式参考 Keep a Changelog;版本对应课程里程碑。

## [Unreleased]

### Fixed(画布编辑 · 右键结束画路)

- `web/src/panels/editor/canvas-editor.ts`：新增地图 `contextmenu` 处理。画路取得至少 2 个折点时右键结束画路并打开“完成这条道路”表单，同时清空悬浮点并停止折线跟随鼠标；只有 1 个折点时右键清空当前画线并切回“选择”工具；无折点时保持地图默认右键行为。
- 完成画线表单（含双击/Enter/右键触发）显示期间不再更新鼠标悬浮预览；帮助抽屉与画路提示补充“右键结束画路”。
- 新增 `canvas-editor.test.ts` 2 项交互测试：右键打开完成表单且预览线不随鼠标延长；单折点右键退出并切回选择工具。单独重跑全仓 89 文件 656 项（88 通过、1 跳过；655 项通过、1 项基准跳过），typecheck、lint、构建通过。

### Changed(A* 搜索回放按边展示,本地分支 `feature/astar-edge-replay`)

- `web/src/replay/search-replay-layers.ts`：原先已扩展边线宽仅 1.5px 且透明度为 34/255（约 13%）几乎看不见，而节点圆点与不透明描边 Frontier 圆环占据主要视觉，Frontier 甚至没有画边线，看起来全是节点。现改为纯按边展示：①「已扩展边」蓝色线段宽 2.4px、alpha 128，去掉访问节点圆点层；②「Frontier 候选边」直接画候选边线段（3.4px 青色亮线 + 9px 柔光晕），不再用圆点代替边；③「当前扩展边」用亮橙色 5.5px 粗线 + 13px 柔光晕 + 末端 32% 浅色亮段标示扩展方向（不用随地图缩放缩没的多边形箭头），与金黄最终路径区分；④最终路径层保持不变。
- `web/src/replay/search-replay-panel.ts` / `.css`：图例改为「已扩展边 / Frontier 候选边 / 当前扩展边 / 最终路径」四个线段色块；进度文案改为「已回放边 X / Y · 全程共扩展 N 条」，直观对应边数。新增 `search-replay-layers.test.ts` 断言边线图层与透明度、无节点圆点层。

### Added / Changed(作业四 A 侧整合:四模式工作台、画布直编与服务端 worker 卸载)

> 本批跨 A/B/E/D 与 `shared/` 目录的改动依据用户（A 组长）明确指令「把以上内容（除了状态不可复现）全部修复」执行，合并 PR 仍需按 CODEOWNERS 对应 owner 评审。

- **服务端 worker 与预热**：新增 `server/src/api/network-worker.ts` / `network-jobs.ts`（单 worker FIFO 串行队列 + worker 基础设施异常回退主线程同步兜底，worker 内按 `snapshotKey` 缓存最近一次 `nodes/ways/nodeTags` 输入），把全量重建（`rebuild`）、模态拓扑（`modal-topology`）、模态 GeoJSON 字符串（`modal-features`）、压缩图（`compress`）与换乘连接（`transfer-links`）移出 HTTP 主线程。`ModalRuntimeRegistry` 新增 `runtimeAsync` / `featuresJsonAsync` / `prewarm` / `getStatus`，`ModalRuntime` 新增 `compressedViewAsync`，`server/src/index.ts` 在 `listen` 后默认启动 `prewarm()`（`MODAL_PREWARM=0` 可关），新增 `GET /api/modal-status`。
- **吸附与内存**：新增 `server/src/api/node-snap-index.ts`（`CELL=0.001°` 网格 + 环扩展 + 距离下界提前终止 + `WeakMap` 按图实例缓存），`multimodal-path.ts` 的 `snapToNode` 改为走该索引（结果口径不变，消除每次 O(V) 全扫）；`IntersectionIndex` 的 `wayIds` 改为数组在查询时去重排序，去掉常驻 `Set`；`Graph.addEdge` 直接读数值坐标减少元组分配，并新增 `Graph.toTransfer()` / `Graph.fromTransfer()`（TypedArray 零拷贝跨线程传递 `Graph`）。
- **批量编辑与异步运行时**：`NetworkRuntime` 新增 `applyDocumentAsync`、异步节点/道路增改删与 `applyBatchAsync`（副本按序应用 + 最终引用统一校验 + 一次 `commitBundle` 原子替换，全部异步变更经 Promise 队列串行化），保留同步接口供测试；新增 `POST /api/network/batch`、`GET /api/network/nodes/nearest`、`GET /api/network/nodes/:nodeId`、`GET /api/network/ways/:wayId`；`/api/network?mode=`、`/api/path`、`/api/compression` 及路口禁转路由改为异步等待 worker 构建结果。`shared` 非破坏性新增批量/详情/最近节点/预热类型与 WS `network-updating` 消息。
- **前端工作台与画布直编**：新增 `web/src/workspace-state.ts`（四模式状态存储 + `resolveMapClickIntent`）、`workspace-bar.ts`、`ui-feedback.ts`（`toast` / `confirmDialog` / `choiceDialog` / `isDialogOpen`）、`help-drawer.ts`、`workspace.css`；`panels/editor/` 新增 `canvas-draft-model.ts`（本地草稿撤销/重做、`transact` 合并、批次编译与逆批次还原）与 `canvas-editor.ts`（选择/加点/画路/删除/禁转五工具、拖拽移动节点、橡皮筋预览、被引用节点影响范围确认、提交后「撤销上次提交」）。`main.ts` 统一收口四模式面板显隐、三条地图点击通道门控（`canHandleMapClick` / `canPickFromMap`）与 `window` capture 键盘快捷键；`network-editor.ts` 的 5 处 `window.confirm` 改为统一确认 modal，新增 `openImport/openExport/setExpanded/isModalOpen`；`path-selection.ts` 增加「示例」一键载入与点击门控；`resolveWayNodes` 改调 `GET /api/network/ways/:wayId` 不再全量拉 custom 导出。
- **worker 队列与测试真实性修正（本轮二次实测迭代）**：`network-jobs.ts` 改为**客户端单在途队列**（同一时刻只向 worker 投递 1 个重型任务以限制峰值内存）+ `JobPriority`（`prewarm` 预热全部走低优先级，交互请求优先执行）；`getWorker()` 的 tsx loader 解析从 `import.meta.resolve('tsx')` 改为 `pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href`——修复了 Vitest 模块运行器不支持 `import.meta.resolve` 导致测试一直**静默走主线程同步兜底**的问题，并在 `network-batch.test.ts` 中断言 `isNetworkJobsWorkerActiveForTest()` 为 true 确保覆盖真实 worker；修复 `closeNetworkJobsWorker()` 主动 `terminate()`（退出码 1）被 `exit` 监听误判为崩溃从而污染 `workerFailed` 的问题。`rebuild` worker 结果瘦身：只回传 `meta` + `geojsonJson`（JSON 字符串）+ 图 TypedArray + `Float64Array` 双精度拓扑坐标（供 `statsInput` 无损重建 Map），`nodes/ways/nodeTags` 直接复用主线程已有的 `document`，worker 重建前清空旧 `cachedInput` 与模态节点缓存，避免多套全量 Map 重复跨线程序列化与 GC 抖动。实测全武汉单次批量编辑（2 新节点+1 道路）worker 重建由 **76.9 s 降至 59.1 s**，重建期间 `/api/health` 探测中位耗时 **3 ms**（主线程不卡，仅 bundle 装配时出现一次约 2.7 s 峰值）；全量 119 万边重建本身仍需全量重算，耗时如实记录、不虚报。`package-submission.mjs` 另修复 Windows Git Bash 下 GNU `tar` 把盘符 `D:` 当远程主机的失败（改为 `cwd: distDir` + 相对文件名）。
- **布局避让修正（浏览器实测发现并修复）**：回放模式自动隐藏左下交通模式条、右下着色调色板与比例尺，消除 `.search-replay` 与底部控件的重叠；`≤900px` 移动端布局用 `#app` 前缀特异性规则重写（因组件 CSS 在 `style.css` 后加载），375×812 下实测顶栏 7 个入口不溢出、左栏/统计折叠头/底部两控件两两零重叠。
- **按拥堵着色联动与图例修复（2026-12-31）**：修复右下角「按拥堵」时间轴/播放与右侧权重面板「时段模拟」状态各走各的导致的状态覆盖——原先在权重面板改任意速度参数会因权重面板 `hourEnabled=false` 而发出 `traffic=undefined`，把拥堵面板正在用的时段模拟强制关掉并打回「预览」；现给 `WeightPanelHandle` 增加纯同步 `setTraffic`（不触发 `onChange`），拥堵面板拖时间/播放自动勾选并同步权重面板时段滑块，权重面板改参数不再丢时段状态；权重面板关闭「拥堵时间槽」时拥堵色卡明确提示「当前按基线 1× 着色」。修复图例色块只拼 `rgb` 丢掉 alpha（畅通色块与地图线条深浅不一致）的问题；拥堵图例改为「畅通 ≤ 1.15× / 缓行 1.15–1.55× / 拥堵 > 1.55×」单行单列三行排布并注明「通行时间倍数」。补 `weight-panel.test.ts` 与 `road-color-control.test.ts` 回归测试。
- **全功能 UI 逐项巡检与修复（浏览器预览工具实测）**：①启动容错：`main.ts` 先执行 `applyWorkspace` 再加载路网，初始加载失败自动重试最多 25 次（间隔 2s，加载遮罩显示第几次重试），杜绝服务端慢启动时四张左栏卡叠放并永久卡在错误文案；`fetchHealth` 抽为 `refreshHealthChip`，WS `hello` 后自动重查，`API · 不可用` 徽标可在服务端就绪后恢复。②选路卡：宽度满左栏 390px，「起终点选路」按钮单行不折行，状态卡改为浅底圆角卡片两行展示「最短里程 + 预计用时 / 最短里程 + 算法 · 模态 · 节点数」。③画布编辑：新增选中道路整条金色高亮层（`canvas-selected-way`，选中未修改道路也可见），拖拽节点时 `positionOf` 优先返回拖拽实时坐标使道路与手柄随动，切换工具清空上一工具的选中对象与表单卡；画路名称输入补 `aria-label`。④精确表单与禁转：徽标由易混淆的「浏览态/编辑态」改为「表单收起/表单编辑中」，展开即刷新状态文案消除「已退出编辑态」残留；道路等级标签去中英混用，禁转面板文案统一为「路口节点 ID」；`turn` 工具激活时自动收起精确表单，禁转列表改为内部滚动、底部操作按钮固定不被裁切，复选框统一金色 `accent-color`，禁用主按钮/危险按钮不再残留浑浊金底。⑤右栏与回放：右栏 `#side-panels` 改为整栏外层滚动、展开分区不再 `flex:1` 均分高度，KPI 改 `minmax(108px,1fr)` 自适应 3 列并禁止数值折行重叠，底部与「路网着色」拉开间距；回放播放/倍速按钮统一 30px 高 12px 字号、图例与统计字号提至 11px+。⑥文案与表格：属性卡 `Way ID` 改「道路 ID」、highway 徽标改胶囊样式；权重说明去掉字面 `**`、时段复选框放入对应 `<label>` 同行对齐、等级表列宽与限速输入框调优使「通行时间」完整显示；属性完整率占位文案去掉 `(issue #23)`。⑦主题与窄屏：工作台条、画布编辑卡、统一 modal/toast、帮助抽屉、禁转编辑器改用 `--ui-*` 主题变量，浅色（白色/正常）主题下不再出现黑底卡片混杂；帮助快捷键列宽与描述精简消除单字孤行；底部性能徽标避开右下角版权信息，`≤520px` 隐藏底部诊断徽标把空间留给 attribution。实测深/白/正常三主题及 1440/935/800/375px 四档宽度均零面板重叠。
- **脚本、测试与文档**：`scripts/package-submission.mjs` 更新为 `gisalgo-assignment4`、过滤 `node_modules`/`dist`、测试文件数改为实际递归统计且不再写死用例数；`README.md` 更新界面说明、API 表与注意点；`docs/AI日志.md` 按用户明确指示补全历史审核栏并记录本次协作；新增 `docs/作业四验收清单.md` 并同步本批进度。自动化验证：`npm run typecheck`、`npm run lint`、`npm test`（87 文件，86 通过 / 1 跳过；653 项，652 通过 / 1 基准跳过）与 `npm run build` 全绿；另用浏览器预览工具完成四模式、画布编辑提交/撤回、回放与弹窗交互实测。

### Fixed(作业四 D 侧 #84 评审跟进)

- `web/src/charts/performance-compare.ts`：查询耗时对比中 `astarCompressedMs` 全部缺失/非法时不再输出 0 ms 的「A*(压缩图)」行，改为省略该行（缺数据不以 0 冒充实测）；补对应单测。
- `web/src/charts/performance-compare.ts`、`web/src/panels/stats/performance-card.ts` 及测试改为经 E 的公开入口 `web/src/map/index.ts` 引用 `PerformanceSnapshot` / `PERFORMANCE_EVENT_NAME`，去除跨目录深引用。
- `server/src/weights/routes.test.ts`：generation 缓存测试名称改为「相同参数结果一致（确定性）」，与实际 JSON 断言口径一致。

### Added(作业四 E 侧:路网编辑器与导入导出界面,issue #85)

- 新增 `web/src/panels/editor/network-editor.ts` / `network-editor.css`：左栏“路网编辑与数据”面板默认收起为浏览态，展开进入编辑态；修复 `.left-stack` Flex 子项收缩裁切，面板随左栏整体滚动并隐藏左侧滚动条；“导入 / 导出”按钮放到左栏最上方（路径分析上方），点击以弹窗操作；路径分析卡的优化目标/求解演示/跨模态默认隐藏，点击“起终点选路”后展开。节点/道路为两个页签且取点/选路/保存/删除按钮位于表单上方，不显示版本摘要与操作提示小字。
- 节点支持 ID/lon/lat 校验与 PUT 保存/移动、DELETE 删除，并支持“地图取点”：点击地图填入坐标，命中当前模态路口时自动填入节点 ID；道路支持 ID/highway/name/nds 校验与 PUT 保存、DELETE 删除，并支持“地图选路”：点击道路自动填入 ID/名称/等级，通过缓存的 custom 导出读取 `nds`。选中节点/道路后以白晕金点/金线高亮，切换取点、取消、折叠或保存完成后清除高亮。所有写操作先确认，409（如节点仍被道路引用）与 400/404 服务端错误原样提示。
- 导入导出弹窗：支持 OSM XML、GeoJSON、`gisalgo-custom` 三类文件上传，展示 generation/规模/诊断明细；支持 GeoJSON（可选拓扑扩展）与自定义 JSON 下载，读取 `X-Network-Generation` 并触发浏览器下载。
- 新增 `network-edit-api.ts` / `network-edit-model.ts`：按 PR #95 冻结契约封装编辑、导入、导出请求与纯表单校验；未改 A 所属 `web/src/api-client.ts`。
- `main.ts` 接入 WS `network-updated`：按 generation 去重，重新拉取当前模态路网与转换点、重建 LOD/渲染模型、刷新统计并清除旧属性/路径状态；地图取点/选路与路径选点互斥，路网变更后清空 `nds` 缓存，失败保持旧路网。
- 新增 16 项前端测试（表单模型、API 请求/错误、DOM 面板交互、顶部按钮/弹窗、地图取点/选路、选中高亮图层）；全仓 78 文件 590 项通过（1 项基准跳过），三包 typecheck、ESLint、前端生产构建全绿。通过 Vite 代理真实执行“新增两节点→新增道路→删除被引用节点 409→删道路→删节点”并收到 WS `network-updated`，清理后规模恢复 627,898 节点 / 1,194,218 边 / 69,382 道路。

### Added(D 作业四第一批:编辑后缓存一致性测试 + 性能对比图表,issue #84)

- `server/src/weights/routes.test.ts`:补 3 项 generation 缓存一致性测试(编辑后 /api/stats 与 /api/accessibility 不再返回旧图结果、旧参数不命中旧缓存、generation 未变时缓存仍生效)。A 已在 main 传入 `getGeneration`,D 侧 `clearCachesIfNetworkChanged` 逻辑此前无测试,本批补齐验收证据。
- `web/src/charts/performance-compare.ts`(新增):性能对比纯函数口径层——压缩前后规模(A 的 `/api/compression`)、Dijkstra/A-star/压缩 A-star 查询耗时(B 的 astar-bench-results.json)、渲染帧时间(E 的 `gisalgo:performance`)、编辑前后规模(两次 `/api/stats`)。**D 不自造性能数字**:每图带数据来源与口径备注,无真实采样时返回 null 由面板显示占位;9 项单测。
- `web/src/panels/stats/performance-card.ts` + css(新增):四张对比图卡片(压缩/查询/渲染/编辑),自动读取压缩 API 与 E 的性能事件,B 基准由 `setBenchmark()` 显式注入(避免把虚构值当实测);demo 页端到端接线。
- `docs/api-weights.md` 增「编辑后的缓存一致性」段;CHANGELOG/AI日志同步。全仓测试/typecheck/lint/构建通过,只改 D 目录。

### Added(作业四 A 侧：路网导入/导出/编辑 REST、运行时替换与缓存失效,issue #81/#83)

- `shared/src/index.ts` 冻结 `NetworkImportFormat`、`NetworkExportFormat`、`NetworkImportDiagnostic`、`NetworkGenerationInfo`、`NetworkImportResponse`、`NetworkEditResponse`、`NodeUpsertRequest`、`WayUpsertRequest`，并给 `WSMessage` 增加 `network-updated`。
- 新增 `server/src/api/network-runtime.ts`（`NetworkRuntime`）：维护当前 `NetworkDocument` 与 generation，编辑/导入后先 `rebuildNetworkTopology`、`new Graph` 与拓扑统计，全部成功才同步替换共享 `network`、`counts`、`pathDeps`、`statsInput`，清空 `ModalRuntimeRegistry` 缓存并递增 generation；失败时旧运行时不变。支持节点/道路增改删，删除仍被道路引用的节点返回 409，道路引用不存在节点返回 400。
- 新增 `server/src/api/network-routes.ts`：`POST /api/import/osm`（`application/xml|text/xml` 原始流直通 C 的 `importOsmXml`）、`POST /api/import/geojson`、`POST /api/import/custom`、`GET /api/export?format=geojson|gisalgo-custom&includeTopology=`（带 `X-Network-Generation`，导出附已初始化模态的稳定禁转快照，恢复失配 409）、`PUT/DELETE /api/network/nodes/:nodeId`、`PUT/DELETE /api/network/ways/:wayId`。成功变更经 WS 向已连接客户端广播 `network-updated`。
- `server/src/api/routes.ts` 的 `/api/path` 改为按请求读取当前 `pathDeps`，`/api/health`、`/api/network` 与模态缓存同步看到新运行时；`server/src/index.ts` 组装可变 `counts/pathDeps/statsInput` 并创建唯一 `NetworkRuntime`。
- `server/src/weights/routes.ts`（D 目录最小跨目录钩子，供 #84）：`WeightRoutesOptions` 增加可选 `getGeneration`/`getTopology`，generation 变化时清空统计与可达性缓存并按最新拓扑重算；缺省保持原缓存行为。
- 运行时编辑/导入只作用于内存，**不自动覆盖** `data/derived/`；需要持久化修改时显式导出。导入文件内的 `turns` 保留在当前文档并随导出输出，不自动写 SQLite 禁转库。
- 新增 `server/src/api/network-routes.test.ts` 8 项测试（解析/编辑/路径与模态与统计联动/校验 400·404·409/GeoJSON 与 custom 与 OSM 往返/WS 广播）；全仓 64 文件 538 项通过（1 项基准跳过），三包 typecheck、ESLint、前端构建全绿。

### Added(作业四 A 侧:api-client 收编时段参数与交通配置读取,issue #93)

- `web/src/api-client.ts` 的 `PathWeightParams` 增加可选时段参数:`hour`(0–24,给出即下发 `hour`)、`congestion`(显式 `false` 下发 `congestion=off`)、`events`(显式 `false` 下发 `events=off`);`buildPathQuery` / `fetchPath` 自动透传,不传时段参数时请求形状与既有行为完全一致。`PathRunOptions`(PR #90)仍为末尾可选参数,互不干扰。
- 新增 `fetchTrafficProfile(): Promise<TrafficProfileResponse>` 封装 `GET /api/weights/traffic`,复用 `retryWhenServerNotReady` 与 `ApiHttpError` 错误口径(网络失败重试、服务端已应答错误抛 `ApiHttpError` 并带服务端消息);`TrafficProfileResponse` 由前端本地定义并复用 shared 已冻结的 `CongestionProfile` / `TrafficEvent`,不新增 shared/server 契约。
- `web/src/api-client.test.ts` 补充 7 项:查询串构造(缺省不下发、`hour=0`、仅显式 `false` 下发 `off`)、`fetchPath` 透传、`fetchTrafficProfile` 成功响应、`ApiHttpError` 不重试与错误体不可解析兜底。

### Added(作业四 E 侧:大规模路网渲染 LOD 与性能采样,issue #85)

- 新增 `web/src/map/road-lod.ts`：按 Way 端点建立共享端点索引，在共享端点处分链，仅压缩链内普通度-2 折点的 Douglas-Peucker LOD；`zoom ≥ 13.5` 全量、`11.5–13.5` 6m 容差、`< 11.5` 24m 容差；视口四周扩张 35% 缓冲后按 Way 包围盒裁剪，避免拖出视口边缘闪空。
- `createRoadsLayerFromView` 消费裁剪后的 Way 子集与当前 LOD；颜色/权重切换只重建 Deck 图层与颜色解析器，不重复构建几何与 LOD。拾取对象携带原始 `RoadFeature`，属性面板仍可按 Way 正常展示。
- 新增 `web/src/map/performance-monitor.ts`：基于 rAF 每秒发布真实 FPS、平均帧时间、p95/最大帧时间，并附带当前 LOD、源/可见 Way 数、源/渲染顶点数、索引构建耗时、视口查询耗时与最近路网加载耗时。通过 `getLatestPerformanceSnapshot()`、`subscribePerformanceSnapshots()` 与 `window` 的 `gisalgo:performance` 事件暴露给 D 的性能图表，不改 shared 契约。
- 底部状态条保持单行，在 API / WS / 底图徽标后新增同款性能徽标，实时显示 FPS、平均帧时间、LOD、可见/总 Way 数、渲染/总顶点数与加载耗时（悬停可看 p95、最大帧时间、模型构建与视口查询耗时）；比例尺移出底栏，固定在交通模式模块右侧、性能指标条上方。
- 主界面按交通模态切换构建一次 LOD 模型；`moveend` / `resize` 时更新视口子集；权重/着色切换复用模型；加载网络后同步 `networkLoadMs`。
- 新增 10 项前端单测（缩放档位、度-2 共享端点保护、视口裁剪、拾取还原、帧统计、性能监测与订阅、底部性能徽标）；全仓 65 文件 521 项通过（1 项基准跳过），三包 typecheck、ESLint、前端生产构建全绿。
- 真实武汉全量实测：69,382 条 Way / 742,502 个原始顶点，LOD 构建 296.7ms；三档顶点数为 full 742,502、medium 325,351、coarse 243,525。汽车模式 54,864 条 Way / 622,012 顶点，初始城市视角（zoom 11）视口查询 2.9ms，提交 183,178 个顶点（同视口全量为 570,765，减少约 67.9%）。浏览器实测路网加载、主题/着色切换、放大至全量 LOD 与道路拾取无控制台错误；FPS 数值由性能采样接口持续发布，待 D 图表接入后记录最终验收截图。

### Added(作业四 E 侧:A* 搜索回放动画,issue #85)

- 选路卡新增“求解演示：Dijkstra / A* 回放”切换。A* 模式以基础原图请求 `/api/path?algorithm=astar&trace=1`，不与跨模态或压缩混用；切回 Dijkstra、清除、重算或重新选点时清空旧轨迹，跨模态开启时自动禁用 A*。
- 新增 `web/src/replay/`：将 `SearchTrace` 转为离散回放帧（无访问步时仍保留最终路径帧、frontier 沿用最近快照）；按 `/api/network` 原始 Way 顺序重建轨迹所需 `edgeId → 起止坐标`，只为实际引用的边建立对象，已在武汉 1,194,218 条基础有向边上逐项核对一致。
- 回放三态图层：蓝色已访问扩散、浅色空心圆 frontier 边界、当前扩展边/节点高亮，末帧显示白描边金色最终路径；底部回放条支持播放/暂停、0.5×/1×/2×/4× 倍速与 0–1000 进度拖动，并显示 g/h/f、frontier 队列与快照步、总扩展数、耗时和采样口径。
- 回放面板接管期间隐藏选路卡的静态整条路径，关闭回放后恢复；起终点标记压在回放图层上方。服务端轨迹上限（steps 与 frontiers 采样）在界面中如实标注为采样轨迹。
- 删除 A* 求解演示的说明小字，以及交通模式条中“路径与统计暂按全量基础路网口径”的提示及其样式。
- 新增 10 项前端单测（帧模型、边几何映射、面板交互、选路联动）；堆叠于 PR #79 后全仓 62 文件 511 项通过（1 项基准跳过），三包 typecheck、ESLint、前端生产构建全绿。真实武汉页面验证了 A* 选路、三态回放、暂停/倍速/拖动、关闭恢复静态路径与 Dijkstra/A* 切换。

### Added(作业三 E 侧:权重时段可视化闭环,issue #66)

- 新增 `web/src/map/traffic-model.ts` / `traffic-api.ts`：消费 D 的 `GET /api/weights/traffic`，复用 30 分钟时间槽、曲线中点插值、等级敏感度与事件（closure/incident、activeHours）口径；删除拥堵 mock 数据，按拥堵/车速着色都改为真实时间槽换算。
- `road-color-control.ts` 在“按拥堵”模式增加 0–24h 时段回放：rAF 驱动、播放/暂停、0.5×/1×/2×/4× 倍速、进度条拖动，每 30 分钟槽更新路网颜色；权重面板的时段模拟状态会同步到该回放控件。
- `road-color-model.ts` / `roads-layer.ts`：车速、拥堵着色随拥堵系数、事件和小时变化，`updateTriggers` 在权重/时段变化时强制重算颜色；关闭拥堵或事件时回到无交通基线。
- `main.ts`：把权重面板的时段状态传给 `fetchStats`（hour/congestion/events），并经统一 `api-client.fetchPath` 透传到 `/api/path`（#93 收编后原临时 `traffic-path-request.ts` 已删除）；回放中只刷新颜色，暂停或拖动后重算统计与当前路径，切到拥堵模式时以当前时段做可视化预览。
- 新增 11 项前端单测（时间槽/事件计算、接口消费、颜色模型、回放控件、路径参数透传）；全仓 62 文件 512 项通过（1 项基准跳过），三包 typecheck、ESLint、前端生产构建全绿。真实武汉页面验证早高峰红色、夜间 02:00 绿色，播放/暂停、倍速、拖动及权重面板 12:00 同步，无控制台错误。
- 时段参数边界已由 A 的 issue #93 收编：`api-client.PathWeightParams` 支持 `hour/congestion/events`（PR #94），`traffic-api.ts` 改为调用 `api-client.fetchTrafficProfile`，原临时 `traffic-path-request.ts` 及其测试已删除。

### Added(作业三 · 权重着色、地图主题与转换点显示)

- 路网支持按等级、按车速和按拥堵三种着色模式；车速使用当前权重配置和等级速度表，拥堵暂时使用明确标注的确定性模拟数据，控件提供同口径动态图例。
- 右上角新增深色、白色、正常三套 OpenFreeMap 底图主题；主题同步到浮层、地图控件、图表画布和状态色，并通过 `localStorage` 保持选择。
- 在线底图样式在交给 MapLibre 前删除 `transportation*` 图层，避免底图自带道路覆盖业务路网着色；离线时按主题使用纯色降级。
- 转换点颜色改为跟随主题，覆盖层降到业务面板下方；15 级以下显示小点，15 级以上图标随地图缩放放大并封顶 2.4 倍。
- 增加公制比例尺，作为底部状态条子项排在“底图 · 当前主题”徽标右侧；移除易被遮挡的 MapLibre 缩放/指北控件。
- 禁止掉头改为标记目标 Way 穿过路口的两侧道路臂，不绘制容易漂移的箭头。

### Added(C 作业四：编辑重建与禁转匹配，#83)

- 补武汉真实子集一次性性能验收及可复现脚本：53,131节点/5,000道路，base+car重建264.58ms；完整进程最大RSS343.89MiB包含准备与前序步骤。1条汽车关系missing-edge-pair明确记录，见`docs/sprint4-wuhan-benchmark.md`。

- io 公开 `rebuildNetworkTopology`，复用现有完整构图与模式/节点准入，清除旧 meta/GeoJSON；仅显式构建请求模式。
- 提取 `TurnRestrictionStore.match`，文件与 SQLite 共用稳定段/严格坐标匹配，返回按模式的新边对与三类失配；显式清空不回退 OSM，无人工快照时重新导入当前关系。
- 7 项固定夹具测试，与已有存储/服务组合 19 项通过；A 接线边界见 `docs/network-rebuild.md`。未安装运行时、未写 SQLite 或 HTTP。

### Added(C 作业四：自定义 JSON 与稳定禁转导出，#83)

- 新增 `importGeoJson`/`exportGeoJson`：RFC7946 道路线交换，可选 `gisalgo:network` 保留拓扑数据；普通线不推断跨道路连接，扩展与线不一致拒绝恢复旧拓扑。6 项 GeoJSON 测试通过，限制见 `docs/geojson-network.md`。

- io 新增版本化 `gisalgo-custom` v1 导入/导出，保留节点、道路、标签、关系、设施来源、数据警告和按模式禁转快照，拒绝结构错误；meta/geojson 缓存由加载时重建。
- `PersistentTurnService.getStableSnapshot()` 复用 SQLite 稳定道路段编码，不存易变 edgeId，区分未人工保存与显式清空；恢复失配不输出不完整快照。未改数据库表结构，尚未接文件禁转重建或 HTTP。
- 20 项相关测试、三包类型检查与 ESLint 验证；格式与边界见 `docs/custom-network-v1.md`。

### Added(作业四 A 侧:A* 搜索回放接线,issue #81/#82)

- `shared/src/index.ts` 冻结 `SearchTraceStep`、`SearchTraceFrontierEntry`、`SearchTraceFrontierSnapshot`、`SearchTrace`,并在 `PathResponse` 增加可选 `trace`(非破坏性);graph 模块的 `AStarTrace.path` 在 API 层映射为 `finalPath`。
- `/api/path` 新增 `algorithm=dijkstra|astar`(缺省 dijkstra)与 `trace=1|0`(缺省关闭,仅 astar 可用);`trace` 与 `modes=`、`compressed=1` 互斥,`algorithm=astar` 与 `modes=` 互斥,非法值 400。A\* 复用既有权重、禁转谓词与压缩/原图分支;压缩图不带 trace 时按 `expandPath` 还原。
- 时间口径启发式必须显式传入:无交通时用当前 profile 下最大有效速度;拥堵启用时按曲线/等级敏感度的最坏除数与事件乘子构造可采纳上界,避免 graph 模块缺省距离启发式对秒权重高估。
- `web/src/api-client.ts` 的 `buildPathQuery` / `fetchPath` 新增可选 `PathRunOptions { algorithm, trace }`,缺省请求不变。
- 测试:路由级 A\*/trace 一致性、time 口径可采纳性、400 组合、压缩图 A\* 一致;api-client 参数透传。全仓 56 文件 490 项通过(1 项基准跳过),三包 typecheck、ESLint、前端构建全绿。
- 真实武汉实测:walk 16.0 km 路径 `algorithm=astar` 与 Dijkstra `distance=15991.748752` 完全一致;`trace=1` 返回 10,000 steps / 1,000 frontiers / 62,427 expanded;`metric=time&hour=8.5` 下 21,139.335578 也一致;非法组合均 400。

### Fixed(转向限制编辑器 · 道路方向箭头)

- 禁转绘制改为读取当前模态的 Way 几何，选择与 `angleDelta` 最吻合的驶入道路臂和目标道路臂；普通禁转绘制带箭头的红色曲线，掉头只在目标道路臂绘制纯红线，不再生成容易随缩放漂移的箭头尖端。
- 道路几何缺失时保留旧示意弧线降级，不伪造道路方向；路径判定、禁转保存接口和数据库口径均未改变。

### Added(C XML解析核心，2026-12-08，未接公共入口)

- 新增分块OSM XML解析，复用现有构图输入、保留标签，提供进度及限量诊断；8项相关测试通过。完整接口、规模验收、格式往返及编辑重建待后续完成。

### Added(作业四 · B A\* 搜索 + 搜索轨迹 + 大规模性能,issue #82)

- 新增 `server/src/graph/astar.ts`:`astar`(A\* 最短路,边扩展状态空间 + 禁转,签名与 `dijkstraWithTurnRestrictions` 前 5 参对齐、追加 `heuristic`/`trace` 两可选参;PQ key 由 `g` 换成 `f = g + h(node)`,复用 `TurnRestrictionPredicate`/`ReadonlyAdjacency`/`CompressedGraph`)+ `createHaversineHeuristic`(`h = haversine/maxSpeed`,距离域缺省 `maxSpeed=1`,时间域取全网速度上界;三角不等式证一致 ⇒ 可采纳)。
- 搜索轨迹:`AStarTrace`(`steps` 逐步 g/h/f、`frontiers` 快照、`path`、`expandedEdges`/`poppedEntries`/`elapsedMs`),采样口径 `maxSteps`/`frontierEvery`/`maxFrontierSnapshots`/`frontierSize` 设上限、确定性可复现(仅 `elapsedMs` 非确定);`priority-queue.ts` 新增只读 `peekTop(k)` 供 frontier 快照取 f 前 k。`trace` 缺省关闭 → 零额外开销。
- 新增 11 项单测(最优性/禁转/压缩图一致/时间域启发式/轨迹一致/采样口径/合成 10 万边烟测)+ 1 项武汉真实数据基准(默认 skip,`RUN_BENCH=1` 时跑)。全仓 481 项测试(57 文件)、shared/server/web 三包 typecheck、全仓 ESLint 全绿。
- 武汉实测(未过滤基图 627,898 节点 / 1,194,218 有向边 → 压缩 100,905 / 252,254,压缩比 83.9%/78.9%):压缩图 A\* 单次查询 **0.02–0.18 ms**(远低于任务书 100 ms 预算);原始基图 A\* 410–1,322 ms,为 Dijkstra(2,285–4,501 ms)的 1.7–8.8×;轨迹默认采样口径额外开销约 54 ms(~13%)。详见 `docs/plans/b-sprint4-astar.md`。未改 A/C/D/E 目录与 shared 契约,轨迹类型交 A 冻结。

### Fixed(D Sprint 4 第一批:issue #78 两处评审后续 + API 文档)

- `server/src/weights/routes.ts`:`/api/stats` 缓存键纳入 `congestionDisabled`——修复 `hour=8.5` 与 `hour=8.5&congestion=off` 互相污染(第二次命中第一次缓存返回拥堵统计);事件按口径不纳入键。
- `/api/accessibility` 400/404 改为仓库统一错误信封 `{ error: { message } }`(server/src/api/routes.ts 同款),报告体只在 200 时返回;新增响应体断言测试。
- 新增 `docs/api-weights.md`:权重与统计 5 个端点的 API 文档(通用参数表、合成口径、错误信封、缓存行为),Sprint 4 DoD 的 API 文档交付(D 部分)。

### Changed(开发端口 3000 → 3100)

- 服务端监听端口由 3000 改为 **3100**（`server/src/index.ts` 的 `PORT`），`web/vite.config.ts` 的 `/api`、`/ws` 代理目标同步改为 3100。原因：3000 在部分 Windows 机器上落在系统保留段（Hyper-V/WSL 动态端口，本机为 `2974–3073`），`listen` 直接报 `EACCES`，改端口比改系统端口保留更稳妥。前端仍为 5173，接口路径、契约与行为不变。
- 同步更新 README（目录树、启动步骤、端口占用说明）、`docs/作业二验收清单.md`（产出物、风险表、部署命令、现场自检）、`docs/作业三验收清单.md`（§5 前置）、`docs/作业三进度汇报.md`（已知边界）与 `scripts/package-submission.mjs`（打包 README 启动说明）。

### Added(作业三 A 侧交付：契约冻结、压缩/原图路径切换与交通接线,issue #69/#74)

- **PR #72（B 的度-2 压缩）与 PR #73（D 的拥堵/事件/可达性）已由 A 评审并合入 main**；#73 与 #72 在 CHANGELOG/AI日志 上冲突，由 A 把 main 合入 D 的分支并保留双方条目后合并。
- `shared/src/index.ts` 冻结 Sprint 3 契约：`CompressionStats`、`CompressionReportResponse`、`AccessibilityByHighway`、`AccessibilityReport`（含 `profile` 与 `traffic` 摘要，补齐 D 草案遗漏）、`AccessibilityTrafficSummary`、`CongestionAnchor`、`CongestionProfile`、`TrafficEventKind`、`TrafficEvent`；`PathResponse` 增加可选 `compression?: { applied, turnVersion }`（非破坏性）。压缩边记录（`originalEdgeIds` 等）保留在图模块内部，不上线到前端。
- `server/src/api/routes.ts`：`/api/path` 新增 `compressed=1|0`（只接受显式值，其它 400；必须与单模态 `mode` 同用）：在压缩图上用 `dijkstraWithTurnRestrictions` 求解，禁转谓词把合成边 id 映射为压缩边内**首/末原图边**，路径用 `expandPath` 还原为原图节点/边序列，距离/时间仍按逐原边权重求和；端点落在被压缩节点时**透明回退原图**并返回 `applied=false`。新增 `GET /api/compression?mode=` 返回压缩前后规模、压缩比、保留节点数、构建耗时与禁转版本（400/501/503 与既有错误码一致）。
- `server/src/api/modal-runtime.ts`：压缩图按 `(mode, 禁转表版本号)` 惰性构建并**缓存于运行时实例**（随 LRU 淘汰释放）；换乘端点用 C 的 `matchTransferConnections` 在本模态节点表上匹配（`buildTransferLinks` 需要另一模态节点表，单模态请求构造其它模态会触发 LRU 抖动与 GB 级内存），是连接表端点的保守超集；禁转 via 节点的一邻域也纳入保留集——真实数据复测发现禁转绕行需要在 via 相邻节点掉头，压缩掉该节点会让压缩路径合法但非最优。
- `/api/path` 的交通参数：`parseTrafficParams(query, trafficEvents)` 作为 `createModeEdgeWeight` 第 4 参，`server/src/index.ts` 组装 `TRAFFIC_EVENTS` 并同时传给 `/api/stats`（先为空数组，事件影响由单测与路由级注入场景证明）。
- 新增 `server/src/api/compression-routes.test.ts` 9 项：保留端点压缩/原图逐位一致、被压缩端点回退、禁转保存后版本 +1 与绕行、换乘端点保留、hour/congestion=off/预置封闭事件、`compressed` 非法组合 400、`/api/compression` 200/400/501/503。全仓 **55 文件 469 项测试**、三包 typecheck、ESLint、前端构建全绿。
- 武汉实测（本机真实派生数据）：car 532,029 节点/986,418 有向边 → 78,955/187,784（节点 **85.16%**、边 **80.96%**，压缩 5,191 ms）；同一保留节点对 2 km 路径压缩/原图 `nodeIds/edgeIds/coordinates` 逐位一致（212.93239581397935 s vs …933 s），6 km 路径同样一致；walk 五路口禁转闭环 451.42 m → 491.75 m（压缩/原图一致）→ 清空恢复，版本 +1 与重建 5,874 ms；`hour=8.5` 时间从 212.93 s → 365.87 s 且 `congestion=off` 精确回基线；可达性 5/15/30 分钟为 5,117/116,265/273,652 节点，15 分钟高峰期收缩到 25,932 节点。新增 `docs/作业三验收清单.md`。
- 真实数据已知问题：`data/derived/wuhan-turns.sqlite` 的 car 数据集存在 `missing-segment`（ordinal 49），服务按设计拒绝覆盖（409），car 禁转写入演示改用 walk；该文件为 gitignore 派生生成物，重建派生数据即可恢复。端到端路径耗时被 O(V) 坐标吸附主导（约 0.18 s/请求），压缩搜索收益在 API 层被掩盖，搜索内核公平基准 6.25×（B）。

### Added(D 作业三交付:拥堵/事件时间槽权重 + 等时圈可达性,issue #65)

- `server/src/weights/traffic.ts`(新增):确定性时间槽拥堵模型——30 分钟槽(可配),槽系数=锚点日曲线在槽中点的线性插值 × 等级敏感度,槽内恒定保证"同输入同结果";路段级事件(closure 封闭 → 不可通行 / incident 降速乘子连乘,activeHours 控生效窗口)。合成顺序钉死:有效速度 = 基础速度 ÷ 拥堵系数 × 事件乘子;拥堵/降速只作用 time 口径,封闭对 time/distance 均生效。
- `createModeEdgeWeight` 增加可选第 4 参 `TrafficConditions`,缺省与 Sprint 2 逐位一致(零回归);交通参数解析 `parseTrafficParams` 与既有 `parseWeightProfileParams` 同在 routes.ts 收口,`/api/path` 与 `/api/stats` 共用。`/api/stats` 传 `hour` 后时间口径随时间槽变化、里程口径不变,事件不计入统计(统计描述路网固有属性)。
- `server/src/weights/accessibility.ts`(新增):等时圈可达性——限界 Dijkstra(预算早停,与 B 的全路径搜索职责分离),时间权重与 /api/path 同源;口径:按边统计里程、两端均可达才计入(way 横跨边界会高估)。新端点 `GET /api/accessibility`(随 registerWeightRoutes 注册,A 无需额外接线),400/404 语义明确,结果按参数缓存。
- 新端点 `GET /api/weights/traffic` 下发默认拥堵曲线/敏感度/预置事件,供前端面板与 E 的时间轴动画(issue #66)对齐。
- 前端:权重面板新增"时段模拟"区(0–24h 滑杆 + 拥堵/事件开关,onChange 增量第二参数);统计面板新增可达性卡片(起点/预算/模态 + KPI + 分等级可达里程条形图,接口未就绪显示占位态);demo 页端到端接线。
- shared/ 契约字段草案(AccessibilityReport 等)已提交 A 冻结(见 docs/plans/d-sprint3-weights-stats.md §2.3),冻结前类型留在 D 模块;武汉实测数值待 A/C 在有 data/wuhan.json 的机器回填(命令已给)。全仓 53 文件 450 项测试、三包 typecheck、ESLint、改动文件 Prettier 全绿;只改 D 目录。

### Added(作业三 · B 度-2 节点压缩 + 压缩图/原图双向映射,issue #64)

- 新增 `server/src/graph/compression.ts`:`compressTopology` 度-2 节点压缩(连续直行路段合并为压缩边)。判定口径按**去重后的邻居数** `|{w | 存在边 v→w 或 w→v }| == 2`(不得用有向度),保留集五类——语义保留节点(禁转 via/换乘端点,由 `protectedNodes` 传入)、属性变化点(`wayBoundary.hasBoundary`)、方向模式变化点(非「干净直通」)、链端点(邻居数≠2)、纯环(整体保留)。压缩边记录 `originalEdgeIds` + 起止原图节点 + Σ 原边 Haversine 长度;压缩图满足 `ReadonlyAdjacency`,可直接供禁转/多模态寻路。
- `CompressedGraph.expandEdgeIds` / `expandPath` 实现压缩路径→原图边/节点序列的逐边还原;`compressEdgeWeight` 按「逐原边求权再求和」构造压缩边权(时间口径不先平均速度再乘总长)。
- 新增 10 项单元测试(直行链、双向路中间点、保留集各场景、路径还原一致、权重累计);graph 模块 47 项测试、server typecheck、ESLint 全绿。
- 武汉实测(car 模态):532,029 节点 / 986,418 有向边 → 78,780 节点 / 187,570 有向边,节点压缩比 **85.2%**、边压缩比 **81.0%**(压缩耗时约 7.3 s);公平口径(两边均预计算边长)下随机保留节点对查询提速 **6.25×**。实现说明见 `docs/plans/b-sprint3-compression.md`。

### Documentation(C 对接B压缩结果，issue #71，2026-11-26)

- 对比报告补入B的car压缩规模和20组保留节点查询结果，区分报告数据、代码核对和未完成的A端到端接线；注明禁转原边映射、换乘未纳入本轮实测及任意起终点语义限制。未重复性能实验。

### Documentation(C 作业三对比报告准备，2026-11-21)

- 整理压缩效果对比报告的拓扑口径、已交付输入证据及待B提供的数据；所有压缩规模和耗时明确标待补，不新增重复实验或宣称验收完成。
- 更新C交接说明，记录PR #68已由A批准并合入main。

### Added(作业三看板就位与 C 压缩输入合入,issue #63/#64/#65/#66/#69,PR #68)

- PR #68 由 A 评审通过并合入 main(`556c274`):C 的作业三压缩输入接口——`CompressionWayIndex`(道路属性只读查询与属性边界比较)、`collectCompressionProtectedNodes`(禁转/换乘语义保留集合并)、`PersistentTurnService.getCompressionState()`(当前实际禁转 via 节点 + 实例内版本号,成功保存后递增、失败不变,不新增持久化表)。A 本地复核:全仓 411 项测试(51 文件)、shared/server/web 三包 typecheck、全仓 ESLint、前端生产构建全绿。
- 作业三分工确认 issue #63 闭环关闭;#64(B 度-2 压缩 + 原图映射还原 + 对比报告)、#65(D 拥堵系数/事件影响 + 可达性分析)、#66(E 按车速/拥堵着色 + 权重时间变化动画)分别指派 B/D/E,并由 A 在各单留言钉死输入接口、判定口径、验收物与边界;新开 #69 跟踪 A 侧自有交付(`shared/` 契约冻结、压缩图运行时接线、验收清单)。四个作业三 issue 均挂 M3 里程碑。

### Added(C 作业三压缩输入，issue #63/#64，已合入 main)

- topology公开CompressionWayIndex道路等级/限速/方向/权限边界查询，以及collectCompressionProtectedNodes语义保留集合并；不重复构图或实现B的压缩算法。
- PersistentTurnService公开getCompressionState，返回当前禁转via节点和实例内版本号；成功保存后递增，失败不变，不新增SQLite表。A/B的压缩缓存须绑定运行时实例后按版本失效。
- 新增相关测试与C交接说明，网页接线和最终压缩对比报告待A/B后续交付。

### Added(作业三分工与交付口径,issue #63)

- 新增 `docs/plans/a-sprint3-division.md`:对照任务书 G2 第 3 次作业(5 项任务内容 / 4 项产出物 / 5 项评分维度)逐条盘点现状,确认 C 提的 4 项交付**全部保留、边界不变**,并钉死三处关键口径——**度-2 按去重后的邻居数判定**(`|{w | 存在边 v→w 或 w→v }| == 2`,不得直接用有向度:双向道路中间点有向度=4 但邻居数=2)、**保留集五类**(禁转 via 节点 / 换乘连接涉及的路网节点 / 属性变化点 / 方向模式变化点 / 模态准入边界点)、**禁转编辑后压缩图按 `(mode, 禁转表版本号)` 惰性重建**(不新增持久化表、不做常驻全量缓存)。
- 按任务书拆出三个缺口单:#64(B 度-2 压缩 + 压缩图/原图双向映射 + 对比报告,25% 评分项)、#65(D 拥堵系数与事件影响 + 可达性分析)、#66(E 按车速/拥堵着色 + 权重时间变化动画);issue #63 已由 A 回复确认分工。

### Fixed(Sprint 2 · B/A 降低禁转路径搜索内存)

- 新增 `server/src/graph/adjacency-view.ts`:`ReadonlyAdjacency` 只读接口与 `createAdjacencyView` 轻量邻接视图——只建出边邻接 + 按边 id 索引,复用传入边对象,不预计算边长/出入度/紧凑坐标/节点下标。
- `dijkstraWithTurnRestrictions` 入参由完整 `Graph` 泛化为 `ReadonlyAdjacency`(`Graph` 结构上满足,既有测试零回归),默认边权改为按坐标现算 Haversine,不再依赖 `Graph.edgeLength` 预计算;`snapToNode` 同步泛化。
- `ModalRuntime.graph` 改用 `createAdjacencyView` 替代 `new Graph(...)`,模态路径不再为每个模态重建完整图(武汉 99 万边量级下显著降低堆占用)。
- 新增 1 项测试(轻量视图与 Graph 的邻接/边查找/禁转搜索一致);全仓 238 项测试、server typecheck、全仓 lint 全绿。
- `ModalLayer.graph` 与 `reconstructSegment` 的图参数由完整 `Graph` 放宽为 `ReadonlyAdjacency`(A 复核 API 侧时发现 B 的泛化只覆盖了 `dijkstraWithTurnRestrictions`,跨模态搜索的层类型仍写死 `Graph`,导致 `server/src/api/multimodal-path.ts` typecheck 报 TS2322)。`Graph` 结构上满足该接口,既有调用与测试零改动;本次重整到最新 main 后,全仓 401 项测试、shared/server/web 三包 typecheck、全仓 lint、前端生产构建全绿。

### Fixed(Sprint 2 · C 减少边对象拷贝,issue #61)

- `IntersectionTurnIndex` 与 `TurnRestrictionTable` 改为复用传入边对象引用,不再各做一份 `{ ...edge }` 拷贝;单模态运行时从「每条边 3 份对象」降到 1 份(武汉 99 万边量级约省 160 MB)。两类的边对象均为只读、从不暴露,「输入边表在索引存续期间不得修改」的约定不变。

### Changed(模态转换点改用 Font Awesome 图标,替代 P/B/M 字母)

- 新增 `web/src/map/transfer-point-icons.ts`:用 Font Awesome Free 的 `faSquareParking` / `faBus` / `faTrainSubway` 生成**内联 SVG**(深色圆角底板 + 金色字形),不引 webfont、不依赖网络。
- 新增 `web/src/map/transfer-point-overlay.ts`:DOM 覆盖层渲染图标,位置随 `map.project()` 同步,**压在路网图层之上**。
- **为什么不用 deck.gl 的 IconLayer**:deck.gl 的图片加载走 @loaders.gl,它把字节装进**无 MIME 类型**的 Blob 再交给 `createImageBitmap`,本机 Chromium 直接抛 "The source image could not be decoded",图标层只剩底板圆圈(实测);MapLibre 的图片层又会被 deck.gl 的路网盖住(overlay 默认 `interleaved=false`)。内联 SVG 完全绕开图片解码管线,任何环境都能显示。
- 显示阈值由 12.5 级提到 **13.5 级**:步行模式有 2930 个转换点,12.5 级时一个视口内挤进上百个图标互相压盖;13.5 级后视口内通常只剩几十个。图标尺寸 15px。
- 新增依赖 `@fortawesome/fontawesome-svg-core` 与 `@fortawesome/free-solid-svg-icons`(web 工作区);图标 artwork 授权为 **CC BY 4.0**,仅用于课程项目的非商业演示。

### Changed(A 接入节点准入过滤,PR #56 的 A 侧集成)

- `server/src/api/modal-runtime.ts`:`ModalRuntimeRegistry` 的**两处构图调用**改为四参数形式,传入 `network.nodeTags`,使 C 的节点准入规则(闸机/护栏/条件准入等)在**网页端真正生效**——此前 CLI 的 `createTurnRuntime` 已过滤,而网页仍用未过滤的图,两端口径不一致。
- `ModalRuntime` 新增 `nodeAccess` 诊断字段;`ModalRuntimeOptions` 新增 `onRuntimeReady` 回调,`server/src/index.ts` 在**某个模态首次构建**时把诊断记进服务日志(不额外构建拓扑,不拖慢启动)。
- **实测(武汉全量,walk 模态)**:排除 1493 个受限节点、5198 条相邻边——`node-access-denied` 717、`node-barrier-permission-unresolved:gate` 512、`node-permit-required` 47(扬波门等)、`lift_gate` 133、`toll_booth` 46,以及条件准入与未知屏障若干;car→walk 跨模态路径与换乘连接表在过滤后**结果不变**(实测两段合计 1050.3 s、换乘罚时 326.5 s,与过滤前一致)。
- 口径提醒:过滤是**保守排除**,不代表这些闸机现实中禁止公众通行;未传标签表时 `checked=false`,不宣称权限已核验。

### Fixed(2026-11-06 · C节点准入，分支待审)

- buildModalTopology可选接收NodeTags，按模式过滤受限/未决节点的相邻段并返回nodeAccess诊断；不跨缺口补边、不改原始数据或剩余edgeId。旧调用兼容但checked=false。
- io/createTurnRuntime接入节点标签；原始扬波门permit片段阻断及SQLite失配保护回归通过。A网页运行时两处构图调用尚需接入，保守屏障策略仍待A评审。
- 全仓399项测试及typecheck/lint/build通过，武汉四模态过滤统计与局限见docs/plans/c-node-access-ready.md。

### Changed(前端圆角统一 + 底图版权标签改白字)

- **圆角尺度全站统一**:新增 `--ui-radius-lg: 8px`(容器/面板/卡片)与 `--ui-radius-sm: 4px`(按钮/输入框/次级控件)两个变量,图表侧的 `--gis-radius` 由 10px 收到 8px;原先混用的三套圆角(容器直角、控件 1–2px、图表卡 8–10px)统一为圆角,涉及 `style.css`(标题栏、右侧分区、状态徽标、地图控件组、加载框、统计卡片)、`map/mode-control.css`、`map/path-selection.css`、`panels/editor/turn-editor.css`、`panels/property/property-panel.css`、`panels/weight/weight-panel.css`、`charts/ui.css`。胶囊徽标(999px)与圆点(50%)保留各自的形状语义。
- **右下角底图版权标签文字改为白色**(`.maplibregl-ctrl-attrib` 及其链接),此前是灰蓝的 `--ui-muted`,在深色底图上几乎看不清。

### Fixed(前端启动竞态与面板遮挡,作业二演示阻塞项)

- **「多模态数据不可用」**:根因是 `npm run dev` 的启动竞态——服务端要载入 38 MB 派生数据并重建拓扑(冷启动约 3–5 s),前端往往先加载完;那几秒内 `/api/network?mode=` 与 `/api/transfer-points?mode=` 全部连接被拒,而 `/api/path` 与 `/api/network` 之外的接口**没有重试**,于是界面永久降级成"多模态数据不可用,已切换到全量基础路网"。修复:新增 `ApiHttpError`(服务端已应答的错误)与 `retryWhenServerNotReady`(只对**网络层**失败重试,服务端已应答的 4xx/5xx 不重试),模态路网/转换点/统计三条链路统一走它。
- **「属性完整性不可用」**:根因**不是**服务端没给数据——`GET /api/stats` 一直带着 `attributeCompleteness`(name 18.77% / maxspeed 0.93% / lanes 7.90% / surface 3.33% / oneway 26.88%),图表其实也画出来了;问题是 `hidden` 属性被组件自身的 `display` 规则压过(类选择器优先级高于浏览器默认的 `[hidden] { display: none }`),「待接入」占位层一直盖在图表上,看起来像统计不可用。修复:`web/src/charts/ui.css` 补 `[hidden] { display: none !important; }`,占位层不再遮挡图表。
- **转向编辑器与 Dijkstra 卡片重叠**:两者原本各自写死 `top`(92px / 312px),选路卡加了跨模态行后更高,转向编辑器一展开就压上去。修复:改为左栏堆叠容器 `.left-stack`(选路卡与转向编辑器常规流纵向排布、容器统一约束高度与滚动),不再依赖硬编码偏移。
- 新增 4 项测试(网络层失败重试后成功、服务端已应答的错误不重试、`ApiHttpError` 语义、重试透传非网络错误),全仓 48 个测试文件、375 项通过。

### Added(Sprint 2 · E 地图点击拾取路口 + A 权重面板接回,issue #43 / #45)

- **地图点击拾取路口**(issue #43 的前端部分):转向限制栏**展开时**才注册地图 click 监听,点击后按当前模态调 `GET /api/intersections/nearest`(命中半径 15 m、缩放级别 ≥ 15 才拾取);命中则自动填充 Node ID、加载该路口的全部转向,并在面板顶部展示最小路口属性(路口 Node、关联道路数、相连 Way、路名);未命中只提示"附近没有可编辑路口",**不伪造 Node ID**、也不动当前已加载的路口;收起时移除监听(道路属性卡行为完全不变),切换交通模态时清空已选路口。地图事件源用面板内定义的最小接口 `MapLibreLike`,不 import maplibre-gl 运行时。
- **权重配置面板接回主界面**(issue #45):右侧栏新增可折叠分区「权重配置」,与「路网与拓扑」并列;按 issue 的职责划分**移除面板里的优化目标选择**——「最快时间 / 最短距离」只留在起终点选路卡一处,避免两个入口改同一个值。面板的速度系数与等级限速覆盖通过 `/api/path` 与 `/api/stats` **同一套参数**(`speedFactor` / `speedKmh=等级:限速,…`)生效,故调整后统计与路径按新配置重算;服务端抽出 `parseWeightProfileParams` 供两条链路共用,避免解析逻辑各写一份。
- 新增 9 项前端测试(拾取的注册/移除、命中填充、未命中不伪造、缩放阈值、切模态清空、路口属性展示、权重参数下发),全仓 48 个测试文件、371 项通过。

### Added(Sprint 2 · 跨模态路径,issue #34)

- **B 的跨模态搜索算法** `server/src/graph/multimodal-dijkstra.ts`:层内沿用 `(节点, 入边)` 边扩展状态空间(禁转在跨模态路径里同样生效),层间用**动态规划**推进(第 i 层算出到每个候选换乘点的最小代价,再作为下一层的多源),因此存在多个候选换乘点时取全局最优而非"遇到第一个就换";支持多源与早停,回溯保证路径代价与 dist 自洽;新增 10 项单测(含 DP 最优性、禁转绕行、罚时口径)。
- **A 的换乘连接表** `server/src/api/transfer-links.ts`:把模态转换点落成"模态 A 节点 ↔ 模态 B 节点"的连接——用 C 的 `matchTransferConnections` 按模态匹配(步行半径 200 m,其余 100 m),接驳距离超限不连边,way 型设施缺出入口证据一律不连;连接保留**证据类型**(`shared-osm-node` 精确同节点 / `nearby-candidate` 近邻近似),换乘罚时 = 接驳步行时间 + 等待时间(C 的 `computeTransferPenalty` + D 的 `transferPenaltySeconds`)。
- **跨模态路径接口** `GET /api/path?modes=car,walk`:`modes` 为逗号分隔的**有序**模态序列(至少两个),与单模态的 `mode` 互斥(混用 400);响应按冻结契约给出 `segments` 分段(段间以 `TransferPoint.id` 相接),跨模态时顶层 `edgeIds` 留空(边 id 只在所属模态内有效);新增 `PathResponse.transferPenaltySeconds` 单独下发换乘罚时(按契约不计入 `distance`)。实现见 `server/src/api/multimodal-path.ts`。
- **实测(武汉全量)**:2930 个转换点可建立 **2447 条**换乘连接(452 条精确同节点 / 1995 条近邻近似),模态对覆盖 bus↔walk 1103/1092、car↔walk 90/88、bike↔walk 37/37,最大接驳距离 190.8 m;真实场景跑通「驾车 5.5 km → 停车场换乘(罚时 326 s)→ 步行 774 m 到江汉路」与「公交 5.5 km → 公交站换乘 → 步行 68 m 到武胜路地铁站」。口径、阈值与已知边界见 `docs/多模态路网设计.md`。

### Changed(Sprint 2 · A 接线模态权重与属性完整率,issue #47 / #23)

- **`/api/path` 的 mode 分支改用模态权重**(issue #47):显式给 `mode` 时走 `createModeEdgeWeight`,时间口径按该模态的速度表换算(步行 4 km/h,不再是汽车 fallback 30 km/h),distance 口径与模态无关(两模态共用同一 Haversine 里程);**缺省(不带 mode)仍走基础图 + 汽车限速表,行为与作业一完全一致**。
- **`/api/stats` 启用属性完整率**(issue #23):`registerWeightRoutes` 的 network 入参补 `ways: topology.ways`(**全量 69,382 条 way**,不按参与构边的 way 过滤,与拓扑验证报告口径一致)。
- **契约收紧(A 决策,兑现 issue #23 的承诺)**:`NetworkStats.attributeCompleteness` 由可选改为**必填**,`StatsInput.ways` 同步改为必填。理由:服务端已恒定提供该统计,再保留"缺省=服务端尚未提供"的状态只会让前端长期挂着待接入分支,并留下"以 0 冒充完整率"的口子。配套改动:`web/src/panels/stats/sample.ts` 示例数据补齐该字段;`stats-panel.ts` 保留运行期兜底(旧服务端缺字段时显示占位),类型上以 `AttributeCompletenessReport | undefined` 局部变量承接。
- 新增 4 项测试:显式 mode 的时间口径按模态差异(步行 > 汽车 5 倍)、distance 口径两模态一致、缺省 mode 与 car 模态时间一致、`/api/stats` 下发属性完整率。全仓 320 项通过,三包 typecheck 与全仓 ESLint 全绿。

### Added(Sprint 2 · D 属性完整率与多模态权重,issue #23 / #47)

- `server/src/weights/stats.ts`:`StatsInput` 新增可选 `ways`(way 标签表,`StatWay = { highway, tags }`,与 `TopologyResult.ways` 的 `WayProperties` 结构兼容);新增 `computeAttributeCompleteness`,按 issue #23 冻结口径**按 way 统计** name/maxspeed/lanes/surface/oneway 的 filled/total/ratio(0–1),只计原始标注、不把按等级推断的限速算进 filled;空串/纯空白视为未填写,空表返回 total=0 不除零。`computeNetworkStats` 在提供 ways 时填充 `attributeCompleteness`,未提供时保持缺省(契约语义:服务端尚未提供该统计)。
- `web/src/panels/stats/`:新增「属性完整性」横向条形图(0–100%);字段缺省时显示「待接入」占位覆盖层,不以 0% 冒充完整率。
- 新增 `server/src/weights/mode-weight.ts`(Sprint 2 多模态权重):`createModeEdgeWeight(context, mode, profile)` 模态边权——car 委托既有 `createEdgeWeight`(零行为变化),walk/bike/bus 用模态速度表;time 口径按模态换算(修复 `/api/path?mode=walk` 用汽车 fallback 30 km/h 算步行时间的口径失真),distance 口径与模态无关(跨模态共用同一 Haversine 里程);`effectiveModeSpeedKmh` 与汽车模型保持同一覆盖合成顺序;`transferPenaltySeconds` 换乘罚时为**占位值**(地铁 5 分/公交 3 分/停车 5 分),标定依赖 issue #34 的核验换乘连接。设计说明与占位值声明见 `docs/plans/d-sprint2-weights-stats.md`。
- 新增 22 项测试(模态速度表、时间换算、覆盖合成顺序、car 模型逐边一致、罚时正有限、完整率口径与缺省语义),全仓 289 项通过;三包 typecheck、全仓 ESLint、Prettier 全绿。
- 评审 PR #41(E 改动 D 目录 3 个展示文件)并批准:占比环形图与总通行时间 KPI 的删除不影响作业三数据能力,契约字段保留;`/api/path` 模态权重注入与统计 ways 接线请 A 处理(issue #47)。

### Added(Sprint 2 · A 路口就近查询,issue #43)

- 契约冻结:`NearestIntersectionResponse` 进入 `shared/src/index.ts`,含 `nodeId`、`position`、`distanceMeters`、`degree`、`connectedWayIds`、`roadNames` 六个字段。
- 新增 `GET /api/intersections/nearest?lon=&lat=&mode=&maxDistanceM=`:把点击经纬度映射为可编辑路口。**路口判定口径**(服务端负责,前端不得自行推断):只在当前模态拓扑中判定、邻接节点数 >= 3(排除 degree=2 的道路折点与中间节点、悬挂端点与孤立节点)、按球面距离(haversine)计算、**超出阈值一律 404 而不返回"最近但很远"的节点**。
- 邻接节点数按**去重后的邻接节点**统计而非按边数统计——一条双向道路在路口贡献入边与出边两条边但只有一个邻接节点,用边数会把两臂路口误判成交叉路口。
- 新增 `server/src/api/intersection-index.ts`:经纬度网格索引把候选集缩小到点击位置附近(模态拓扑有 62.8 万节点,线性扫描不可接受)。索引挂在 `ModalRuntime` 上惰性构建,与既有的 graph / wayHighway 惰性策略一致。
- 错误映射:非法 mode / 非法经纬度 / 非法半径返回 400,派生数据不可用返回 503,阈值内无路口返回 404。
- 前端 `api-client` 新增 `fetchNearestIntersection`:阈值内无路口返回 `null`(点到了普通道路是正常结果,不是接口故障),接口故障才抛错。
- **真实数据验证**(武汉五路口 1881981626):命中 `degree=5`、相连 3 条 Way、真实路名「胜利街 / 一元路」;用返回的 nodeId 查转向得到 12 个转向动作且位置一致;道路中段点击返回 404;连续 20 次查询均值 0.7 ms。

### Added(Sprint 2 · A 前端接入模态,禁转端到端影响路径,issue #38)

- `web/src/api-client.ts` 的 `fetchPath` 新增可选 `mode` 参数,缺省不下发(服务端走基础图、不施加禁转,与作业一一致),显式给模态时随查询下发,供服务端按该模态的禁转表判定转向。
- `web/src/map/path-selection.ts` 新增 `getMode` 选项,路径按**当前显示的交通模态**请求;`'all'`(全量基础路网)不下发 mode,选定具体模态时下发该模态。状态栏标注模态,便于确认路径是在哪套路网与禁转规则下算出的。
- `web/src/panels/editor/turn-editor.ts` 新增 `onRestrictionsSaved` 回调,与既有 `onRestrictionChange` 区分开:后者在勾选预览等每次变动时触发(此时禁转尚未落盘),只有前者表示服务端禁转表已更新,此时重算路径才能得到真正绕开禁转的结果。
- 新增 `web/src/map/path-mode.ts`(显示模态 → 请求 mode 的纯映射)与两项测试文件,覆盖 mode 缺省不下发、指定模态下发、全量与未就绪态的处理。
- **真实数据验证**:武汉五路口(节点 1881981626)实测——禁掉路径正在使用的直行边对后,`/api/path?mode=car` 路径由 500.18 m / 7 节点变为 751.07 m / 23 节点(被迫绕行),清空禁转后恢复 500.18 m,与初始完全一致。证明"编辑器保存禁转 → 服务端落盘 → 路径立即绕行"闭环成立且无内存分叉。

### Added(2026-11-05 · C给B的接驳表)

- topology公开buildTransferAttachments与相关类型，返回逐模式可用性、节点、实际接驳路径长度、入出方向和核验记录；未经核验、超距/失配/无入口证据均不可用。
- computeTransferPenalty显式接收步行距离、速度和等待秒数，不混入距离。同步main 5c0d194的REST及PathSegment约定；259项测试、完整typecheck/lint/build通过。真实停车楼入口核验仍待完成，#34不关闭。

### Added(Sprint 2 · 接驳证据，feature/transfer-attachments 未合并)

- 补识别地铁出入口subway_entrance，武汉标记由2596增至2930，仍属walk，旧派生文件须重建。
- 公开逐模式的共享节点/近邻候选匹配及原way入口证据核查，报告距离、并列、权限、屏障和失配，不自动生成转换边。
- 武汉35节点/5条way固定片段验证car/walk分段有向可达与断路负例，停车共享边界仍需核验，未完成跨模态搜索。
- 清理OSM导入重复条件判断并补foot回归，修正近等距歧义对遍历顺序的依赖；232项测试、全仓typecheck/lint及生产构建通过，交接和限制见docs/plans/c-transfer-connections.md。

### Added(Sprint 2 · A /api/path 接入禁转判定,issue #38)

- `/api/path` 新增 `mode` 查询参数(car / walk / bike / bus):缺省仍走基础图(无禁转,与作业一一致);显式给 `mode` 时走该模态子图,注入 `PersistentTurnService.isForbidden` 作为禁转谓词并用 `dijkstraWithTurnRestrictions` 计算——禁转边对与边 ID 只在所属模态内有效,故必须用同一模态的图 + 禁转服务。
- `ModalRuntime` 由接口改为类,新增**惰性** `graph` / `wayHighway` getter:图仅在路径查询首次访问时构建(62.8 万节点 / ~100 万边),转向读写只依赖拓扑与禁转服务,不白白承担构造成本。
- 新增 3 项测试:`/api/path?mode=car` 禁左转后绕行且代价变长、非法 mode 返回 400、显式 mode 但未启用多模态返回 501。
- 全仓 237 项测试通过;server typecheck 与全仓 lint 全绿。

### Added(Sprint 2 · B 转向限制搜索,issue #28)

- 新增 `server/src/graph/turn-restricted-dijkstra.ts`:`TurnRestrictionPredicate`(只读判定 `(via, from, to) => boolean`)与 `dijkstraWithTurnRestrictions`,实现立项文档 §3.3.2 的边扩展状态空间 `(node, inEdge)`——入边唯一确定当前节点,松弛出边前查一次禁转表,不预建展开图。
- `dijkstraWithTurnRestrictions` 为独立入口,不改变现有 `dijkstra` 的签名与行为;未提供谓词时等价于“全部允许”。谓词形态与 C 的 `TurnRestrictionTable.isForbidden` / A 的 `PersistentTurnService.isForbidden` 一致,graph 不依赖 topology/io 具体类型;作业四 A* 复用同一谓词。
- `Graph` 新增只读访问器 `edge(id)`,供边扩展状态按边 id O(1) 取边,避免逐次查询重建全图边映射,保证 62.8 万节点 / 119 万有向边规模性能不退化。
- 新增 6 项测试:空限制与普通 dijkstra 一致、禁左转生效且同路口其他转向不受影响、同一路口不同入边禁转互不影响(节点级标签做不到的关键用例)、禁转使路径改道且代价变长、不可达约定,以及武汉五路口固定夹具(禁左转后绕行、中心节点访问两次证明未错误剪枝)。
- 全仓 234 项测试通过;server typecheck 与全仓 lint 全绿。设计说明见 `docs/plans/b-sprint2-turn-restricted-dijkstra.md`。

### Added(Sprint 2 · E 多模态切换与转换点展示)

- 新增左下角交通模式控制条,可在全量、汽车、步行、骑行、公交之间切换;“全量”用于退出模态过滤并恢复基础路网。首次进入模式和每次切换均显示加载状态,请求失败时保留已有路网并显示错误。
- 切换模式时并行请求 `GET /api/network?mode=` 与 `GET /api/transfer-points?mode=`,重建路网图层和转换点图层,同时清除旧路径、退出选点并隐藏道路属性卡。
- 新增地铁站 `M`、公交站 `B`、停车场 `P` 标记;城市级缩放只显示低透明度小点,放大到 12.5 级后才显示字母,避免大量站点遮挡路网。转换点图层不可拾取,不干扰道路属性交互。
- 使用请求 token 丢弃快速切换产生的过期响应;多模态派生数据未准备时降级显示全量基础路网,不把基础图冒充当前模态。
- 明确标注路径与统计暂按全量基础路网口径,待 `/api/path` 支持 `mode` 后再接入模态路径。
- 新增模式顺序、中文名称、转换点字母映射与缩放阈值测试。

### Added(Sprint 2 · E 转向限制编辑器)

- 新增默认收起的路口转向限制面板,按当前交通模式读取 `/api/intersections/:nodeId/turns`;支持 Node ID 输入和武汉五路口样例 `1881981626`。
- 面板列出路口全部转向动作,显示普通左右直掉头、模糊转向偏角、入口/出口道路、OSM/手动来源和禁转勾选状态。
- 面板下移与 Dijkstra 卡拉开距离,并新增“清空选择”按钮:一次取消当前路口全部勾选,保存后整体清除禁转。
- 保存时按整路口覆盖语义提交 `PUT /api/intersections/:nodeId/turns`,覆盖 OSM 与手动规则;处理保存中、接口错误和 409 禁转快照失配,失败时保留原状态。
- 加载路口后自动将地图聚焦到该位置,以金色环标出当前路口;禁转动作在路口附近绘制红色示意弧线并显示“禁 N”数量,勾选时即时预览,保存失败恢复已保存状态。当前冻结契约不提供入口/出口精确几何,弧线只作状态提示,不作为精确车道几何。
- 地图点击取得最近 `nodeId` 仍缺接口,本版不把 Node ID 输入冒充“地图点击路口”;待 A 提供最近路口查询后再补齐。
- 新增转向文字、边对集合和示意弧线测试;全仓 236 项测试通过。

### Added(Sprint 2 · E 道路属性面板接线与界面对齐)

- 主界面接入已有 `createPropertyPanel()` 组件,删除旧 MapLibre `Popup`、HTML 字符串拼装与手工转义逻辑;点击道路后在鼠标附近悬浮展示完整名称、Way ID、等级和全部 OSM 标签,并自动避开视口边缘。
- 属性悬浮卡进一步收窄,移除与标题旁等级标识重复的“类型”字段;道路等级改为道路名右侧纯文字,“道路属性”转为卡片右下角低对比灰色标识。
- 属性卡在点击空白地图、按 `Esc` 或地图开始移动时收起;进入起终点选点时也会主动收起,保持两种交互互斥。
- 删除主界面的“权重配置”分区及其全局速度、等级限速表、总通行时间预估;将“最快时间 / 最短距离”移入左侧起终点选路卡,未启用选路时显示为不可用,切换目标后自动重算当前路径。
- 右侧统计区更名为“路网与拓扑”,移除实时接口徽标、等级里程占比图和总通行时间 KPI;网络规模与拓扑指标分别使用“路网规模”“拓扑指标”标题并按单行五列排版,等级里程分布和边长分布移至底部上下排列,图表统一使用金色。
- 统计侧栏收窄并默认收起;收起后只保留右侧 300px 标题条,其余区域启用鼠标穿透,不再遮挡地图点击、悬停和起终点选点。
- 统计图去掉多余坐标轴数字与嵌套卡片边框,改用细金色数据条、背景刻度和统一点状标题;起终点选路卡增加金色“Dijkstra最短路径”标题。
- 统一主界面、统计分区、属性卡、起终点选路控件和 MapLibre 导航控件的深色透明毛玻璃视觉:主要容器改为低存在感描边与直角布局,统计卡片使用统一金色,并补充窄屏布局。

### Added(2026-11-05 · C给B的接驳表)

- topology公开buildTransferAttachments与相关类型，返回逐模式可用性、节点、实际接驳路径长度、入出方向和核验记录；未经核验、超距/失配/无入口证据均不可用。
- computeTransferPenalty显式接收步行距离、速度和等待秒数，不混入距离。同步main 5c0d194的REST及PathSegment约定；259项测试、完整typecheck/lint/build通过。真实停车楼入口核验仍待完成，#34不关闭。

### Added(Sprint 2 · 接驳证据，feature/transfer-attachments 未合并)

- 补识别地铁出入口subway_entrance，武汉标记由2596增至2930，仍属walk，旧派生文件须重建。
- 公开逐模式的共享节点/近邻候选匹配及原way入口证据核查，报告距离、并列、权限、屏障和失配，不自动生成转换边。
- 武汉35节点/5条way固定片段验证car/walk分段有向可达与断路负例，停车共享边界仍需核验，未完成跨模态搜索。
- 清理OSM导入重复条件判断并补foot回归，修正近等距歧义对遍历顺序的依赖；232项测试、全仓typecheck/lint及生产构建通过，交接和限制见docs/plans/c-transfer-connections.md。

### Added(Sprint 2 · A /api/path 接入禁转判定,issue #38)

- `/api/path` 新增 `mode` 查询参数(car / walk / bike / bus):缺省仍走基础图(无禁转,与作业一一致);显式给 `mode` 时走该模态子图,注入 `PersistentTurnService.isForbidden` 作为禁转谓词并用 `dijkstraWithTurnRestrictions` 计算——禁转边对与边 ID 只在所属模态内有效,故必须用同一模态的图 + 禁转服务。
- `ModalRuntime` 由接口改为类,新增**惰性** `graph` / `wayHighway` getter:图仅在路径查询首次访问时构建(62.8 万节点 / ~100 万边),转向读写只依赖拓扑与禁转服务,不白白承担构造成本。
- 新增 3 项测试:`/api/path?mode=car` 禁左转后绕行且代价变长、非法 mode 返回 400、显式 mode 但未启用多模态返回 501。
- 全仓 237 项测试通过;server typecheck 与全仓 lint 全绿。

### Added(Sprint 2 · B 转向限制搜索,issue #28)

- 新增 `server/src/graph/turn-restricted-dijkstra.ts`:`TurnRestrictionPredicate`(只读判定 `(via, from, to) => boolean`)与 `dijkstraWithTurnRestrictions`,实现立项文档 §3.3.2 的边扩展状态空间 `(node, inEdge)`——入边唯一确定当前节点,松弛出边前查一次禁转表,不预建展开图。
- `dijkstraWithTurnRestrictions` 为独立入口,不改变现有 `dijkstra` 的签名与行为;未提供谓词时等价于“全部允许”。谓词形态与 C 的 `TurnRestrictionTable.isForbidden` / A 的 `PersistentTurnService.isForbidden` 一致,graph 不依赖 topology/io 具体类型;作业四 A* 复用同一谓词。
- `Graph` 新增只读访问器 `edge(id)`,供边扩展状态按边 id O(1) 取边,避免逐次查询重建全图边映射,保证 62.8 万节点 / 119 万有向边规模性能不退化。
- 新增 6 项测试:空限制与普通 dijkstra 一致、禁左转生效且同路口其他转向不受影响、同一路口不同入边禁转互不影响(节点级标签做不到的关键用例)、禁转使路径改道且代价变长、不可达约定,以及武汉五路口固定夹具(禁左转后绕行、中心节点访问两次证明未错误剪枝)。
- 全仓 234 项测试通过;server typecheck 与全仓 lint 全绿。设计说明见 `docs/plans/b-sprint2-turn-restricted-dijkstra.md`。

### Added(Sprint 2 · A 跨模态路径契约冻结,issue #34)

- 契约冻结:`PathSegment` 进入 `shared/src/index.ts`,`PathResult` 增加**可选**字段 `segments?: PathSegment[]`(非破坏性扩展,单模态路径缺省)。跨模态路径由若干段组成,段间以转换点 id 相接;段内边 id 只在所属模态内有效,`distance` 为各段距离之和(换乘惩罚属时间/成本口径,不计入距离)。A 决策与理由见 `docs/多模态路网设计.md`。
- A 决策:作业二不做公交线路级建模——bus 仅表示「公交通行道路」(`motorRoads + busway`),不含线路、站序、班次与停站规则;答辩口径已写入设计文档。

### Added(Sprint 2 · A 作业二 REST 挂载与派生数据重建)

- 挂载作业二四个接口(issue #33):`GET /api/network?mode=car|walk|bike|bus`、`GET /api/transfer-points?mode=`、`GET/PUT /api/intersections/:nodeId/turns?mode=`;`/api/network` 不带 mode 时行为与作业一完全一致。
- 新增 `server/src/api/modal-runtime.ts`:多模态运行时按需构建(方案 A 懒加载 + LRU 容量 1),道路 GeoJSON 序列化结果单独缓存;四模态完整运行时实测约 2.5 GB 堆,故否决启动构建全部四份的方案 B,实测数据与决策见 `docs/多模态路网设计.md`。
- 新增 `server/src/api/index.ts` 作为 api 模块跨目录公开入口,暴露进程内唯一的多模态运行时注册表:B 的禁转感知搜索(#28)必须与 REST 层共用同一份禁转服务,否则编辑器保存的禁转不会立即影响路径结果。
- 异常映射不留裸 500:400(非法 mode/nodeId/请求体/边对)、404(路口不存在)、409(禁转快照恢复失配,带 `restoreIssues`)、422(转向几何无法判定)、503(派生数据缺 Sprint2 字段);错误响应统一为 `{ error: { message } }`,未知路由同样使用该形状。
- `web/src/api-client.ts` 补齐前端封装:`fetchNetworkByMode`、`fetchTransferPoints`、`fetchIntersectionTurns`、`setIntersectionTurns`(区分「恢复失配」与一般失败)。
- 重建 Sprint2 派生数据(`npm run prepare:data`):nodeTags 6,995 条 / relations 353 条 / transferPoints 2,596 个,旧派生文件会触发 503 降级而非报错;禁转快照落 `data/derived/wuhan-turns.sqlite`,实测 PUT 后重启服务端仍能从磁盘恢复。
- Node 基线决策:`node:sqlite` 自 22.13.0 起不再需要 `--experimental-sqlite`,`engines.node` 收紧为 `>=22.13.0`,启动命令不加标志,保留上游实验性告警。
- 新增根配置 `.prettierrc`(单引号、分号、2 空格、行宽 100),使 `npm run format` 与 CLAUDE.md 的样式约定一致——此前仓库无 Prettier 配置,直接运行格式化会把全仓改成双引号、80 列,产生与功能无关的巨大 diff。
- 新增 16 项测试(模态过滤、转向读写、错误映射、LRU 缓存),全仓 228 项通过;typecheck / lint 全绿。交接说明见 `docs/plans/a-sprint2-rest-handoff.md`。

### Fixed(Sprint 2 · 数据缺口与 SQLite 可交接入口)

- 预处理保留道路节点标签、转换点提取结果与restriction/public_transport/route关系，loader提供扩展数据及旧文件警告；运行时拒绝缺少Sprint2数据的旧派生文件。
- OSM via-node禁转关系解析为source=osm边对，only_*展开为其他出口禁转，保留relation溯源及不完整/失配诊断，不伪造102条全部可用。
- 结构属性疑点进入createTopologyReport，检查内部共享节点而不自动断边；武汉当前规则识别26个疑点，非截图“5个”的直接复现。
- 新增PersistentTurnService/createTurnRuntime，提供启动恢复、来源标记、磁盘优先事务更新与显式清空持久化；恢复失配时禁止覆盖旧快照。
- 全仓212项测试通过；武汉汽车模式SQLite保存/重建运行时恢复通过。脚本改动需A评审，尚未注册REST或修改B/E。

### Added(Sprint 2 · C 基础模块，待评审与集成)

- 禁转稀疏表、路口入出边索引、球面偏角与全部转向动作枚举，以及普通禁转类型和按入口的 only_straight_on 语义归并。
- 手动禁转 SQLite 快照：使用有向道路段及几何匹配恢复当前 edgeId，事务保存，失配明确诊断。
- 四模态独立准入与方向构边、排除记录；原始道路标签保持不变，默认矩阵待 A/B 评审。
- 从武汉原始 node/way 提取转换点标记与模式查询，记录来源及代表点方法；尚未建立真实出入口/换乘连接。
- 武汉五分支小型固定夹具、60 项新增测试、设计与交接文档。尚未注册 API、导入 OSM 禁转或完成 B/E 联调，不代表 Issue #27 已全部完成。

### Added(Sprint 2 前置 · A 契约冻结与流程处理)

- 契约冻结(issue #23):`AttributeCompleteness` 与 `AttributeCompletenessReport` 进入 `shared/src/index.ts`;`NetworkStats.attributeCompleteness` 为可选字段,缺省表示服务端尚未提供该统计(前端不得以 0 冒充完整率),D 实现后由 A 评审收紧为必填。口径为按 way 统计,而非逐条有向边。
- 契约冻结(issue #24,作业二转向限制与多模态):`TravelMode`、`TurnRestrictionType`、`TurnKind`、`TurnRestriction`、`TurnAction`、`IntersectionTurns`、`SetIntersectionTurnsRequest`、`SetIntersectionTurnsResponse`、`TransferPoint` 进入 `shared/src/index.ts`。转向限制按边对存储与判定,`type` 由服务端按几何方位角判定;`turnKind` 与 `angleDelta` 仅供展示;模态接口复用 `RoadFeatureCollection` 与 `TransferPoint[]`。
- 新增 `.github/` 治理文件:`CODEOWNERS`(把立项文档 §4.1 的目录所有权映射为 GitHub owner 审批)、`workflows/ci.yml`(typecheck / ESLint / Vitest / 前端构建)、`pull_request_template.md`(强制填写关联 issue、改动目录、是否涉及契约变更)。
- `main` 的 ruleset「Restrict mian」开启 `require_code_owner_review` 与必需状态检查 `check`:改动他人目录的 PR 需该 owner 批准且 CI 通过;禁止直推与强推的规则沿用原有配置。
- 合并 PR #19(道路属性面板组件)、#20(`/api/path` 与 `PathResponse` 契约)、#21(起终点选路 UI)、#22(Sprint 1 拓扑验证报告与 E 前端设计说明);#19 与 main 的 `docs/CHANGELOG.md` 冲突由 A 解决,双方条目均保留。
- issue 流转:关闭 #18(VIS-3,已由 PR #20/#21 闭环)与 #24(接口形状已冻结,实现拆为 #27/#28/#29);#23 属性完整率契约冻结后交 D 实现,保持 open。
- 同步区(`AGENTS.md` / `CLAUDE.md`)补充作业二契约说明与当前已注册端点清单。

### Added(Sprint 1 · A 集成)

- 契约冻结(issue #10):`WeightProfile`、`HighwayStat`、`LengthBucket`、`TopologyMetrics`、`TopologyMetricsSourceTag`、`NetworkStats`、`WeightProfileResponse` 进入 `shared/src/index.ts`;服务端 `weights` 改为从 shared 导入并只做 re-export,删除前端临时镜像 `web/src/charts/contract.ts`,前端统一经 `web/src/charts/index.ts` 引用同一份契约,前后端不再各自定义。
- 服务端启动组装(issue #9/#11/#12):`server/src/io/loader.ts` 暴露原始 `ways` 并移除预构无向边;启动时执行 `buildTopology → new Graph → computeTopologyStats`,再注册 `registerWeightRoutes`。`/api/health` 与 WS 的 `edgeCount` 改为有向边口径,`wayCount` 取保留道路数;`wayId → highway` 使用 C 确认的权威来源 `TopologyResult.ways`,统计边集为 `topology.edges`,启动日志输出拓扑 issue、方向排除数与缺失映射诊断。统计中的 `topology` 不再为占位,null 仅表示图引擎未接入。
- `/api/stats` 性能:`StatsInput` 新增可选 `edgeLength` 注入,服务端使用 `Graph.edgeLength`,使统计里程与路径权重同源;统计按归一化配置缓存(上限 32)并在插件注册时预热默认配置。
- 新增 3 项权重统计路由测试(普通端口 + fetch,规避 Node 22.11 下 light-my-request 的 ESM 兼容问题),覆盖权重基线、拓扑序列化、`speedFactor`/逐等级限速覆盖与缓存命中。
- 主界面接入 PR #15 的 `web/src/map/` 模块(底图可达性检测、离线降级样式、路网图层工厂),删除 `main.ts` 内的重复实现与 Carto 死代码。
- 统计/权重面板挂载到右侧 `#side-panels`(issue #13):路网加载成功后拉取 `/api/weights/profile` 与 `/api/stats`,权重配置变化去抖后重取统计;主界面不使用示例数据,接口不可用时显式标注。
- Vitest 放开 `web/**` 测试范围(issue #16),新增 `web/src/map/basemap.test.ts`。Vitest 4 已移除 `environmentMatchGlobs`,后续 DOM 测试使用文件头 `// @vitest-environment jsdom` 并在需要时补充 jsdom 依赖。
- 修复权重面板切换优化目标后右上徽标未同步的问题:徽标更新移入 `syncControls`,无需为刷新徽标而重建等级表格行。

### Added(Sprint 1 · A 契约与平台)

- 契约冻结:`PathResult`(Dijkstra 输出)与 `TopologyStats`(拓扑统计报告)进入 `shared/src/index.ts`(issue #4)。度均为有向度(入度+出度,M1 口径;无向物理邻接度取舍见 issue #5 留档,变更须契约评审);`degreeDistribution` 为进程内 Map,不可直接 JSON 下发;`PathResult.distance` 不可达为 Infinity,经 REST/WS 下发前由 API 层转换。
- `EdgeWeightFn` 暂不冻结:Sprint 3 权重注入前需 A/D/B 评审扩展(当前签名不含边长,无法实现行程时间权重)。

### Added(Sprint 1 · B 图引擎)

- 新增 `server/src/graph/` 模块（公开入口 `index.ts`）：有向图 `Graph`（邻接表 + Float32Array 紧凑坐标 + 增删边）、最小堆优先队列 `PriorityQueue`、Dijkstra 最短路径与路径重建、连通分量/度分布/悬挂节点统计。
- `Graph` 构造入参直接消费 C 的 `buildTopology()` 产物（nodes Map + edges RoadEdge[]），无需适配层；联调测试覆盖 oneway yes/-1/双向。
- Dijkstra 默认以端点 Haversine 距离为边权，预留权重函数注入（Sprint 3 接 D 的动态权重）。
- 新增 19 项图引擎单元/联调测试；`PathResult` / `TopologyStats` 已由 A 冻结到 shared（issue #4）。

### Added(Sprint 1 · D 权重与统计基础)

- 独立 `server/src/weights/` 模块:Haversine 距离、等级限速模型、可注入边权函数(距离/时间,经 `createEdgeWeight` 按 `WeightProfile.metric` 分派)与网络统计,公开入口为 `index.ts`。
- `WeightProfile` 纳入优化目标 `metric`(distance/time)、全局速度系数与逐等级限速覆盖表,`normalizeWeightProfile` 统一兜底外部输入。
- `GET /api/weights/profile`、`GET /api/stats`(支持 `metric`/`speedFactor`/`speedKmh` 查询参数)以 Fastify 插件形式提供,**尚未注册到服务端启动流程**,待 A 集成(issue 见 PR 描述)。
- 统计中的拓扑指标为显式占位:`topology=null` 且 `topologySource='pending'`,接入 B 的图引擎后经 `toTopologyMetrics()` 转为可序列化结构,不以零值冒充统计结果。
- `web/src/charts/`:ECharts 按需装配、`gisalgo-dark` 主题(配色取自 AGENTS.md 样式基线)、图表工厂(横向条形/环形/直方图)与数值格式化;`web/package.json` 新增 `echarts` 依赖。
- `web/src/panels/stats/` 统计仪表盘(KPI + 等级里程分布/占比/边长分布 + 拓扑指标区)与 `web/src/panels/weight/` 权重配置面板(优化目标、速度系数、等级限速表、通行时间预估),均为自包含组件,挂载待 E。
- 独立预览页 `web/src/panels/stats/demo.html`:优先请求实时接口,未就绪时降级到离线示例数据(由真实算法在合成路网上试算)并明确标注来源。
- 新增 55 项测试(geo 7、speed 8、weight 26、stats 14),全仓 124 项通过;设计说明见 `docs/plans/d-sprint01-weights-stats.md`。
- 适配 PR #14 契约冻结:删除本地 `TopologyMetricsSource` 镜像,改为从 `@gisalgo/shared` 引入 `TopologyStats`;`TopologyMetrics` 改为**派生**(`extends Omit<TopologyStats,'degreeDistribution'>`)而非平铺,避免字段漂移;`topologySource` 取值由模块路径 `'server/src/graph(graph-engine)'` 改为语义名 `'graph-engine'`。前端 `web/src/charts/contract.ts` 同样改为派生。
- 边长口径留档:统计当前用 `geo.ts` 的 `haversineMeters`(原始 float64 坐标),与 B 的 `Graph.edgeLength`(Float32 预计算)同源但数值不严格相等(单边最坏 ~0.7 m);待 A 组装出 Graph 后统计里程改取 `edgeLength`,切换前以 `docs/plans/d-sprint01-weights-stats.md` §4.2 为口径依据。
- `EdgeWeightFn` 沿用 B 的前置条件(返回 ≥0 且有限)并补测试锁定;图内注入路径成立(`Graph.addEdge` 已校验端点),`Infinity` 分支仅在图外场景触发。

### Added(Sprint 1 · C 数据与拓扑基础)

- 独立 `server/src/topology/` 模块：道路方向判定与按原始节点 ID 生成有向边，公开入口为 `index.ts`。
- 保留 bridge/tunnel/layer 等道路属性；几何交叉不新增连接，共享节点的匝道连接保持有效。
- 缺失或非法节点、重复道路 ID、退化段及未支持方向的诊断；缺失节点不跨缺口连线。
- 20 项方向测试、20 项构边测试、4 项报告测试，以及 C 任务准备与武汉全量检查记录。
- 可序列化构边报告：明确输入道路未做模态过滤，并列出无方向高速匝道、条件方向及未知方向的排除明细。
- 模块尚未接入现有 loader 或 B 的 Graph；M1 图范围、方向排除及路径/ID 约定的确认请求已整理为本地 Issue 草稿，待用户审核发布。

### Added(Sprint 1 · E 前端交互)

- 新增 `web/src/map/` 模块（公开入口 `index.ts`）：底图可用性预探测与无底图降级样式、路网 deck.gl `PathLayer` 创建。`main.ts` 已改为经该模块调用，原 Carto 死代码一并移除（PR #15）。
- 新增 `web/src/panels/property/` 道路属性面板：
  - `property-view-model.ts` 把 GeoJSON 要素转换成视图模型，与 DOM 解耦，可在 Node 环境单测而无需引入 jsdom；
  - `property-panel.ts` 只负责渲染，复用 `charts/ui.css` 的 `.gis-panel` / `.gis-badge` 视觉原语；
  - 展示全部 OSM 标签（原 Popup 截断为 6 个）、固定侧栏、全部用 `textContent` 写入以规避注入。
- 面板块由宿主（`main.ts`）挂载到 `#side-panels`，与 D 的统计/权重面板共用同一视觉基线，未引入新主色。
- 新增 `GET /api/path`（`server/src/api/routes.ts`）：按 `from=lon,lat&to=lon,lat&metric=distance|time`
  把点击坐标吸附到最近图节点后运行 Dijkstra，返回 `PathResponse`（`shared` 新增，`extends PathResult`
  的非破坏性扩展），包含吸附后的起终点坐标与整条路径折线，前端可直接绘制。
  不可达返回 404，避免把 `Infinity` 下发到 JSON；时间权重复用 D 的 `createEdgeWeight`。
  配套 7 项路由与吸附测试（`server/src/api/routes.test.ts`）。
- 新增 `web/src/map/path-selection.ts` 起终点选路：点击地图取经纬度后调 `/api/path`，
  用 deck.gl `ScatterplotLayer` 画起终点标记、双层 `PathLayer`（白描边 + 金色主线）高亮路径；
  与道路属性弹窗互斥，切换权重目标后自动按新目标重算。
- 右侧统计/权重面板改为两个独立分区（`.side-section`）：标题条固定、内容区各自滚动、
  支持点击收起；`#side-panels` 由整列滚动改为 flex 分区，避免权重面板被挤到滚动底部。

### Added(Sprint 0 · 立项与地基)

- npm workspaces monorepo:`server/`(Fastify)+ `web/`(Vite)+ `shared/`(跨端契约)+ `scripts/`
- 数据预处理脚本 `scripts/prepare-data.ts`:解析 `data/wuhan.json`,过滤 highway 路网与关联节点,生成紧凑派生数据 `data/derived/wuhan-roads.json`
- Fastify 服务:`GET /api/health`、`GET /api/network`(GeoJSON)、WebSocket `/ws`(hello/ping-pong)
- 前端:MapLibre Carto Dark 深色底图(离线自动降级纯色)+ deck.gl PathLayer 按等级着色渲染 + 点选道路弹出属性面板 + API/WS 状态徽标
- Vitest 解析器单元测试;ESLint + Prettier 基础配置
- 协作规范文档(`CLAUDE.md` / `AGENTS.md`,内容一致)与 AI 日志模板
- `npm run dev` 一键启动:自动补数据 → 服务端(3000)+ 前端(5173)

### Changed

- 根据 PR #3 评审兼容 oneway=true/false；补充全部有效中间节点保留及边 ID 仅在固定输入/规则下稳定的说明和测试。

- 契约更名:`NetworkMeta.edgeCount` → `segmentCount`,口径明确为预处理产物中的原始相邻节点段数(方向处理前);API/HealthResponse 的 `edgeCount` 含义不变,仍为服务端当前图的有向边数
- `data/wuhan.json`、`data/hubei.json` 自 Git 历史彻底移除,源数据不随仓库分发(经教师渠道获取);运行时数据由 `npm run prepare:data` 本地生成或直接使用组内分发的 `data/derived/wuhan-roads.json`
