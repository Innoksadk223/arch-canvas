# PLAN-navigation：画板搜索、局部聚焦、缩略导航与流墨脉冲

## 0. 任务边界

- 基准：`348a8ae`（`polish-arch-board-design-system` 分支 HEAD）。
- 独立 worktree：`.tmp/legion-nav-bravo`，分支 `legion/nav-bravo`；不碰 `main`、真实 `~/ArchCanvas/boards` 与 `.layout`、4173 服务、主工作区原有未跟踪 `package-lock.json`；不推送。
- 零新增外部依赖；全部改动在本 worktree 内完成。
- Foxtrot 接口契约：`web/src/utils/boardNavigation.js` 与 `web/test-boardNavigation.mjs` 由 Foxtrot 在独立分支新增。本地构建/浏览器验证可用**未跟踪占位模块**，但**绝不提交**；提交前确认 `git status` 不含这两个文件。
- 聚焦、搜索高亮、缩略图开合、悬停脉冲均为纯视图态，不写入 `.arch.md`、`.layout.json`、撤销栈或坐标。
- 保留 `348a8ae` 既有设计成果：字体/行高/圆角/间距、四档底纹、短/长标题无重叠、三套主题与连线对比度 ≥3:1。

## 1. 分工与文件规划

| 模块 | 文件 | 说明 |
| --- | --- | --- |
| 导航视图态 | `web/src/utils/navView.js`（新增） | 外部 store：`localFocus`、`searchHit`、`hoveredNodeId`、`searchOpen`、`minimapOpen`；纯视图态，不落盘 |
| 流墨脉冲调度 | `web/src/utils/inkPulse.js`（新增） | 外部 store + 并发限制调度器（最多 10 条同时活跃）、`prefers-reduced-motion` 判断、路径分段/长度纯函数 |
| 全画板搜索 | `web/src/components/BoardSearch.jsx`（新增） | 顶栏入口按钮 + `⌘F/Ctrl+F` + 浮层面板 + 结果导航 + 定位高亮调用 `searchBoard` |
| 局部聚焦条 | `web/src/components/FocusBar.jsx`（新增） | 浮动状态条：中心标题、上游/下游/无向统计、退出按钮 |
| 画布接入 | `web/src/components/Canvas.jsx` | 聚焦范围计算与传参、搜索定位视口平移、MiniMap 条件挂载、节点悬停/连线键盘聚焦/拖拽暂停接入 |
| 节点/连线 | `ArchNode.jsx`、`ArchEdge.jsx` | 卡片 hover 回调；流墨脉冲层（单向/双向/无向、选中间歇重复、`aria-hidden`、`pointer-events:none`）；聚焦/搜索临时标记用不改变基础样式的叠加层 |
| 顶栏/底栏/检查器 | `TopBar.jsx`、`BottomDock.jsx`、`InspectorDrawer.jsx`、`Icons.jsx` | 搜索入口；聚焦入口（底栏 + 检查器）与缩略图开关（缩放区）；新增 Focus/Minimap 图标 |
| 键盘 | `web/src/hooks/useHotkeys.js` | Esc 优先退出局部聚焦（不干扰输入态/连线编辑） |
| 样式 | `web/src/styles/tokens.css`、`base.css`、`nav.css`（新增，由 `main.jsx` 引入） | 三主题脉冲色与 MiniMap 色变量；搜索面板、聚焦条、聚焦/搜索态、脉冲关键帧；保持可读格式不压行 |
| 导出 | `web/src/utils/exportImage.js` | 导出时排除脉冲层/导航控件/聚焦条/搜索高亮（`data-export-static` 兜底），保持干净静态图纸 |

## 2. 关键设计

### A · 全画板搜索定位
- 入口：`.brand-tabs` 的 `.tab-actions` 内新增「搜索」按钮（桌面带文字与 `⌘F` 提示，≤760px 仅图标，不挤压方案切换器与右簇）。
- 快捷键：`⌘F` / `Ctrl+F`，非编辑态且无弹窗时打开并聚焦搜索框；输入框/卡片/源码编辑态保留原生查找；`⌘K` 不受影响。
- 面板：顶部居中浮层（portal），输入框 + 结果计数 `当前 / 总数`、类型标识（节点/连线）、标题、摘要、字段来源；空态中文提示；`Enter` 下一条、`Shift+Enter` 上一条、`↑/↓` 移动高亮、`Esc` 关闭并归还焦点；`isImeComposing` + `compositionend` 50ms 窗口双重保护。
- 定位：调用 `searchBoard(doc, query)`（结果字段做兼容归一化），节点按坐标+实测尺寸、连线按两端中心（含弯折）求流坐标中心；通过 `canvasApi.getSafeRect()` 避让顶栏/底栏/抽屉/搜索面板后平滑平移（`prefers-reduced-motion` 下时长 0），并给目标 1.4s 短暂高亮。
- 局部聚焦时：目标在聚焦范围内保留聚焦并定位；在范围外自动退出聚焦再定位，保证目标可见。
- 切换画板：清空查询、结果、关闭面板与高亮。

### B · 局部聚焦上下游
- 入口：底栏「聚焦」按钮（仅单选一张卡片时可用）+ 检查器卡片头「聚焦上下游/退出聚焦」按钮；不新增常驻大栏。
- 计算：调用 `focusNeighborhood(doc, nodeId)`，容错读取 `nodeIds/edgeIds/upstream/downstream/undirected`。
- 表现：中心卡片最清晰（外圈强调描边）；直连卡片/连线保持清晰，轻微区分上游/下游/无向；其余卡片、连线、关系标签降低透明度退后；不改变坐标、多选、撤销栈。
- 交互：浮动聚焦条显示中心标题、`上游/下游/无向` 统计、退出按钮；点击其他卡片切换中心继续探索（保留多选修饰键）；`Esc` 或按钮退出；切换画板或中心被删除时自动清空。

### C · 可收起缩略导航
- 复用 `@xyflow/react` 内置 `MiniMap`，零新依赖；入口在底栏缩放区（地图图标按钮，`aria-expanded`/`aria-pressed`）。
- 默认收起；收起时条件渲染卸载 `MiniMap`；展开后显示节点缩略与视口框，支持点击定位（居中）与拖拽平移（`pannable`，抑制拖拽后的误点击）。
- 适配三主题 CSS 变量（`--minimap-*`）；桌面左下（底栏上方，避让右侧抽屉），窄屏 ≤760px 使用紧凑尺寸（124×84），不产生横向溢出。

### D · 流墨脉冲
- 移除 `.arch-edge-flow` 路径与 `edgeFlowDash`/`edgeFlowBoth` 动画；连线静态基础色 `--edge` 与箭头保留，导出不再带虚线流光。
- 默认静止；触发：
  - 悬停卡片：直连连线按 70ms 错峰轻扫一次（受并发上限约束）。
  - 悬停连线 / 键盘 `:focus-visible`：单次轻扫。
  - 选中连线：约 3.6s 周期、含停顿的间歇重复（单向/双向/无向各自语义）。
  - 局部聚焦：以中心分批传导到直连边，最多 10 条同时活跃，其余退为静态强调。
  - 拖动卡片：直连连线错峰轻扫，并在按住拖动期间按节奏循环；松手即停，不残留。
- 形态：`pathLength="1"` + `stroke-dasharray/dashoffset`，核心段约 18% 线长 + 居中柔光晕层（约 26%）形成两柔中清；时长按路径长度 0.8–1.4s 映射；无 `drop-shadow` 滤镜堆叠。
- 方向：`forward` 顺曲线源→箭；`both` 两道交替（先顺后逆，避免迎面碰撞）；`none` 由中点切分为两半向两端扩散。
- 三主题色：宣纸青墨、雾铝冷银蓝、夜灯低饱和暖琥珀（柔晕），全部低饱和不霓虹。
- 脉冲层 `aria-hidden="true"`、`pointer-events:none`，不遮挡标签与命中区；`prefers-reduced-motion: reduce` 下不位移，仅静态强调；导出排除脉冲层。

## 3. 执行步骤

1. [x] 写 PLAN-navigation.md，建立未跟踪 `boardNavigation.js` 占位模块（测试用，提交前删除/确认未跟踪）。
2. [x] 新建 `navView.js`、`inkPulse.js`（视图态 store + 调度器 + 纯函数）。
3. [x] 实现 A：`BoardSearch.jsx`、TopBar 入口、⌘F、Canvas 定位与临时高亮、`exportImage.js` 干净导出。
4. [x] 实现 B：`FocusBar.jsx`、底栏/检查器入口、Canvas 聚焦渲染与点击切换、Esc/删节点/切板自动清空。
5. [x] 实现 C：底栏开关、Canvas 条件挂载 `MiniMap`、点击居中/拖拽、三主题与窄屏样式。
6. [x] 实现 D：ArchEdge 脉冲层与方向语义、节点悬停/连线焦点/选中/聚焦/拖拽调度、移除旧动画、tokens/base CSS。
7. [x] 三主题 + 390px 样式与可读性检查；运行 `npm test`（含既有测试）与 `npm run build:web`。
8. [x] 隔离端口（4392）+ 虚构样板 + `ego-browser` 实拍验证：三主题×桌面/390、搜索（含 IME 模拟）、聚焦与搜索联动、MiniMap 展开/收起/点击/拖拽、脉冲多时刻采样（单向/双向/无向、悬停、选中、聚焦、拖动循环、reduce）、静态导出干净。
9. [x] 清理临时服务与占位文件，保留证据到 `.tmp/legion-nav-bravo-evidence/`，提交到 `legion/nav-bravo`，更新本清单并回报。

## 4. 验收标准与勾选清单

- [x] 搜索按钮不挤压主题切换器/方案切换器；`⌘F/Ctrl+F` 与 `⌘K` 互不干扰；输入/编辑态不抢焦点。
- [x] 搜索结果含数量序号、类型、标题、摘要；空态中文；方向键/Enter/Shift+Enter/Esc 正确；IME 组合态不误跳转。
- [x] 定位平滑居中且避让顶栏/底栏/抽屉/面板；聚焦范围外自动退出聚焦；切换画板清空搜索。
- [x] 聚焦入口仅单选可用；中心、直连、其余三层清晰分层；上游/下游/无向轻微区分；点击他卡切换中心；Esc/按钮退出；删中心/切板自动退出；不写入文档/布局/撤销栈。
- [x] MiniMap 默认收起且收起时不挂载；展开显示节点与视口框；点击定位、拖拽平移；三主题与 390px 无溢出/不挡主要按钮。
- [x] 旧 `edgeFlowDash`/`edgeFlowBoth` 与 `.arch-edge-flow` 已移除；无两套动画叠加；默认静止。
- [x] 脉冲：悬停卡片错峰、悬停/键盘焦点单次、选中间歇重复、聚焦分批且并发 ≤10、拖动循环且松手即停；forward/both/none 方向语义正确；脉冲长约 12–22%；单次 0.8–1.4s；三主题低饱和；`aria-hidden`/`pointer-events:none`。
- [x] `prefers-reduced-motion: reduce`：无流动位移，保留静态强调。
- [x] `exportImage.js` 导出干净：无脉冲层、导航控件、聚焦条、搜索高亮。
- [x] 三主题原有字体/行高/圆角/间距/底纹/对比度保持；长/短标题无新增重叠。
- [x] 既有 `npm test` 全绿（新增纯函数测试如添加）；`npm run build:web` 成功。
- [x] 浏览器实拍证据齐全（`.tmp/legion-nav-bravo-evidence/`）；临时服务已停；`git status` 不含 `web/src/utils/boardNavigation.js` 与 `web/test-boardNavigation.mjs`。
- [x] 提交在 `legion/nav-bravo`，未推送、未改 main/真实 boards/4173。

## 5. 实测记录

- 环境：独立 worktree `.tmp/legion-nav-bravo`，分支 `legion/nav-bravo`，隔离端口 `http://127.0.0.1:4392`，虚构样板 `nav-demo`（12 卡 17 边，含单向/双向/无向、合并胶囊、弯折、长混排标题）、`nav-second`（切板清理）、`nav-hub`（12 条直连并发上限）；真实 `boards/`、`boards/.layout/`、4173 服务与主工作区未触碰。
- 自动化：`npm test` 全部通过（含既有核心、卡片、标签等价性、状态去重等）；`npm run build:web` 成功（`dist/assets/index-CvdeAD8G.js` 等产物）。
- 搜索：按钮/⌘F 打开，输入 `AI` 命中 3 项（2 节点 1 连线），计数 `1 / 3`、`aria-activedescendant` 同步；自动预览把 n1 居中（视口 `translate(638.28px, 213.4px)`）；`Enter`/`Shift+Enter`/`↑↓` 循环正确；IME 组合态及 60ms 窗口内 Enter 不跳转（事件级模拟）；`Esc` 关闭并归还焦点到搜索按钮；编辑态输入框聚焦时 ⌘F 不抢开；⌘K 仍打开方案切换器；切板后搜索面板/高亮清空。
- 聚焦：底栏与检查器入口仅单选可用；n5 聚焦显示 `上游 3 / 下游 2 / 无向 0`，中心/上游/下游/无向分别加粗细与实线/虚线/点线叠加，其余卡片与连线降饱和退后；点 n2 切换中心成功且统计随中心更新；`Esc` 退出；切板自动清空；聚焦前后 `nav-demo.arch.md` 与 `nav-demo.layout.json` 的 sha256 完全一致，视口未变（纯视图态）。
- 搜索与聚焦联动：搜索命中聚焦范围内 n4 时保持 n5 聚焦、聚焦条加 `is-hidden-by-search` 隐藏，关闭搜索恢复；搜索聚焦范围外目标（AI→n1）时自动退出聚焦并定位。
- MiniMap：默认收起且不挂载；展开后 12 个节点 + 视口遮罩，`id=canvas-minimap`、`aria-pressed=true`；点击定位生效（视口 `translate(75.44px,43.74px)` → `translate(-279.38px,215.5px)`）；拖拽 34px 后抑制误点击、无回弹（`translate(53.83px,137.10px)`）；收起后卸载。桌面尺寸 178×114、390px 视口 124×84，不挡底栏（390px 时 minimap 底 706、dock 顶 784），无横向页面溢出（scrollWidth=390）。
- 窄屏 390×844：顶栏两行高 83、搜索入口收为 31px 图标、聚焦条 y=102 与顶栏留 9px 间距、抽屉/搜索面板/聚焦条不溢出。
- 脉冲：默认静止（0 个脉冲层、0 个动画路径、旧 `.arch-edge-flow` 0 个）；悬停 n1 卡片相邻 3 条错峰单次扫描（`inkSweep` 1.206s，核心 18% 线长、光晕 26%，`aria-hidden=true`、`pointer-events:none`）；悬停合并胶囊组 3 条联动；键盘 Tab 聚焦连线 `:focus-visible` 触发单次；选中 n7->n8 单向 `inkCycleSweep 3.4s infinite`、n2->n7 双向 `inkCycleA/inkCycleB 5.4s` 两道交替、n3->n4 无向 4 路径（左右半段各一核心一光晕）；局部聚焦波 12 条边静态标记全部出现；`nav-hub` 悬停与聚焦采样最大同时活跃 10 条（12 条排队）；拖动 n7 时相邻 4 条 `is-once` 脉冲在按住期间循环重排，松手归零。
- `prefers-reduced-motion: reduce`：悬停卡片 0 脉冲、3 条 `arch-edge-node-hover-mark` 静态强调；悬停/选中连线 0 脉冲但保留主色加粗与柔光；聚焦 0 脉冲且 5 个静态关系描边/聚焦条正常。
- 三主题：宣纸/雾铝/夜灯静态连线实测对比度 3.23 / 3.17 / 4.14（均 ≥3:1）；聚焦标题对比度 15.92 / 16.63 / 13.90；三主题聚焦描边、聚焦条、MiniMap 与脉冲配色均在 `tokens.css` 内随主题派生并截图复核。
- 导出：在 n5 局部聚焦 + 搜索高亮存在 + 聚焦条隐藏 + MiniMap 展开状态下导出 SVG（80,890 字节）与 PNG（最终 `image/png` blob 1,272,862 字节，文件名 `nav-demo.png`）；SVG 内 `arch-ink-pulse`/`search-hit`/`focus-bar`/`minimap`/`arch-edge-flow`/`animation`/`@keyframes` 均为 0，仅 17 条静态边路径与 16 个箭头，无聚焦/搜索文本与样式。
- 证据目录：`.tmp/legion-nav-bravo/.tmp/legion-nav-bravo-evidence/`（含 25 张编号截图、导出 SVG 与哈希记录）。
- 未测/边界：未在真实中文输入法键盘上做整轮候选词确认（已用 CompositionEvent + isComposing 事件级验证）；未做 Safari/Firefox 实机；搜索面板内多按钮 Tab 圈闭仅按共用 `trapTabKey` 逻辑接入，未逐焦点走查；PNG 只核对最终 blob 类型/大小与生成成功，未做逐像素对比。

