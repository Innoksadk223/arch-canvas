# PLAN · Foxtrot 性能优化（标签避让 / 连线几何 / 状态去重）

## 任务边界
- 基线：本机 `main` 的 `7c79ae5`；独立 worktree `legion/foxtrot`。
- 本轮仅改 `web/src/utils/labelLayout.js`、`web/src/utils/edgeGeometry.js`、`web/src/hooks/useBoardStore.js`、必要的新纯函数工具与对应测试/基准脚本；不改 `Canvas.jsx`、其他组件、样式、导出，不碰真实 `boards/`、`.layout/`、4173 端口，不推送。
- 公共 `PLAN-arch-polish.md` 由 Bravo 维护，本文件只记录 Foxtrot 分工。

## 目标与约束
- 消除 `buildPillMeta` 每条边重复分组、重复排序的 O(E²) 计算。
- 降低 `computeLabelPlacements` 密集标签求解中的重复碰撞检测，保持候选顺序、评分、平局规则和输出坐标逐位一致。
- 降低 `edgeGeometry` 每次调用的临时分配，保持路径字符串与箭头几何完全一致。
- 收敛 `useBoardStore` 中值与现状相同的无效状态写入（选区、多选、位置、弯折、输入字段），保持拖动、弯折、多选、撤销、保存语义不变。
- 不加外部依赖；不删注释、不挤行、不靠挪统计范围凑行数。
- 全项目基线生产源码约 27.1k 行，减半目标 ≤13.5k 行；本分工如实报告可实现减少量与阻碍。

## 执行步骤
1. 跑基线 `npm test`，写可复核基准脚本 `scripts/bench-label-perf.mjs`，记录相同虚构图在基线提交下的中位数与 p95。
2. 用 ego-browser 在隔离的临时画板/端口测浏览器拖动帧率基线（不碰 4173 与真实画板）。
3. 优化 `labelLayout.js`（O(E) 分组、空间索引、剪枝、锚点轻量计算）。
4. 优化 `edgeGeometry.js`（去临时数组分配与重复计算）。
5. 优化 `useBoardStore.js` 状态去重，抽出可单测的纯函数。
6. 补等价性回归测试：旧/新实现在固定图、密集图、弯折、选中/编辑、极值输入上输出完全一致；状态去重纯函数单测。
7. 重跑基线与对比基准、`npm test`、`npm run build:web`；浏览器复测帧率并截图核对。
8. 清理 `.tmp` 过程产物，独立分支提交并交接提交 hash 与证据。

## 验收清单
- [x] 基线测试通过并记录基线性能（纯函数 + 浏览器帧率）
- [x] 标签分组/落位/顺序与基线完全等价（回归测试）
- [x] 连线几何与箭头输出与基线完全等价（回归测试）
- [x] 状态去重不改变多选/拖动/弯折/撤销/保存语义
- [x] `npm test` 与 `npm run build:web` 通过
- [x] 提交独立分支，报告实际减少行数与阻碍

## 实测记录（基线 7c79ae5 → 本次；Apple M2 / Node v22.23.4）
纯函数基准：`node scripts/bench-label-perf.mjs --json`（同一确定性虚构图与固定输入；最近秩法 p50/p95，单位 ms）

| 场景 | 规模 / 样本 | 基线 中位数 / p95 | 本次 中位数 / p95 |
| --- | --- | --- | --- |
| denseSmall | 120 节点 / 360 边 / 268 可见标签 / 15 样本 | 18.295 / 29.666 | 3.301 / 3.855 |
| denseLarge | 200 节点 / 600 边 / 439 可见标签 / 9 样本 | 81.043 / 94.320 | 5.339 / 6.230 |
| pillMetaLarge | 200 节点 / 600 边 / 21 样本 | 1.963 / 2.236 | 0.301 / 0.322 |
| nodeDrag | 80 节点 / 240 边 / 60 步拖动 | 10.781 / 13.745 | 2.084 / 2.453 |
| edgeBendDrag | 80 节点 / 240 边 / 40 步弯折 | 15.045 / 21.379 | 2.325 / 2.570 |
| input | 80 节点 / 240 边 / 24 步键入 | 8.564 / 9.881 | 2.460 / 4.011 |
| geometryBatch200 | 每批 200 条边 / 31 样本 | 1.036 / 1.776 | 0.659 / 0.892 |
| bendPointer | 60 步解算 / 15 样本 | 0.321 / 0.444 | 0.303 / 0.425 |

浏览器帧率（仅 ego-browser，隔离临时画板 60 节点 / 180 边 / 端口 4199 与基线 4200，不碰 4173 与真实画板）：
- 样板：`node scripts/bench-browser-fixture.mjs .tmp/bench-boards` + `scripts/bench-browser-ego.mjs`（文件头含完整复测命令）。
- 同负载 A/B 各 2 轮：拖动中位帧间隔均为 16.7ms；p95 基线 33.3/33.3ms、本次 33.3/34.2ms；输入中位均为 16.7ms。测量期间并行线程令系统 load average≈7.6，long task 在基线与本次两侧均有 0–3 次 50–100ms 波动，浏览器帧率只作参考，主证据为纯函数基准。
- 浏览器功能自测（隔离画板）：拖动 n29 落盘坐标 (1280,660)→(1385,712)，Cmd/Ctrl+Z 撤销回到 (1280,660)；全选显示多选条「已选 60 张」，Esc 隐藏；标题原地编辑提交后落盘「节点 10改」；页面 133 个关系胶囊两两重叠 0 处、180 条连线/箭头正常渲染。

等价性回归：`node web/test-labelEquivalence.mjs`（冻结基线实现于 `web/test-legacy-ref/`，8 项全过）；状态去重单测：`node web/test-stateDiff.mjs`（9 项全过）；`npm test` 全过；`npm run build:web` 通过。

## 行数与阻碍
- 生产源码（server + shared + web/src，排除测试）基线 27077 行 → 本次 27259 行（净 +182 行）。本分工内 `useBoardStore.js` 去重净减 34 行，但新增 `stateDiff.js`（89 行）与标签网格/分组实现（`labelLayout` +89、`edgeGeometry` +38）使本分工净增。
- 全项目减半到 ≤13538 行需要改动组件、样式与导出（`app.css` 6738、`ArchNode.jsx` 1426、`TopBar.jsx` 1101、`InspectorDrawer.jsx` 1329、`exportImage.js` 1407，共 12001 行）及 `Canvas.jsx`，本轮分工禁止编辑；在不删功能、不删注释、不挤行的前提下，本分工无法贡献千行级削减。
- 待 Bravo 提交后可接手项：`ArchEdge.jsx` 的全局 `useHoveredEdgeId` 订阅导致悬停任一边时全部连线重渲染（需按边选择器订阅）；`App.jsx` 未拆分订阅导致任一 store 状态变化整树重渲染；`Canvas.jsx` 标签布局/边渲染 memo 依赖可进一步收窄。
