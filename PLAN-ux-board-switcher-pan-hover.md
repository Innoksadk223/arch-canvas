# 三项体验优化计划：记住上次打开的图 + 方案切换器 + 移动模式悬停联动

工作目录：`/Users/uzxzander/ArchCanvas`
基线：`main` 分支 `480749f`

## 任务边界

1. **记住上次打开的方案**
   - 服务端在 `boards/.layout/_ui-state.json` 持久化 `lastBoardId` 与 `recentBoardIds`，提供 `GET/PUT /api/ui-state`；新建、复制、删除方案时保持状态一致；不改变 `GET /api/boards` 的现有数组契约，不污染 `listBoards` 与布局清理。
   - 前端 `useBoardStore` 双写 `localStorage` 与服务端；首次进入 / `reloadBoards()` 选择顺序：URL hash/query → 服务端 `lastBoardId` → `localStorage` → 列表第一张；失效 ID 自动回退并立即清理。
2. **方案切换器**
   - 顶栏左侧横向标签改为「当前方案触发按钮 + 方案操作按钮」。
   - 点击触发器或 `Cmd/Ctrl + K` 展开锚定浮层：搜索过滤、垂直滚动列表、当前项标记、最近打开/更新时间排序、键盘导航、底部新建入口与快捷键提示；兼容三套主题与窄屏。
3. **移动模式悬停联动**
   - 移动模式（含空格临时抓手）下连线与关系标签双向悬停高亮恢复；拖动平移时清空悬停。
   - 移动模式在连线/标签上只保留抓取光标，点击/双击不进入编辑、不选中边、不复位弯折；按住拖拽可平移画布。
4. **非目标**
   - 不改 `.arch.md` 语义格式与连线几何算法；不改导出、AI 源码、保存位置、关闭服务等既有功能；不 push。

## 根因分析

### 任务 1：上次打开的图没有记住

- 前端只在 `localStorage` 的 `arch-canvas:last-board` 记录方案 ID；`localStorage` 按 origin（协议 + 主机 + 端口）隔离，换端口 `4173/4178`、换 `localhost/127.0.0.1`、换浏览器或清缓存后初始值丢失，只能落到排序第一张。
- 方案列表为空或清空画布时只清理了部分路径：初始加载遇到空列表不会重写 `localStorage`，残留的旧 ID（如 `board-my6wfclm`）会一直留在 Chrome 存储中；而且服务端没有记录，无法跨入口纠正。
- 删除/外部删除后的回退只更新了 `loadBoard` 路径；缺少服务端统一状态与删除回退，多个入口看到的上次方案可能不一致。
- 前端存在「界面是 A 图，记录停在 B」的可能：`reloadBoards()` 在当前 doc 仍有效时不重写持久化；初始选择与异步 SSE `board.created` 等路径缺少统一的持久化入口。

### 任务 2：图一多标签栏难用

- `TopBar.jsx` 用 `.tabs-wrap` 横排渲染全部方案按钮，每项 `.tab-title` 最大 176px，且容器 `overflow-x: auto`；4 张以上标题即截断，10~30 张只能横向滚动，既看不全也难以定位。

### 任务 3：移动模式悬停联动失效

- `app.css` 中 `.arch-flow.is-pan-mode .react-flow__edge { pointer-events: none !important; }` 让连线组完全收不到鼠标事件，React Flow 的 `onEdgeMouseEnter` 不触发。
- `Canvas.jsx` 的 `handleEdgeMouseEnter` 在 `isPanModeRef.current` 时直接 `return`；且 `useEffect` 在 `isPanMode` 变为 true 时调用 `clearHoveredEdgeId()`，切到移动模式即清空悬停。
- `EdgeLabelRenderer` 里的 `.edge-label-pill` 仍可接收悬停，但 `ArchEdge` 的点击/双击/`onMouseDown` 处理未区分移动模式；`Canvas` 只在 `isPanMode` 时做 capture 拦截，需确认标签与连线路径上的拖拽不会卡住画布平移。
- 现状 `isPanning` 在 pointerdown 就置 true，若按 `isPanning` 清悬停会把单击误判为拖拽；应在真正越过拖拽阈值开始平移时进入 `isPanning` 并清悬停。

## 执行步骤

- [x] 1.1 服务端 `server/index.mjs`：新增 UI 状态读写/校验/回退/串行写队列，`GET/PUT /api/ui-state`，新建/复制/删除与外部删除同步更新，确保不进入 `listBoards`。
- [x] 1.2 前端 `web/src/api/client.js` 增加 `getUiState/updateUiState`；新增 `web/src/utils/boardPrefs.js`（URL 解析、初始方案选择、排序、过滤）。
- [x] 1.3 `web/src/hooks/useBoardStore.js`：统一 `persistLastBoard`，`loadBoard`/`clearBoardState`/`reloadBoards`/`retryLoad`/`recoverRemovedCurrentBoard` 全链路一致；暴露 `recentBoardIds`。
- [x] 1.4 测试：`server/test-core.mjs` 增加 UI 状态读写、重启不丢失、删除回退、不污染 `listBoards`；新增 `web/test-boardPrefs.mjs` 覆盖选择优先级与失效 ID 回退，并接入 `npm test`。
- [x] 2.1 `TopBar.jsx`：改为触发器 + 浮层方案切换器（搜索、列表、排序、键盘导航、空状态、新建入口、`Cmd/Ctrl + K`、焦点归还），保留原有四个操作按钮与右侧工具区。
- [x] 2.2 `Icons.jsx` 增加所需图标；`app.css` 增加切换器与浮层样式，适配三套主题与窄屏。
- [x] 3.1 `Canvas.jsx`：移除移动模式清空悬停的副作用；`isPanning` 改为拖拽阈值触发并清理悬停；放开 `handleEdgeMouseEnter`；确保 capture 拦截在连线/标签上仍可平移。
- [x] 3.2 `ArchEdge.jsx`：移动模式下禁止点击/双击/弯折/`mousedown stopPropagation`，保留悬停联动；`app.css` 调整连线/标签 pointer-events 与 grab/grabbing 光标。
- [x] 4.1 运行 `npm test`、`npm run build:web`，重启 `127.0.0.1:4173`，验证 `/api/health` 与首页加载最新产物。
- [x] 4.2 浏览器实测三项体验（切换器/记住方案/移动模式悬停与平移），清理临时文件，更新本计划勾选并 commit。

## 验收清单

- [x] `GET /api/ui-state` 返回 `lastBoardId` 与 `recentBoardIds`；`GET /api/boards` 仍是 `{ boards: [...] }` 且不含 `_ui-state`。
- [x] 服务重启后 `lastBoardId` 保留；删除最后打开的方案自动回退到有效方案且清理死 ID。
- [x] 前端切换 / 新建 / 复制 / 删除 / SSE 外部同步后，`localStorage` 与服务端状态始终与当前画布一致；换端口或换主机仍能恢复上次打开的方案。
- [x] 顶栏显示当前方案名、当前卡片数、方案总数与展开箭头；操作按钮齐全。
- [x] 点击触发器或 `Cmd/Ctrl + K` 打开浮层并自动聚焦搜索；标题/ID/描述实时过滤；无结果有空状态与新建入口。
- [x] 列表垂直滚动、当前项高亮带勾选、按最近打开/最近更新排序；`↑/↓/Enter/Esc` 完整可用，外部点击/Esc 关闭并归还焦点。
- [x] 移动模式下悬停连线或关系标签双向高亮（含汇合组）；拖拽平移时清空高亮。
- [x] 移动模式在连线/标签上点击/双击不进入编辑、不选中边、不复位弯折；按住拖拽可平移；光标始终为 grab/grabbing。
- [x] 三套主题与窄屏视觉正常；现有测试全部通过并补充新测试通过。
- [x] `npm run build:web` 成功，4173 服务重启后 `/api/health` 200 且首页引用最新构建资产。
- [x] 工作区无临时脚本/垃圾文件；改动已 commit（未 push）。

## 执行记录

- **根因复核**：确认原实现只写 `localStorage`（按 origin 隔离），换端口 / 换主机 / 换浏览器即丢失；初始空列表不清理残留死 ID；服务端无持久化状态，删除/外部删除后的回退缺少统一兜底；`reloadBoards()` 当前 doc 有效时不重写持久化。另确认移动模式悬停失效来自 `.arch-flow.is-pan-mode .react-flow__edge { pointer-events: none !important; }` 与 `handleEdgeMouseEnter` 的 `isPanModeRef` 早退、`isPanMode` 切换清空悬停。
- **测试**：`npm test` 全通过：服务端 59 项断言组（含新增 UI 状态读写/重启保留/删除回退/不污染 listBoards 3 项）、卡片类型 62 项、连线布局 15 项、方案偏好 6 项。
- **构建**：`npm run build:web` 成功，产物 `web/dist/assets/index-BABJq2ql.js`（817.98 kB）与 `web/dist/assets/index-BCtv2PTR.css`（124.44 kB）。
- **服务**：`scripts/launch-arch-canvas.sh` 启动（`ARCH_CANVAS_OPEN_BROWSER=0`），PID `73780`，`GET /api/health` 返回 200，首页引用最新资产；`GET /api/ui-state` 返回当前状态。
- **浏览器实测**：触发按钮显示标题/卡片数/共 5 份；点击与 `Cmd+K` 打开并聚焦搜索；搜索大小写不敏感、空状态与新建入口正常；`↑↓/Enter/Esc` 与焦点归还正常；切换方案后 `localStorage` 与服务端一致；清空 `localStorage` 刷新与换 `localhost:4173` 均从服务端恢复上次方案；390px 窄屏浮层不越界；移动模式（含空格临时抓手）悬停连线/标签（含 2 路汇合组）双向高亮、光标 grab、拖动 grabbing 且清空悬停、点击/双击不进入编辑/不选中、从标签与连线抓取带拖拽可平移画布；选取模式点击标签编辑回归正常；宣纸/夜灯主题视觉正常。
- **收尾**：删除本轮 `.tmp/ux-*.png` 截图；工作区只保留本次改动与既有未跟踪计划文档。

---

## 第二轮：审美与交互精细打磨（v2）

工作目录：`/Users/uzxzander/ArchCanvas`
基线：`main` 分支 `1358264`

### 任务边界

1. **疑似同步黄灯 Bug 排查**
   - 核查 `fs.watch` 是否把 `_ui-state.json` 写入误判成方案外部修改并广播 SSE；在 watcher 中显式忽略 `_ui-state.json` 及任何下划线开头（以及点开头/带路径分隔符）的元数据文件。
   - 服务端补测试：写 UI 状态与下划线元数据文件不会产生任何 `board.*` SSE 事件。
2. **顶栏触发器**
   - 触发器只保留当前方案标题、卡片数微胶囊、精致下拉箭头（展开弹簧旋转 180°）；移除「共 N 份」，总数移入浮层搜索栏右侧。
   - 方案 ≥2 份时下拉箭头带克制的呼吸微底/边框；hover 材质抬升，active 微缩回弹；操作按钮降明度、hover 提亮 + 轻弹簧缩放；触发器与操作按钮间保留发丝分隔线；保留双击重命名与右侧紧凑操作。
3. **多图切换浮层**
   - 展开/退出双态物理弹簧动效（220ms 进入、130ms 退出后再卸载）；快速连续开关与 Esc 焦点归还无竞态；前 8 项 16ms 交错上浮淡入，`prefers-reduced-motion` 全禁用。
   - 列表滑动高亮底板（基于 `offsetTop`/`offsetHeight` 的内容坐标系，`translate3d` + `height` + `--ease-spring-soft`），鼠标/键盘移动丝滑跟随。
   - 搜索栏聚焦态底线与图标变色；右侧无搜索词显示总数 + 微键帽，有搜索词显示匹配数 + 圆形清空按钮。
   - 无搜索词且列表 ≥2 项时分「当前查看 / 其他方案」轻分组；搜索时显示「匹配结果 · N」。
   - 单行方案卡片左右两栏不对称：左侧标题+可选单行描述；右侧等宽卡片数（当前项 accent + 极小对勾）+ 相对时间；当前项左侧 2.5×14px accent 竖线 + 通透 accent 微染；高亮非当前项淡入 `↵` 线索。
   - 底部栏新建按钮 hover 浮底 + PlusIcon 顺时针 90° 弹簧旋转、按压回弹；快捷键提示改用 `<kbd>` 小键帽。
4. **Optimistic UI**
   - 切换器点击另一方案时立即乐观更新顶栏标题与卡片数并进入 `is-switching` 轻柔微光态，同时收起浮层；失败自动回滚并显示既有错误提示；不污染已确认 `doc`、不触发误保存。
5. **移动模式悬停复查**
   - 三套主题下连线/关系标签悬停的描边、底色、外圈光晕对比清晰克制；标签位置尺寸零抖动；开始平移瞬间悬停干净收起无闪烁。
6. **非目标**
   - 不引入外部动画/组件库；不改 `.arch.md` 语义格式、连线几何、导出、AI 源码、保存位置、关闭服务等既有功能；不 push。

### 执行步骤

- [x] R2-1 排查并加固 `server/index.mjs` watcher 忽略规则；`server/test-core.mjs` 增加 UI 状态写入无 SSE 误报回归测试。
- [x] R2-2 `TopBar.jsx` 触发器信息气味重排、多份线索呼吸微底、hover/active 材质与弹簧反馈；`.tab-actions` 发丝分隔与按钮触达态。
- [x] R2-3 浮层动效状态机：220ms 弹簧入场、130ms 退出保留后卸载、快速开关/Esc 焦点归还无竞态、前 8 项 stagger；`prefers-reduced-motion` 降级。
- [x] R2-4 浮层列表滑动高亮底板；搜索栏动态状态与聚焦反馈；轻分组；两栏不对称方案卡片；当前项通透微染 + 竖线指示；高亮 `↵` 线索；底部栏与 `<kbd>` 键帽。
- [x] R2-5 `useBoardStore.switchBoard` 返回结果；`TopBar` 乐观显示与失败回滚、`is-switching` 微光态，不污染 `doc` 与保存循环。
- [x] R2-6 移动模式悬停三主题实测与必要样式微调（对比度、零抖动、平移瞬间清悬停）。
- [x] R2-7 `npm test` + `npm run build:web`，重启 4173 并校验 `/api/health` 与静态产物版本。
- [x] R2-8 真实浏览器验证（乐观切图、浮层进出动效与滑动高亮板、无外部更新误报、三套主题、390px 窄屏无溢出），清理 `.tmp` 截图，勾选本计划并单独 commit（不 push）。

### 验收清单（第二轮）

- [x] watcher 显式忽略 `_ui-state.json` 与下划线开头元数据文件；写 UI 状态不产生 `board.*` SSE；回归测试通过。
- [x] 触发器仅显示标题 + 卡片数微胶囊 + 箭头；浮层搜索栏右侧显示 `共 N 份` + `⌘K` / `匹配 M / N` + 清空按钮。
- [x] 触发器 hover/active 与箭头旋转、呼吸微底；操作按钮默认降明度、hover/active 弹簧反馈；发丝分隔线可见。
- [x] 浮层展开 220ms 弹簧、退出 130ms 保留后卸载；快速开关与 Esc 焦点归还正常；前 8 项 stagger 且 reduced-motion 禁用。
- [x] 滑动高亮底板随鼠标/键盘/滚动丝滑跟随、不偏移。
- [x] 分组标签与两栏卡片层次清楚；当前项 accent 竖线 + 通透微染 + 对勾；高亮非当前项出现 `↵`；底部按钮与 `<kbd>` 提示到位。
- [x] 点击另一方案立即乐观更新顶栏并在失败时回滚；`doc`、保存与外部同步状态不受污染。
- [x] 移动模式三套主题悬停清晰克制、标签零抖动、平移开始瞬间悬停干净收起。
- [x] 三套主题与 390px 窄屏无溢出；`npm test`、`npm run build:web`、4173 健康检查与最新静态产物通过；`.tmp` 截图清理；单独 commit 未 push。

### 执行记录（第二轮）

- **疑似黄灯 Bug 排查**
  - `fs.watch` 回调只认 `boards` 根目录的 `.arch.md`，`_ui-state.json` 位于 `.layout/` 且不匹配后缀；为防跨平台/递归监听误判，新增 `isMetaFileName` 明确跳过下划线/点开头文件，并在 `listBoardIds` 与 `watchableBoardId` 共用，`_ui-state.json` 与 `_meta-probe.arch.md` 不再进入方案列表或 watcher。
  - 新增回归测试：SSE 连接保持期间执行 `PUT /api/ui-state`、直接改写 `boards/.layout/_ui-state.json`、写入并删除 `boards/_meta-probe.arch.md`，等待两个防抖窗口后 `board.*` 事件数为 0；元数据文件存在时列表也不含 `_meta-probe`。
  - 另查明实机黄灯的真实来源：`useBoardStore.handleSseEvent('hello')` 在断线重连时先无条件 `setPendingExternal` 再比对 revision，服务重启/网络抖动会短暂亮黄灯。现改为 `checkExternalOnReconnect` 静默 `getBoard`：仅服务端 revision 确实不同才走外部更新流程，一致则保持「已与文件同步」。
  - 真实浏览器重启实测：页面在服务停机期间显示 `连接中断，重连中…`（t≈989ms），服务恢复后直接回到 `已与文件同步`（t≈5515ms），全程 `yellowSeen: false`；页面内写入 UI 状态前后 `sync-pill is-saved` 不变。
- **顶栏触发器**
  - 触发器只显示标题（13px / 620 / 最大 260px）+ `12 卡` 等宽胶囊 + 箭头；移除「共 N 份」；≥2 份时箭头带 20px 呼吸微底/边框（`caretHintBreath` 3.8s），展开旋转 180° 走 260ms `--ease-spring`。
  - 实测 hover：背景 `rgb(252,250,245)`、边框 `rgba(45,41,34,0.17)`、`--shadow-xs` 已生效；字体 `font-weight:620`、`font-size:13px`、`max-width:260px`。操作按钮默认 `rgb(131,124,112)`（`--ink-3`），hover `transform: scale(1.04)` 且提亮为 `--ink-1`，active `scale(0.94)`；`.tab-actions` 发丝分隔线保留。
  - 双击触发器打开重命名对话框（实测 dialog 正常，浮层立即卸载）。
- **浮层动效与交互**
  - 进出双态：进入 `boardSwitcherIn 220ms var(--ease-spring-soft)`（`translateY(-6px) scale(0.975)` → `0/1`，`transform-origin` 随 `data-placement` 切换 top/bottom left）；退出 `boardSwitcherOut 130ms ease-out forwards`（`opacity: 1→0`、`translateY(-4px) scale(0.985)`）。
  - 实测 Esc 后：+45ms 仍为 `is-closing` 且 `opacity≈0.796`、`scale≈0.997`、`translateY≈-0.82px`；+155ms 面板已卸载；焦点在关闭瞬间回到触发器。关闭后 35ms 内 `Meta+K` 重开：+20ms 移除 `is-closing` 且聚焦搜索框，+240ms 仍保持打开（关闭定时器被清除）。
  - 前 8 项 stagger：Web Animations 实测第 1 项 delay 0ms、第 2 项 16ms，时长 180ms；`prefers-reduced-motion: reduce` 下 `panelAnims=0`、所有 item `animations=0`，roving transition 仅保留 opacity/背景/边框，退出仍有 130ms 状态（+30ms `opacity≈0.58`，+180ms 卸载）。
  - 滑动高亮背板基于 `offsetTop`/`offsetHeight`，实测与活动项垂直误差 <0.5px；列表 `scrollTop=13.5` 后仍对齐；键盘连按 `↓` 到底部自动滚动且对齐，非当前项 `↵` 线索出现。
- **浮层布局与层次**
  - 搜索栏右侧无词显示 `共 5 份` + `⌘K` 键帽；输入 `prompt` 显示 `匹配 1 / 5` + 圆形清空按钮；无结果显示 `匹配结果 · 0` + 空状态与新建入口；清空后恢复分组。
  - 无搜索词且 5 份方案时出现「当前查看 / 其他方案」分组；搜索时仅「匹配结果 · N」。当前项左侧 2.5×14px accent 竖线 + `color-mix(accent 10%)` 微染 + 24% 透明边界，无闷灰底框；右侧 `12 卡` + 对勾（当前）/相对时间。
  - 三套主题实测 roving 当前项：宣纸 `color(srgb 0.173 0.373 0.365 / 0.1)` / 边界 `/0.24`；雾铝 `0.169 0.349 0.765 / 0.1`；夜灯 `0.788 0.612 0.365 / 0.1`；均无横向溢出。
  - 底部新建按钮 hover：背景变 accent-soft、图标旋转 90°（`matrix(0,1,-1,0,0,0)`）、active `scale≈0.94`；右侧 `<kbd>` 键帽提示在 390px 下完整显示不溢出。
- **Optimistic UI**
  - 延迟目标的 `GET /api/boards/board-mxw1h87r` 700ms：点击后 +70ms 顶栏已显示 `prompt-translator / 12 卡`，触发器带 `is-switching`，浮层处于 `is-closing`；+420ms 仍保持乐观态；数据返回后类名清除并写入 `PUT /api/ui-state`，全程无任何 `PUT /api/boards/*`（未污染 `doc` 与保存循环）。
  - 目标返回 500（延迟 450ms）：+70ms 已乐观显示 Alma 且 `is-switching`；失败后顶栏回滚为 `prompt-translator`，同步标签不变，画布错误横幅「读取方案失败：模拟读取失败」与 toast 出现，当前节点内容不变。
- **移动模式悬停复查**
  - 三套主题下悬停 pill 与对应连线：边框变为主题 accent（宣纸 `rgb(44,95,93)`、雾铝 `rgb(43,89,195)`、夜灯 `rgb(201,156,93)`），底色为 accent-soft-strong，外圈保留约 3.5px accent-soft 光晕；连线 `stroke-width≈2.05px`；标签 `getBoundingClientRect` 悬停前后完全一致（`sameRect: true`），零抖动。
  - 从标签按住拖拽：第一段位移后 `hovered=0`、`isPanning=true`、光标 `grabbing`、无编辑器/无弯折；后续 8 段移动持续保持 `hovered=0`、`editor=0`、`bending=0`；松开后光标回 `grab`，鼠标回到标签上悬停自然恢复。
- **三套主题与窄屏**
  - 宣纸 / 雾铝 / 夜灯浮层与触发器截图检查通过；390px 宽实测面板 `x=10, w=370, right=380`，`bodyOverflow=false`、`panelOverflowX=false`、`footerOverflow=false`，搜索无结果时长查询也不溢出；`⌘K` 键帽在窄屏保留（宽 24px）且输入框仍有 248px 宽。
- **测试与构建**
  - `npm test`：服务端 60 项断言组全部通过（含新增 UI 状态/元数据无 SSE 误报测试）；卡片类型 62 项；连线布局 15 项；方案偏好 6 项。
  - `npm run build:web` 成功：`web/dist/assets/index-BS7ElKn7.js`（822.02 kB）与 `web/dist/assets/index-CePDccLP.css`（132.18 kB）。
  - 重启 `127.0.0.1:4173`（PID `40852`）：`GET /api/health` 200；首页引用最新 JS/CSS；`/api/ui-state` 保留 `lastBoardId: alma-memory-arch`；`/api/boards` 返回 5 份方案且不含下划线元数据。
- **收尾**：删除本轮 `.tmp/r2-*.png`；工作区仅保留本次修改与既有未跟踪计划文档；单独 commit 到 `main`（不 push）。

---

## 第三轮：排版细节精修（v3）

### 任务边界

- 修复长日期与左侧描述贴死/微重叠：左右两栏 gap 14px；左侧主区 `flex: 1 1 auto; min-width: 0; overflow: hidden;`，描述块级单行省略；右侧元数据列 `flex: none; white-space: nowrap; text-align: right;` 且列宽足以容纳最长日期。
- 右侧新增固定 18px 等宽状态槽位：当前项显示 accent 对勾，非当前高亮项在同槽位淡入 accent 回车标识（11.5px），普通项透明占位；每一行卡片数与更新时间右边缘像素级对齐，悬停不位移。
- 顶栏卡片数胶囊：数字与「卡」之间 gap 2px，内边距调为 `2px 7px`。
- 不引入新依赖，不改除上述排版外的视觉与交互逻辑。

### 执行步骤与验收

- [x] 调整 `TopBar.jsx` 行结构：主信息区 + 右侧复合列（元数据列 86px + 固定 18px 状态槽位），对勾 / 回车 / 空占位共用同一槽位。
- [x] 调整 `app.css`：item gap 14px、主区 overflow hidden、描述 block+ellipsis、side 86px 右对齐、状态槽 18px、↵ 11.5px accent 淡入、移除窄屏隐藏状态槽的旧规则。
- [x] 调整顶栏 `.board-switcher-count`：`gap: 2px`、`padding: 2px 7px`，去除 unit 的额外 margin-left。
- [x] 实测桌面与 390px 窄屏：所有行 count/time 右边缘一致、状态槽同宽同 x；长日期行 desc 与右列间距 14px；无横向溢出。
- [x] `npm test`、`npm run build:web` 通过；重启 `127.0.0.1:4173` 后健康检查与最新资产通过；清理 `.tmp/r3-*.png`；单独 commit（不 push）。

### 执行记录（第三轮）

- 桌面实测（宣纸，浮层展开）：5 行 `countRight = timeRight = 428`、`statusLeft = 434`、`statusRight = 452`、`statusWidth = 18`；所有行 `mainGapToRight = descGapToRight = 14`；`cleanup 按任务收尾流程` 的 `descRight = 328`、`rightLeft = 342`，长日期宽 83.43px 完整落在 86px 元数据列内。
- 悬停第 3 行（非当前项）：该行 `enter` `opacity: 1`、`translateX: 0`、`font-size: 11.5px`、颜色 `--accent`；当前项对勾 12px `rgb(44,95,93)`；所有行卡片数/时间右边缘仍为 428，无横向位移。
- 390px 窄屏：`panelOverflowX=false`、`bodyOverflow=false`、`itemOverflow=false`；长日期行 descRight=240、rightLeft=254（间距 14px），所有行 `countRight=timeRight=340`、状态槽右边缘 364、槽宽 18。
- 触发器卡片数胶囊：计算样式 `gap: 2px`、`padding: 2px 7px`，数字与「卡」实际间隙 2px。
- 构建产物：`web/dist/assets/index-C0-I6Q51.js`（822.11 kB）与 `web/dist/assets/index-CNRhD0vU.css`（132.54 kB）；`npm test` 服务端 60 项断言组、卡片类型 62 项、连线布局 15 项、方案偏好 6 项全部通过。
- 重启 `127.0.0.1:4173`（PID `60976`）：`GET /api/health` 200，首页引用最新 `index-C0-I6Q51.js` / `index-CNRhD0vU.css` 且均返回 200；`/api/ui-state` 保留 `lastBoardId: alma-memory-arch`。
- 收尾：已删除 `.tmp/r3-*.png` 截图；工作区仅保留本次修改与既有未跟踪 PLAN 文档。
