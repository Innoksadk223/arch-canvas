# PLAN-card-multiline-markdown.md — 卡片多行换行 + 轻量 Markdown + 选区浮动格式条

## 任务边界
- 目标：彻底解决卡片内换行被压扁的问题；卡片 `detail`（简介/正文）与 `details[]`（要点/追问/对照条目）保留多行并按轻量 Markdown 渲染；卡面编辑态选中文字时浮出格式条。
- 范围：`shared/dsl.mjs` 多行 DSL 往返；`web/src/utils/cardTypes.js` 对照条目多行；`web/src/utils/markdown*.js` 解析与格式 toggle 纯函数；`CardRichText.jsx` / `SelectionFormatToolbar.jsx`；`ArchNode.jsx`、`InspectorDrawer.jsx`、`useBoardStore.js`；`app.css`/`tokens.css`；`exportImage.js` 富文本导出保真；测试。
- 不范围：不改用户现有 `boards/*.arch.md` 真实业务数据；不引入任何第三方 Markdown/富文本依赖；不使用 `dangerouslySetInnerHTML`；不改标题（保持单行）；不改变方案标题/说明/连线标签的单行约束。
- 约束：既有 `.arch.md` 单行序列化输出 100% 不变；现有测试全部通过并新增测试；构建后端到端浏览器验证；最终单独 commit 到 `main`（不 push）。

## DSL 无损存储方案
1. 文本规范化：
   - `title`、方案 `title/desc`、连线 `label`、`tags` 继续单行化（沿用现有 `oneLine`）。
   - `detail` 与 `details[]` 使用 `normalizeDetailText`：统一 `\r\n` → `\n`、去每行尾空白、去首尾空白行；单行内容保持原 `oneLine` 语义（折叠空白并 trim），多行内容保留段内换行与段落间空行。
   - 解析器 `extractTags` 只作用于节点首行；续行不参与标签提取。首行行尾的 `#标签` 仍由既有 `escapeDslDetail`/`\#` 转义保护。
2. 序列化格式：
   - 单行内容：与现行格式完全一致，零改动。
   - 多行 `detail`：首行 `- [id] 标题 | 首行 #标签`；从第二行起 `  | 续行内容`（空行写 `  |`）。解析器在节点行后识别 `^ {2}\|(?: (.*))?$`，按 `\n` 拼回 `detail`；续行原文不转义、不提取标签。
   - 多行 `details[i]`：首行 `  - 首行`；续行 `    | 续行内容`（空行写 `    |`）。解析器在要点行后识别 `^ {4}\|(?: (.*))?$`；优先于通用缩进要点解析，不与既有 2/4 空格要点冲突。
   - 标签与首行转义：多行 `detail` 仅首行使用 `escapeDslDetail`/`unescapeDslText`；续行保持原文，避免破坏反斜杠、`|`、`#`。
   - 对照卡：`parseCompareColumns` / `formatCompareDetails` 保留条目内部 `\n`；`addCompareItem` / `updateCompareItem` 不再把换行压成空格；`左:` / `右:` 前缀只剥首行前缀，后续行原样保留。
3. 向后兼容：既有单行 `.arch.md` 解析/序列化逐字符一致；`parse(serialize(doc))` 对多行文档完全无损且幂等。

## Markdown 渲染与交互设计
1. 纯函数引擎 `web/src/utils/cardMarkdown.js`：
   - 块级：段落（空行分段、单换行 `<br>`）、标题 `#`/`##`/`###`、无序列表（`-`/`*`/`+`/`•`/`·`）、有序列表（`1.`）、任务清单（`- [ ]`/`- [x]`）、引用块（连续 `>` 合并）、分割线（`---`/`***`）。
   - 行内：`**加粗**`、`*斜体*`（严格配对，不误伤单个乘号/孤立星号）、`~~删除线~~`、`` `代码` ``、`==高亮==`、`[文字](http/https URL)`（仅 http/https，非法协议按纯文本）。
   - 输出为安全 AST；渲染组件 `CardRichText.jsx` 解析成 React 节点，无 `dangerouslySetInnerHTML`。
2. 渲染与主题：
   - 六种卡片形态、六种卡片底色与三套主题（atelier/aluminum/nocturne）统一适配；新增 `--md-mark-bg` 三主题高亮底色。
   - 卡片内 `overflow-wrap: anywhere`；标题 12.5–13px / 650 / `--ink-1`；引用 `2px solid var(--accent)` 细竖线；分割线 `1px var(--border-hair)`；列表缩进适配 232px 卡。
   - 导出：`exportImage.js` 按富文本 run 保留字体粗细/斜体/颜色/删除线/高亮/代码底色，以及引用竖线、分割线、任务勾框，换行与层级保真。
3. 多行编辑：
   - 卡面 `detail`、`details[]`、对照条目编辑不再压扁 `\n`；`Shift+Enter` 插入换行并按需 `updateNodeInternals(id)`；`Enter` 提交（要点续写）、`Esc` 取消、`blur` 提交。
   - 卡面编辑快捷键：`Cmd/Ctrl+B` 加粗、`Cmd/Ctrl+I` 斜体、`Cmd/Ctrl+E` 行内代码、`Cmd/Ctrl+Shift+H` 高亮、`Cmd/Ctrl+Shift+X` 删除线。
   - 属性抽屉 `CommitField` 多行字段保留换行、支持 `Shift+Enter` 换行与粘贴多行；store `updateNodeField` / compare patch 保留多行。
   - 富文本静态点击进编辑：纯单行沿用字符偏移定位；富文本 DOM 平滑聚焦到末尾，不报错。
4. 选区浮动格式条：
   - 仅编辑态且选区非空时由 `createPortal` 挂到 `document.body`，自动夹紧视口，顶部空间不足自动翻转到编辑框下方。
   - 按钮组：`B` `I` `S` `==` `</>` ｜ `H` `•` `❝`；智能 toggle（再次点击剥除包裹、行级前缀逐行开/关）、激活态 `is-active`。
   - `onMouseDown.preventDefault()` 保留 textarea 焦点与选区；操作后恢复精确新选区；`nodrag nopan`、阻止冒泡。
   - 材质 `--surface-chrome-solid` + blur 16px saturate 140% + `--border-mid` + `--shadow-float`；180ms 弹簧入场 / 110ms `is-closing` 退场；`prefers-reduced-motion` 降级。

## 执行步骤
1. [x] 修改 `shared/dsl.mjs` 多行规范化与续行解析/序列化，补 DSL 往返测试。
2. [x] 修改 `cardTypes.js` 对照卡多行保留并更新/新增测试。
3. [x] 新建 `cardMarkdown.js`（块/行内解析 + 格式 toggle + 选区状态）及单元测试。
4. [x] 新建 `CardRichText.jsx`、`SelectionFormatToolbar.jsx`，接入 `ArchNode.jsx` 多行编辑与快捷键。
5. [x] 修改 `InspectorDrawer.jsx`、`useBoardStore.js` 多行保留与抽屉编辑体验。
6. [x] 增加 CSS 富文本排版、三主题高亮与浮动格式条动效。
7. [x] 更新 `ExportDialog`/`exportImage.js` 富文本导出保真。
8. [x] 跑 `npm test`、`npm run build:web`、重启 4173 并核验。
9. [x] ego-browser 实机验收（临时测试方案、三主题、移动模式、抽屉、清理并恢复 UI 状态）。
10. [x] 勾选计划、git commit 到 `main`（不 push）。

## 验收清单
- [x] 现有 `.arch.md` 单行序列化逐字符不变，全部既有测试通过。
- [x] 多行 `detail` / `details[]` / 对照卡条目 `parse(serialize(doc))` 无损且幂等；续行 `###`/`#1`/`#标签` 不污染 tags。
- [x] Markdown 块级与行内语法解析正确、恶意链接/HTML 不执行；单测覆盖。
- [x] 卡面粘贴多行文案保存刷新后换行与格式 100% 保留、无溢出。
- [x] `Shift+Enter` 换行、`Enter` 提交、`Esc` 取消、blur 提交；`Cmd/Ctrl+B` 等快捷键生效。
- [x] 选区浮动格式条浮现位置正确、点击不失焦、toggle 开/关与激活态正确、支持继续叠套。
- [x] 宣纸 / 雾铝 / 夜灯三主题下排版、高亮、格式条对比度正常。
- [x] 移动模式下富文本卡片拖拽平移流畅且不误入编辑。
- [x] 属性抽屉查看/修改多行内容不压扁换行。
- [x] 导出 PNG/SVG 保留换行与 Markdown 富文本样式。
- [x] 清理临时方案、`.tmp` 产物，恢复 `_ui-state.json` 原记录；服务 4173 健康。
