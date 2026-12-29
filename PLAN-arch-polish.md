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

