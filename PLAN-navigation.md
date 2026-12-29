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


---

## 6. 第二阶段：磁斥防重叠（分支 `legion/repel-bravo`）

### 6.1 任务边界

- 基准：`legion/nav-bravo` 的 `e5787a9`（已含 A 搜索、B 局部聚焦、C 缩略图、D 流墨脉冲）。
- 独立 worktree：`.tmp/legion-repel-bravo`，分支 `legion/repel-bravo`；不碰 `main`、`polish-arch-board-design-system`、真实 `boards/` 与 `boards/.layout/`、4173 服务、主工作区未跟踪 `package-lock.json`；不推送。
- 与 Foxtrot 接口契约：`web/src/utils/cardRepulsion.js`（`REPULSION_GAP=24`、`REPULSION_RANGE=24`、`computeRectsOverlap`、`applyDragRepulsion`、`resolveCardOverlaps`、`settleDragRelease`）。业务代码只 `import` 该模块；本地可用未跟踪占位实现构建/实测，提交前删除。
- 绝不提交 `web/src/utils/cardRepulsion.js`、`web/test-cardRepulsion.mjs`、`web/src/utils/boardNavigation.js`、`web/test-boardNavigation.mjs`（Charlie 合并时统一整合）。
- 新增依赖为零；不改变既有主题、字体、底纹与连线对比度；校样用相同内容、相同坐标与同一视口，不移动样板掩盖重叠。

### 6.2 目标与路径

- 核心：卡片之间绝不重叠；拖动靠近时邻居先软让位、贴近后被高阻尼平滑弹开并级联；拖动卡感受抗挤压且跟手无卡顿；松手严格零重叠后入撤销栈保存。
- 覆盖 Delta 查出的 5 类重叠路径：拖动、新增卡片、内容变高/换形态、排版整理/批量对齐、旧板打开。
- 视觉反馈克制（复用三主题变量），静态导出不得带入磁斥瞬时态；`prefers-reduced-motion: reduce` 下瞬时落位无过渡动画。

### 6.3 执行步骤

1. [x] 校准 `estimateNodeSize`：对齐 CSS 实际字号行高（标题 16px/1.3、想法 18px/1.42、问题 17px/1.42、正文 14px/1.55、内边距、Markdown 标题/列表/引用额外高度）。
2. [x] 建立未跟踪占位模块 `cardRepulsion.js`、`boardNavigation.js` 并对齐契约（提交前删除）。
3. [x] `useBoardStore.js`：接入 `applyDragRepulsion` 帧更新、`settleDragRelease` 松手收口、`resolveCardOverlaps` 内容变高/新增卡校正/旧板自动弹开与可撤销提示、排版/整理/批量对齐后零重叠；修复 `pendingPlacementRef` 单槽与 1800ms 过期漏洞。
4. [x] `Canvas.jsx`：拖动 RAF 节流、多选组刚性平移与推撞、松手收口；`dimensions` 真实变化 120–160ms 防抖触发 anchor 解析；首轮 DOM 实测后的旧板重叠检查；磁斥类名与导出静态清理。
5. [x] `graph.js` / `batchOps.js`：排版与整理接受实测尺寸（缺失回退校准估算），批量对齐/分布后经 `resolveCardOverlaps` 弹出零重叠。
6. [x] `app.css`：`.is-repelling` 高阻尼 `transform 260ms cubic-bezier(0.22, 1, 0.36, 1)`（仅在 `prefers-reduced-motion: no-preference`，`.dragging` 节点 `transition: none`）、`.is-resisting` 极克制边框/柔影反馈；导出态排除。
7. [x] 运行既有 `npm test` 与 `npm run build:web` 全绿（补充必要的单元测试）。
8. [x] 隔离端口 + 虚构样板 + `ego-browser` 实测 8 组场景并截图到 `.tmp/legion-repel-bravo-evidence/`。
9. [x] 清理隔离服务、占位模块与 `web/node_modules` 软链，提交到 `legion/repel-bravo`，更新本清单与实测记录。

### 6.4 验收标准与勾选清单

- [x] 场景 1：拖动单卡靠近/挤压/松手多帧采样——先阻力让位，松手净距达标，真实重叠面积 = 0，拖动卡无卡顿拖影。
- [x] 场景 2：多选拖拽两张卡推撞第三张——组内相对距离不变，第三张弹开，零重叠。
- [x] 场景 3：编辑输入超长混排标题 / 切换对照形态（232→372）——原卡不动，邻居自动弹开，零重叠，输入焦点不丢。
- [x] 场景 4：批量左对齐多张卡后自动弹开，零重叠。
- [x] 场景 5：打开含重叠坐标旧板——重叠卡弹开、远端未重叠卡坐标不动、出现中文可撤销提示、⌘Z 还原。
- [x] 场景 6：一键整理 / 自动排版后实测 DOM 零重叠。
- [x] 场景 7：连续快速按 Tab 新增 4 张卡，零重叠。
- [x] 场景 8：`prefers-reduced-motion: reduce` 瞬时让位无过渡动画；三主题视觉和谐无回归；静态导出不含磁斥瞬时态。
- [x] 既有 `npm test` 全部通过；`npm run build:web` 成功。
- [x] 截图与数值证据保存在 `.tmp/legion-repel-bravo-evidence/`；临时服务已停；`git status` 不含 4 个禁提交文件与占位软链。

### 6.5 实测记录

隔离环境：临时板目录 `.tmp/legion-repel-bravo-verify`、服务 `127.0.0.1:4192`、截图证据 `.tmp/legion-repel-bravo-evidence/`；真实 `boards/`、4173 服务未触碰。

- 场景 1（拖动单卡）：拖 a 靠近 b，b 从 x=450 让位到 708（中段）再到 776；松手 a 停在 (357, 260)，与 b 净距约 24px（实测 24.01px），重叠面积 0；拖动节点 `transition: none`，邻居让位 `260ms`；`is-resisting`/`is-repelling` 类随拖动出现、松手消失。证据 `01-drag-mid.png`、`01-drag-after.png`。
- 场景 2（多选推撞）：Shift 多选 e、f 一起拖动，组内相对偏移保持 (-360, 0)；g 从 (820, 384) 被推到 (870.5, 370.04)，远端 a 不动；松手全板零重叠。证据 `02-multi-mid.png`、`02-multi-after.png`。
- 场景 3（编辑变高 / 换形态）：a 标题输入超长中英混排，卡片高度 115.24→306.55，输入焦点保留；b、c 自动弹开；切换对照形态后宽度 232→372，c 弹到上方、b 弹到下方，零重叠。证据 `03-edit-mid.png`、`03-edit-after.png`、`03-form-compare.png`。
- 场景 4（批量左对齐）：a、b、c 左对齐后 x 对齐到 80，b y=332、c y=444，同列间距约 24px，零重叠；⌘Z 可还原。证据 `04-align-before.png`、`04-align-after.png`。
- 场景 5（旧重叠板）：打开 a/b 坐标重叠的旧板，b 从 y=156 弹到 232（净距约 24px），a 与远卡 c 坐标不动，出现中文提示「检测到 1 处卡片重叠，已自动弹开，可按 ⌘Z 还原」；⌘Z 恢复旧坐标。证据 `05-overlap-spread.png`、`05-overlap-undone.png`。
- 场景 6（整理 / 自动排版）：一键整理后八卡落位 a(80,90) b(336,90) c(592,90) d(1048,90) / e(80,330) f(336,330) g(592,330) h(1048,330)，零重叠；自动排版三列布局实测 DOM 零重叠。证据 `06-tidy.png`、`06-layout-auto.png`。
- 场景 7（连续 Tab 新增）：1.6 秒内连按 4 次 Tab，共 12 张卡，全部零重叠，无报错。证据 `07-tab-add.png`。
- 场景 8（动效降级 / 三主题 / 导出）：`prefers-reduced-motion: reduce` 下让位过渡 0s、无运行中动画，但推挤数值仍生效；三主题截图无视觉回归；导出前注入 `is-repelling`/`is-resisting` 的 SVG 与基线 SVG 逐字节一致（15828 字节）。证据 `08-reduced-motion.png`、`08-theme-*.png`、`export-transient.svg`、`export-baseline.svg`。
- 自动化：`npm test` 全绿（含 `test-batchOps` 10 项、`test-cardTypes` 63 项等），`npm run build:web` 成功。
- 真实模块联调（临时取 `legion/repel-foxtrot` 的 `cardRepulsion.js` 与 `legion/nav-foxtrot` 的 `boardNavigation.js`，未提交）：`npm test` 全绿；冒烟拖 a 挤 b 时 b 从 x=520 让到 633.14，松手 a=422.22、b=679.89（净距 25.67px > 24，零重叠）；旧重叠板 b 从 y=150 弹到 232.02（净距 24.02px），a/c 不动。

---

## 7. Charlie 终验整合（`legion/final-charlie`）

### 7.1 边界与集成记录

- 基准 `348a8ae`；隔离 worktree `.tmp/legion-final-charlie`（分支 `legion/final-charlie`），隔离端口 `127.0.0.1:4397`，虚构样板 `.tmp/legion-final-charlie-verify/boards`，证据目录 `/Users/uzxzander/alma/worktrees/archcanvas/grateful-dragonfly/.tmp/legion-final-charlie-evidence/`。
- 合入来源：`e5787a9`（`legion/nav-bravo`，导航四件套）、`19dfbb9`（`legion/repel-bravo`，磁斥业务接入）、`5ecdd35`（`legion/repel-foxtrot`，`cardRepulsion.js` 与单测）、`ebc7372`（`legion/nav-foxtrot`，`boardNavigation.js` 与单测）。
- 合并提交：`8728eaa`（整合 Foxtrot 卡片磁斥纯函数与单测）、`d358fa4`（整合 Foxtrot 画板搜索与邻域纯函数与单测）、`0fad632`（`npm test` 接入两个新单测）。
- 未触碰 `main`、真实 `boards/` 与 `boards/.layout/`、4173 服务、根工作区原有未跟踪 `package-lock.json`；未推送。
- 依赖核查：`git diff 348a8ae -- package.json web/package.json` 仅 `package.json` 的 `test` 脚本追加 `web/test-boardNavigation.mjs` 与 `web/test-cardRepulsion.mjs`；`web/package.json` 无差异；无新增 lockfile，零新增外部依赖。

### 7.2 最终验收清单

- [x] **A · 搜索定位**：顶栏按钮与 `⌘F` 打开并聚焦 `.board-search-input`（提示 12 卡 / 16 线）；`AI` 命中 `1 / 5`（n1 节点 + 4 条连线），正文 `语料` `1 / 1`，标签 `并行` `1 / 2`，连线标签 `AI润色` `1 / 1`，端点 `方法设计` `1 / 4`，空态中文提示；`↑/↓/Enter/Shift+Enter` 循环 `1→2→1→5→1→5`；定位 n1 中心 (671.2, 398.4) 与面板不重叠且安全，定位 n12 中心 (735.0, 430.1) 距窗心 6px 无裁切；`Esc` 关闭并还焦 `.search-entry-btn`；IME 组合态拦截 Enter/Esc、结束后 60ms 内仍拦截、之后恢复；编辑态 `⌘F` 不抢焦点；`⌘K` 打开 12 项方案切换器；切到 `nav-second` 后面板关闭、命中清零、节点为 s1/s2，返回 `nav-demo` 正常。
- [x] **B · 局部聚焦**：未选时底栏入口禁用，单选启用；n5 统计 `上游 1 / 下游 2 / 无向 1`，中心 n5、直连 n4/n8 无向与 n6 下游，其余 8 卡与 13/16 条边弱化；点 n6 切换中心后统计 `上游 2 / 下游 1 / 无向 0`；中心 3px 实线、无向 2px 点线、下游 2px 实线，弱化卡 `saturate(0.28)`、弱化边 opacity `0.38`、弱化标签 `saturate(0.25)`；`Esc` 与聚焦条按钮退出；纯聚焦前后 `.arch.md`（sha256 `269c7706…`）与 `.layout.json`（sha256 `8c7f25d5…`）均未变化、视口不变；聚焦内搜索 n6 保持 n5 并隐藏聚焦条，搜聚焦外 n12 自动退出聚焦并定位可见（rect 638.6×382.2 在 1470×848 内）；切板自动清空。
- [x] **C · 缩略导航（MiniMap）**：默认收起且 DOM 不挂载 `.react-flow__minimap`，按钮 `aria-expanded=false`、`aria-controls=canvas-minimap`；展开后 `#canvas-minimap` 178×114、12 节点 + 视口框、`aria-pressed=true`；点击平移视口 `translate(0, 45)`→`translate(-445.8, 289.55)`；拖拽后 `translate(-816.631, 57.26)` 稳定不回弹；宣纸/雾铝/夜灯背景色 `#fcfaf5` / `#f9fafc` / `#1c1f25` 且变量随主题切换；390×844 下缩略图 126×86 位于 (10, 620)、底边 706，底栏顶 784，`overlapsDock=false`、`coversDockButtons=[]`，`scrollWidth=clientWidth=390`，顶栏 370×83。
- [x] **D · 流墨脉冲**：默认 `.arch-edge-flow` 0、脉冲组 0、墨动画 0、选中边 0；悬停卡片 n7 邻边 3 条错峰首现 2/97/160ms；悬停连线单次 1 条（2 层、inkSweep 1.02s）；键盘焦点 `:focus-visible` 触发 1 条；选中连线 forward 2 层 `inkCycleSweep 3.4s infinite`、both 4 层 `inkCycleA/B 5.4s` 两道交替、none 4 层 `half-left/right` 自中点向两端扩散；`nav-hub` 聚焦 12 边 34 次采样峰值并发 10 = 上限 `capHit=true`、离开后归 0；拖动前悬停 4 条→按住期间 3 条循环、松手 0 条；`prefers-reduced-motion: reduce` 下脉冲 0，保留悬停静态描边 3 条（2px、opacity .72）、选中边 2.5px 原色、聚焦标记 3 处；三主题脉冲核心色 `#2c5f5d` / `#2b59c3` / `#c99c5d`。
- [x] **E · 磁斥防重叠（8 项）**：① 单卡进入抵抗区间距 39.4px、邻卡轻推 +1.23px，继续推入推开 +40.02px，松手 a|b 净距 25.67px、重叠 0、c 位移 0；拖动卡 `transition: none`，被推卡 `transform 260ms cubic-bezier(0.22, 1, 0.36, 1)`。② 多选 e/f 同步 +244.9px，组内相对间距 360→360 不变，g 被推开 +102.57px，远端 a 不动，终态重叠 0、最小间距 25.67px。③ 长标题使 a 高度 88.49→234.07（+145.58），c 下移 +38.02px，a 锚点位移 0，最小间距 23.95px、重叠 0；对照形态宽 232→372，b 右移 +76.02px，最小间距 24.02px、重叠 0，textarea 111 字焦点保留。④ 批量左对齐 a/b/c 的 x=80（极差 0）、列间距 31.51px、d 不动、重叠 0。⑤ 一键整理与自动排版均重叠 0（整理最小间距 24.86px、缩放 54%；自动排版最小间距 26.2px、缩放 60.2%）。⑥ 连按 4 次 Tab 卡片 2→6、连线 0→4、重叠 0、最小间距 85.88px、无报错。⑦ 打开重叠旧板出现提示「检测到 1 处卡片重叠，已自动弹开，可按 ⌘Z 还原」，a(120,140)/b(120,252.02)/c(860,460) 间距 23.53px；`⌘Z` 还原 b(120,190)、重叠面积 8929.68，c 不动。⑧ `reduce` 下 `is-repelling` 计算样式 `transition: none / 0s`、节点动画 0，推力中最小间距 24.02px 重叠 0，松手后 25.67px 重叠 0，a/b 分别 +134.9/+32.57px。
- [x] **静态导出（SVG & PNG）**：在点阵、宣纸、n5 聚焦（中心）、n6 搜索高亮、搜索面板打开、MiniMap 展开 12 节点、DOM 有 5 个脉冲组、注入 n4 `is-repelling` 与 n8 `is-resisting` 的状态导出。SVG `nav-demo.svg` 36,793 字节（sha256 `9661d66c…`），12 节点 / 16 边 / 15 箭头 / 9 标签；`arch-ink-pulse`、`ink-pulse-layer`、`arch-edge-flow`、`search-hit`、`focus-bar`、`局部聚焦`、`minimap`、`is-repelling`、`is-resisting`、`is-export-static`、`animation/@keyframes/<animate>` 出现次数均为 0；含节点标题文本；后台为 `<pattern width="22">` + `circle r=0.7`。PNG `nav-demo.png` 699,256 字节，签名有效，3448×1634、8bit、colorType 6；650×190 像素采样众数 `rgb(243,239,230)` = `#f3efe6`，32 种颜色，229 个采样点偏离底色、点阵存在；两次导出后瞬态类均恢复且 `.is-export-static` 计数 0，导出提示成功。
- [x] **既有回归与三主题/390**：Markdown 卡片渲染富文本（h2、strong、em、del、code、mark、link、quote、hr、2 项有序列表、3 项无序列表、2 个任务勾选其中 1 项完成、无 script）全部通过。连线 `n6->n7` 拖弯预览/提交路径变化并落盘 `edgeBends: {dx:120.46, dy:135.51}`，既有 `n3->n6` 弯折保留，`⌘Z` 后路径回到原 d 且新弯折移除。四档底纹均正常：点阵 circle×1、细方格 path×1、十字 path×1、纯色不挂载背景，切回点阵持久化 `dots`。三主题实测对比度：宣纸边 3.23 / 标题 16.13 / 正文 7.67 / 标签 7.67；雾铝边 3.17 / 标题 17.63 / 正文 7.68 / 标签 7.35；夜灯边 4.14 / 标题 13.14 / 正文 6.93 / 标签 7.18（文字均 ≥4.5:1、连线均 ≥3:1）；三主题桌面与 390px 截图齐全，390px 三主题 `scrollWidth=390` 无横向溢出。
- [x] **性能快照（60 节点 / 180 边，`bench-dense`，zoom 0.42）**：拖动 n29 1.65s 采样 114 帧，中位 16.7ms、p95 18.6ms、最大 33.3ms、>20ms 2 帧、>33ms 0 帧、约 59.9fps，long task 2 次（50ms×2，总 100ms）；标题输入 14 字 281ms 采样 35 帧，中位 16.7ms、p95 18.5ms、最大 18.6ms、>20ms 0 帧、long task 0。
- [x] **自动化与构建**：整合后 `npm test` 全绿（核心 61 断言组、卡片 63 项、连线/落位/批量/选区/偏好/背景/标签等价/状态去重等既有项全部通过；新增画板导航 23 项、磁斥 13 项通过）；`npm run build:web` 成功。
- [x] **证据归档**：`results-A-search.json`、`results-B-focus.json`、`results-B-focus-supplement.json`、`results-C-minimap.json`、`results-D-pulse.json`、`results-D-reduce.json`、`results-E1-repel.json`、`results-E2-repel.json`、`results-F-export.json`、`results-G-regression.json`、`results-H-performance.json` 及对应 A–H 截图、`F-export-state.svg`、`F-export-state.png` 均保存在 `.tmp/legion-final-charlie-evidence/`。

### 7.3 边界说明

- 浏览器交互与帧率数据来自 ego-browser Chromium 本机隔离环境单轮采样；未做 Safari/Firefox 实机与真实中文输入法键盘整轮确认（IME 用 CompositionEvent + isComposing 事件级验证）。
- 收尾动作按终验指令执行：停止 4397 临时服务、关闭 ego-browser 任务空间，删除临时虚构样板、临时软链与 `.tmp/legion-final-charlie` 工作树，仅保留 `.tmp/legion-final-charlie-evidence/`；根分支快进后另跑 `npm test` 与 `npm run build:web` 复核。
