# PLAN · hooks / utils 去重与减量（Foxtrot 半区）

基准：`0757ad2`。独立 worktree `.tmp/legion-foxtrot-half`，分支 `legion/foxtrot-half`；不碰 main、4173、用户画板与推送。

## 任务边界

- 只改 `web/src/hooks`、`web/src/utils`，不改组件、样式、`package.json`、依赖与 DSL。
- 保留既有功能、性能、导出与标签布局输出；不做压行、缩名、删注释、移出统计范围或冒险重写。
- 先验证再分步；无安全收益时记录量化原因停止。

## 目的

- 消除重复逻辑、死代码和冗余路径，优先处理 `useBoardStore.js`、`exportImage.js`、`cardTypes.js` 等大文件。
- 用既有测试、构建、等价性测试与隔离样板浏览器回归证明行为不变。
- 给出实测净减、独立提交和未达项原因。

## 执行步骤

- [x] 1. 从 `0757ad2` 建独立 worktree/分支，记录基线：本区 9600 行，全项目生产源码 27742 行；`npm test`、`npm run build:web` 基线通过。
- [x] 2. 扫描 hooks/utils 的未使用导出/导入、重复块与可合并路径。
- [x] 3. `cardTypes.js`：抽出隐藏标记统一读取/替换（形态/状态/颜色共用），`removeCompareItem` 复用 `updateCompareItem`。9600 → 9352 的阶段记录见下。
- [x] 4. `useBoardStore.js`：抽出保存定时器清理/待保存重置、服务端方案同步状态构造、新卡落位/提交、节点删除、标签更新、初始方案选择与确认快照辅助函数；删除未用导入与无效返回键。
- [x] 5. `cardMarkdown.js` / `nodePlacement.js` / `stateDiff.js` / `batchOps.js` / `graph.js` / `useSse.js` / `exportImage.js` / `canvasBackground.js`：抽取重复列表/星号计数/轴向适配/记录比较/标签批处理/关闭通道/死代码清理。
- [x] 6. 全量 `npm test`、`npm run build:web`、`node scripts/bench-label-perf.mjs` 复测通过。
- [x] 7. 隔离样板浏览器回归（ego-browser，独立端口 4213 + `.tmp` 虚构画板）：Tab 新增下游、Enter 并列复制上游、撤销/重做、删除节点与撤销、外部同步、AI 源码保存同步全部通过。
- [x] 8. 清理临时服务、样板与 `web/node_modules`/`web/dist` 链接；提交独立分支。

## 前后实测

| 指标 | 基准 | 结果 | 变化 |
| --- | ---: | ---: | ---: |
| hooks + utils 文件行数 | 9600 | 9352 | -248（-2.58%） |
| 全项目生产源码行数 | 27742 | 27494 | -248 |
| `useBoardStore.js` | 3211 | 3084 | -127 |
| `cardTypes.js` | 907 | 860 | -47 |
| `cardMarkdown.js` | 511 | 489 | -22 |
| `useSse.js` | 564 | 557 | -7 |
| `graph.js` | 417 | 402 | -15 |
| `nodePlacement.js` | 417 | 409 | -8 |
| `stateDiff.js` | 89 | 82 | -7 |
| `batchOps.js` | 138 | 134 | -4 |
| `exportImage.js` | 1420 | 1414 | -6 |
| `canvasBackground.js` | 163 | 158 | -5 |

验证：`npm test` exit 0（含标签/几何等价 8 项、状态去重 9 项、cardTypes 63 项、cardMarkdown 18 项等）；`npm run build:web` exit 0（index-DEjjhY_e.js）；`bench-label-perf.mjs` exit 0（未修改 labelLayout/edgeGeometry，避开其性能与等价风险）。

## 未达减半目标的原因

- 本区剩余 9352 行，其中约 7946 行为有效代码行（795 行注释、626 行空白）；要减半需净删约 4768 行有效代码。
- `useBoardStore.js` 剩余约 2786 行有效代码，主要是保存队列、失败回滚、SSE 主从选举与同步、历史栈、方案生命周期和各类编辑动作，均有独立行为契约，继续合并需要拆分状态机或重写，缺少可验证的安全边界。
- `exportImage.js` 剩余约 1272 行有效代码，是 DOM 实测采集与原生 SVG/PNG 渲染管线，没有本地单测覆盖；进一步合并会改动导出像素与样式采集，风险高于收益。
- `cardTypes.js` 约 613 行有效代码、`cardMarkdown.js` 约 396 行、`labelLayout.js` 355 行、`edgeGeometry.js` 317 行、`nodePlacement.js` 323 行，均为已覆盖或受等价性约束的规则逻辑，安全重复项已收敛。
- 其余文件均小于 200 行，已无跨文件的成熟重复实现可安全删除；继续压行会违反不压行、不删效果、不冒险重写的约束。

## 风险

- `useBoardStore.js` 为 hook 内联逻辑，没有独立单测；已用隔离样板逐项回归新增/删除/撤销/外部同步/源码保存，仍建议合入前保持现有浏览器回归。
- `exportImage.js` 仅删除未使用的 `buildCanvasSvg` 导出，未改导出主流程；未做像素级导出前后对照。
- `useSse.js` 的断线广播与通道关闭抽成辅助函数，浏览器回归覆盖正常连接与外部同步，未单独模拟多标签主从切换/掉线。
