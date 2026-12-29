# PLAN · 画板三主题、背景与连线精修（Bravo + Foxtrot）

基准：`main` @ `7c79ae5`（已核实）。本项目在独立 worktree `.tmp/legion-bravo`、独立分支 `legion/bravo`，不读写 `~/ArchCanvas/boards` 与 `.layout`，不碰 4173 端口，不推送。

## 范围

### Bravo（本轮）
- 画布背景：点阵（默认）、细方格、十字、纯色；本地记忆、即时切换、失败回滚提示、同构缩略预览；保留三主题材质与既有功能。
- 外观入口：顶栏右侧弹出式面板，不新增常驻栏。
- `Canvas.jsx`：只改背景与背景切换，背景独立提交后不再写该文件，交由 Foxtrot 接手。
- 样式与组件：三主题层级（字重/明度/间距）、工具栏主次不对称、hover/active/focus-visible/选中/禁用态、按压约 80ms、切换约 160–220ms、减弱动态取消位移回弹。
- 连线：选中态箭头/线身/引导线/标签一致；线标签易命中且联动；导出背景与页面所选背景一致。
- 去重：抽取共用焦点陷阱、锚点弹层、滑动药丸逻辑；合并重复 CSS；清理组件重复逻辑。不压行、不删效果。
- 验证：单测、构建、隔离端口实拍三主题 + 背景 + 选中连线，留存证据。

### Foxtrot（后续）
- 接手 `Canvas.jsx`（Bravo 背景提交后）：连线/标签布局与状态整合、几何与状态文件优化。
- 负责标签布局、状态与几何文件（`labelLayout.js`、`useBoardStore.js`、`edgeGeometry.js` 等）；Bravo 不触碰。
- 与 Bravo 共用三主题 token 与组件边界，不改变既有 DSL 与画板数据契约。

## 步骤
- [x] 1. 隔离 worktree、基线计数与单测/构建基线
- [x] 2. 研究：modern-web-guidance、prompt-translator 配色 Wiki、AnySearch 实查设计参考（仅借交互，不加依赖）
- [x] 3. 隔离端口 + 虚构样板，ego-browser 实拍基线（三主题）
- [x] 4. 背景偏好纯函数模块 + 缩略预览外观入口 + Canvas 背景（独占阶段）
- [x] 5. 背景独立提交并回报 hash，交出 Canvas.jsx
- [x] 6. 导出背景同构、选中箭头/线身/标签状态一致、命中与对比度修正
- [x] 7. 共用焦点陷阱/弹层/滑动药丸逻辑 + 重复 CSS 合并 + 行数记录
- [x] 8. npm test、npm run build:web、三主题复测实拍并与基线对比
- [x] 9. 提交独立分支、整理证据路径、交接报告

## 验收
- 四种背景可切换、即时有过渡、本地记忆、存储失败回滚并提示；刷新后保持。
- 三主题正文对比度 ≥ 4.5:1；卡片为视觉焦点；不新增常驻栏。
- 交互态完整可见，按压约 80ms，切换 160–220ms，`prefers-reduced-motion` 取消位移回弹。
- 箭头沿切线、方向清楚；线标签联动且命中区充足；保留拖弯、避让、三种方向。
- 导出 SVG/PNG 背景与画布所选背景一致；选中箭头与线身状态一致。
- `npm test` 全绿、`npm run build:web` 成功；生产源码行数下降且不压行、不删效果。
- 证据保留于 `.tmp/legion-bravo-evidence/`，不清理待复核。

## 边界
- 不碰：`useBoardStore.js`、`labelLayout.js`、`edgeGeometry.js`、`edgeHover.js`、`nodePlacement.js`（Foxtrot 标签布局/状态/几何）；不读写真实 boards/.layout；不碰主分支与 4173；不推送。

## 记录
- 分支：`legion/bravo`；worktree：`.tmp/legion-bravo`（自 `7c79ae5` 起）。
- 背景独立提交：`6eaf60c`；此后 `Canvas.jsx` 零改动，交还 Foxtrot。
- 证据目录：`../legion-bravo-evidence/`（`research/`、`baseline/`、`after/`、`final/`、`REPORT.md`）。
- 隔离样板服务：`http://127.0.0.1:4187`（仅使用 worktree 内虚构样板 `boards/`）。

## 设计师校样（d61dddd 之后）
- [x] 100% 试排：卡标题 18px/600/1.38（字距 0.01em）；正文 14px/400/1.6；关系标签 12.5px/500/1.4（圆角 8px）。
- [x] 字体：`-apple-system`（SF Pro）优先显示西文与数字，中文回落 PingFang SC；实测标题西文数字 26 字形走 `.SF NS`、中文 14 字形走 PingFang SC Semibold；正文 9 字形 PingFang SC Regular + 24 字形 `.SF NS`。
- [x] 长标题换行：编辑态与展示态均为 18px/600/24.84px、宽 198px、高 74.5px（三行一致）；导出读取同一 DOM 计算样式。
- [x] 4px 节奏与收角：卡片内边距 16px、圆角 16px（想法卡 18px）；顶栏/底栏间距 4/8/16px；按钮 8px；弹层 16px、外观面板内项 8px 同心；关系标签/顶栏按钮/主题切换器不再滥用胶囊。
- [x] 层级退后：默认连线 1.6px / 透明度 0.24（选中 2.5px + 柔光 + 流光线宽差）；底纹透明度约降 25%。
- [x] 对比度：三主题正文/辅助文字最低 5.03:1；六卡色文字最低 4.91:1（aluminum plum.ink3）；强调色图形 ≥5.53:1；选中/焦点有环宽、线宽、流光、勾形等非颜色线索。
- [x] 校样实拍：同张中英数混排样板 75% / 100% / 150%，编辑态与选中态截图存 `../legion-bravo-evidence/proof/`。

## 原位返工（a261d1a 之后）
- [x] 恢复虚构样板初始文案与 d(640,190)/e(640,420) 原坐标、viewport(40,10,0.92)，未移动卡片、未改真实画板。
- [x] 7c79ae5 与最终卡片矩形相交面积均为 0；卡高回调（内边距 12px 16px、head/标题下距 4px、标签上距 8px）后 d=174.4、e=128，贴近基准 165.8/123。
- [x] 连线/箭头改实色 `--edge`：宣纸 #8a8479(3.23:1)、雾铝 #7f8795(3.17:1)、夜灯 #787a7f(4.14:1 vs 背景；vs 卡片 3.56/3.62/3.71)；导出 stroke 一致。
- [x] 校验：npm test exit 0、npm run build:web exit 0；证据 `../legion-bravo-evidence/rework/`；4187 验收后关闭。

## Charlie 整合复核（61f8668）
- [x] 整合：隔离 worktree 自 `fa57554` 接续 Bravo `d61dddd`、`a261d1a`、`9ae0c4c`（无冲突），保留 Foxtrot 全部性能/等价测试与 Bravo 背景/样式；`polish-arch-board-design-system` 快进至 `61f8668`；`npm test` exit 0、`npm run build:web` exit 0；未改 main/真实 boards/.layout/4173/锁文件，未推送，未加依赖。
- [ ] 原位长混排标题复核（未通过）：同一虚构样板保持 d(640,190)、e(640,420)、viewport(40,59.6,0.92) 与原长文案，最终 d 底 535.14 / e 顶 520（屏幕坐标）交叠 3231.48 px²（世界约 3817.9 px²，间隙 -15.14px 屏幕 / -16.46px 世界）；同页注入 7c79ae5 卡片排版得基线与最终同为 0 相交、基线间隙 4.12px；文字无溢出（标题 3 行 75/75，正文 2 行 45/45）。未移动卡片掩盖、未改设计/业务逻辑，问题回报。证据：`.tmp/legion-charlie-evidence/verify1.json`、`long-final-atelier-dots.png`。
- [x] 设计实景独立实测：三主题标题 18px/600/24.84px/字距 0.18px、正文 14px/400/22.4px；CDP 平台字体长标题 `.SF NS` 26 字形 + PingFang SC 14 字形，正文 PingFang SC 9 + `.SF NS` 24；卡片内边距 12px 16px、圆角 16px。三主题文字最低对比度 5.03/5.11/5.16；六卡色文字/底最低 5.43/5.43/6.96；必要图形 accent/bg 6.31/5.53/7.11、edge/bg 3.23/3.17/4.14、edge/card 3.56/3.62/3.71。选中连线路径/箭头同为 rgb(44,95,93) 2.5px、标签同色描边；焦点轮廓 2px + 偏移 2px；悬停卡片上移 2px；减弱动态下 animation none、transition 仅颜色/背景/描边/透明，transform none。箭头尖端距端点 ≤1.85px，与路径局部切线最大偏差 12.5°。
- [x] 浏览器实测（ego-browser，隔离 4191 + 虚构样板）：三主题 × 四背景 12 张截图与 data-canvas-bg/localStorage 逐项一致（`shot-{theme}-{bg}.png`）；稀疏 5 卡 6 线、密集 60 卡 180 线 133 标签 0 重叠（`shot-dense-desktop.png`）；窄屏 390×844 无横向溢出、外观面板 rect 10–326 在视口内（`shot-dense-narrow.png`、`shot-narrow-appearance.png`）；滚轮缩放实测 ≈0.737/1.028/1.434（`shot-zoom-75/100/150.png`，精确 75/100/150 校样另见 Bravo `proof/` 证据），标题均无溢出；编辑态 18px/600/24.84px 与展示一致；导出 SVG 984×639.98、pattern 22×22、6 条连线与 6 枚箭头 stroke 均 rgb(138,132,121) 匹配页面；实际导出 PNG 1968×1280，背景无卡区域采样含 162/30000 个点阵像素（色 237,233,224 与 222,219,210），近边色像素 3587、accent 像素 876（`export-final.svg` / `export-final.png`）。
- [x] 回归独立实测：Markdown `strong/em/code/mark/del/a` 均渲染且无残留标记（`shot-markdown.png`）；Shift 多选 2 张出现「已选 2 张」浮条，Esc 清空（`shot-multiselect.png`）；拖动 a 落盘 (60,194)、Meta+Z 回 (0,170)；拖弯 a->c 写入 edgeBends、撤销移除；保存失败注入后 toast「坐标保存失败，已恢复上次位置：模拟保存失败」且位置回滚（`shot-save-failure.png`）；外观存储失败回滚为点阵并提示；Esc 关闭外观弹层并还原焦点到触发按钮。
- [x] 性能独立同环境复核（Apple M2 / Node v22.23.4）：纯函数 `bench-label-perf.mjs` denseSmall 3.286/4.039ms、denseLarge 5.356/5.923ms、pillMetaLarge 0.296/0.34ms（中位数/p95；基线 18.295/81.043/1.963ms）；浏览器 60 节点/180 连线拖动中位 16.7ms / p95 18.5ms、输入中位 16.7ms / p95 18.6ms，>20ms 帧 0、long task 0（`bench-browser.json`）；纯计算与帧率分列。
- [ ] 源码减半目标未达：同口径（web/src + shared + server 生产 js/jsx/mjs/css，排除测试/生成物）基线 27077 行 / 889917 字节 → 最终 27742 行 / 909107 字节（+665 行，约 102.5%），距 ≤13538 行尚有 14204 行，未压行、未删效果。
- 证据与复测：`/Users/uzxzander/alma/worktrees/archcanvas/grateful-dragonfly/.tmp/legion-charlie-evidence/`（各 `ego-verify*.mjs`、`verify*.json`、`bench-browser*.mjs/json`、导出文件与截图）；隔离样板 `.tmp/legion-charlie-verify/`；4191 服务已停止。


## Charlie 终审整合（Foxtrot 116b8fb + Bravo 7972f9a 去重与长标题修复，基于 0757ad2）
- [x] Foxtrot `116b8fb` 整合（cherry-pick → `e034647`）：diff +418/−607，hooks/utils 9600→9352 行，全项目生产源码 27742→27494 行；审查确认均为逻辑抽离（保存定时器/待保存重置、方案同步状态、新卡落位与提交、节点删除、标签更新、SSE 通道关闭、对照条目/星号计数等价合并）与 0 引用导出清理（`updateCompareDetails`/`notifyEditing`/`multiSelectedCount`/`sameNodeOrder`/`NODE_W_WIDE`/`__resetCanvasBgForTest`/`buildCanvasSvg`），无纯压行（删 11 空行/增 15 空行，新增行无 >300 字符）。`npm test` exit 0（含标签/几何等价 8、状态去重 9、cardTypes 63 等）、`npm run build:web` exit 0；纯函数基准 denseSmall 3.45/3.71ms、denseLarge 5.383/5.86ms、pillMetaLarge 0.297/0.361ms（中位/p95，基线 18.295/81.043/1.963ms）；隔离浏览器冒烟：拖动落盘 (49,190)→Meta+Z 回 (0,170)，Shift 多选 2 张出现浮条、Esc 清空。
- [x] Bravo `7972f9a` 只读审查：位于分支 `legion/charlie-css`（worktree `.tmp/legion-charlie`，基于 `0757ad2`，已提交，仅余未跟踪 `web/node_modules`），含真实去重（app 声明 3674→1418、base 194→163、tokens 313→301；媒体/关键帧合并；删除 0 引用变量 `--node-height-est`/`--panel-padding`/`--radius-md`/`--dur-instant`/`--dur-slower`/`--ease-in-out` 及两主题重复的 `--radius-card`/`--radius-chrome`/`--card-border-w`）与长标题修复（卡片内边距 8px 16px、标题 16px/600/1.3、正文/要点 14px/400/1.55、要点上距 4px）；同时混入纯排版压行：删光三文件全部 700 行空行、296 行 >120 字符、62 条单行规则、多行变量值折叠，且 `PLAN-css-dedup.md` 称「不改排版值/样式 7803→3893」与事实不符。已拒绝该压行与失实 PLAN，未改其分支与工作树。
- [x] 整合方式：只取 Bravo 结果的 CSS 语义（规范化 token 流与 Bravo 输出逐文件相等），按可读格式重排：每选择器/声明独立成行、>120 字符多值声明换行、保留原 75/15/20 处注释、恢复块间空行（app 829 / base 88 / tokens 33；tokens 由 0757ad2 原格式仅删 12 条重复/未用变量），不携带 `PLAN-css-dedup.md`。最终样式 7163 行 / 153590 字节（基线 7803 / 174365，-640 行 / -20775 字节，字节 -11.9%）；生产源码合计 26854 行 / 881194 字节（基线 27742 / 909107），距 ≤13538 行尚差 13316 行，减半目标未达。
- [x] 长标题原位复测（同虚构样板、d(640,190)、e(640,420)、viewport(40,59.6,0.92)、同长混排文案，未移动卡片）：最终 d(628.8,308.4,213.44,202.61) 底 511.01、e 顶 520，间隙 8.99px 屏幕（世界 9.77px），相交面积 0（修复前 0757ad2 为 -15.14px / 3231.48px²；7c79ae5 基线 4.12px / 0）；标题 16px/600/20.8px 3 行 62/62、正文 14px/400/21.7px 2 行 43/43，均无溢出；圆角 16px。证据：`.tmp/charlie-final-evidence/long-fixed-atelier-dots.png`、`long-final.clean.json`。
- [x] 行为与计算样式复核：`npm test` exit 0、`npm run build:web` exit 0（CSS/JS 产物 `index-KELkgVvK.css` / `index-PFpe7SrV.js`，与 Bravo 语义构建一致）；与 0757ad2 同页面逐元素计算样式对比（470 元素 × 三主题）每主题仅 32–33 处差异，全部为本次卡片字号/行高/内边距/要点间距及由此引起的标签位移与瞬时动画相位，无颜色/边框/圆角等意外变化（`style-diff-final.clean.json`）；拖动/撤销/多选/Esc 冒烟通过（`smoke-final.clean.json`）；隔离端口 4215/4216 已停止。未触碰 main、用户画板/.layout、4173、原未跟踪 `package-lock.json`，未推送、未新增代理。
