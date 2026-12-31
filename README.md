# arch-canvas（架构协同画板）

一个轻量、本地优先的架构协同画板：**用极简 `.arch.md` 文本描述结构，用独立 `.layout.json` 保存坐标**，配合零外部依赖的 Node HTTP/SSE 热同步服务和 React 画布，让你和 AI 助手可以各自读写、实时同步，互不踩踏排版。

## 特性

- **语义与布局分离**：AI 和人只改 `boards/<id>.arch.md`（不含坐标、视口或样式），画布拖拽结果单独存放在 `boards/.layout/<id>.layout.json`。
- **实时热同步**：零外部依赖的 Node.js 服务监听文件变更，通过 SSE 推送到前端，外部改完 `.arch.md` 画布自动刷新。
- **多种卡片形态**：支持通用、任务、问题、判断、列表、对照六类卡片。选中卡片点击「＋ 一句话简介」，也可在编辑标题时按 Tab 转入简介。旧想法卡自动按通用卡展示。
- **附带 AI 技能**：内置 [`skill/SKILL.md`](skill/SKILL.md)，可安装到支持 `SKILL.md` 的 Agent（如 Claude Code、Codex、Pi、Alma），让 AI 直接按语法读写画板。
- **安全与备份**：默认仅监听本机回环地址 `127.0.0.1`（防 DNS rebinding 与跨源误调）；删除方案前自动备份到 `.backup/`；启动时不会自动覆写或播种个人画板目录。

## 环境要求

- Node.js >= 18
- npm（仅构建前端界面时需要；后端零外部依赖）

## 快速开始

```bash
# 1. 克隆仓库
git clone https://github.com/Innoksadk223/arch-canvas.git
cd arch-canvas

# 2. 安装前端依赖并构建
npm --prefix web install
npm run build:web

# 3. 启动服务（默认 http://127.0.0.1:4173）
npm start
# 或指定端口：
# PORT=4180 npm start
# 或 macOS / bash 一键启动并打开浏览器：
# bash scripts/launch-arch-canvas.sh
```

打开 `http://127.0.0.1:4173` 即可使用。

> 提示：首次启动时 `boards/` 为空（仓库不包含个人画板）。可以在界面里新建空白方案，或先复制 `server/presets/` 里的示例母本到 `boards/`：
>
> ```bash
> mkdir -p boards/.layout
> cp server/presets/thesis-argument.arch.md boards/
> cp server/presets/thesis-argument.layout.json boards/.layout/
> ```

## macOS 一键安装（双击启动器 + 默认安装 AI 技能）

如果你主要在 Mac 上使用，不想每次打开终端敲命令，也不想手动复制技能文件，运行一次安装脚本即可：

```bash
# 1. 生成双击启动器（默认优先放入 /Applications，无权限时放入 ~/Applications）
# 2. 默认把 arch-canvas AI 技能安装到 ~/.agents/skills/arch-canvas/（自动填入仓库路径），
#    并同步软链到本机已存在的 Agent 技能目录（如 ~/.claude/skills、~/.codex/skills、
#    ~/.config/alma/skills、~/.pi/agent/skills）
bash scripts/install-macos-app.sh
```

- **推荐：固定到程序坞** —— 安装完成后，把脚本末尾打印的 `架构画板.app`（通常在 `/Applications` 或 `~/Applications`）拖到程序坞上固定下来（可先运行脚本末尾给出的 `open -R "<路径>"` 在访达中快速定位）。以后不用开终端、也不用找文件夹，点一下就能直接开画。
- **AI 技能默认就绪** —— 重启或刷新 Agent 后，直接说“用 arch-canvas 画一下这个系统的流程图”就能触发；如果你只想装桌面图标、不想装技能，加 `--skip-skill` 即可。
- 双击「架构画板」（或点击程序坞图标）即可启动本地服务并打开浏览器画板。
- 用完可在画板页面右上角点击「关闭服务」退出后台。
- **自定义选项**：支持 `--app-dir <目录>`、`--name <名称>`、`--skill-dir <目录>`、`--skip-skill`（详见 `bash scripts/install-macos-app.sh --help`）。

> 提示：由于启动器和已安装的技能都绑定了你本机的仓库目录，移动、重命名仓库文件夹，或升级 Node.js（如 nvm）后，重新运行一次 `bash scripts/install-macos-app.sh` 即可自动更新绑定。脚本**不会**写入开机自启项，也**不会**往 `~/Library` 写入用户数据（macOS 系统本身会产生 Python 字节码缓存与 LaunchServices 应用登记记录）。

### 干净卸载

本项目的画板、备份、日志都在仓库目录内，不写开机自启项。不想用了只需：

```bash
# 1. 停止由启动器记录的本仓库服务（尊重 ARCH_CANVAS_LOG_DIR），反注册启动器并把启动器与 AI 技能移入废纸篓（同步清理对应软链与悬空软链，不会删除画板数据）
bash scripts/uninstall-macos-app.sh
# 若确定要清理绑定了其他仍存在仓库的 arch-canvas 启动器或技能，可加 --force；只想保留技能可加 --keep-skill
```

2. 若曾通过 `npm start` 手动启动服务，在原终端按 Ctrl+C 或在画板右上角点「关闭服务」。
3. 若曾拖进过「程序坞」，右键点击该图标 →「选项」→「从程序坞中移除」。
4. 确认不再需要画板数据时，把整个 `arch-canvas` 仓库文件夹拖进废纸篓即可。

## 手动安装 AI 技能（`arch-canvas`，非 macOS 或自定义路径）

macOS 运行 `bash scripts/install-macos-app.sh` 时已默认安装好技能；如果你在非 macOS 环境，或想手动安装到其他路径，按下面步骤操作：

仓库的 [`skill/SKILL.md`](skill/SKILL.md) 定义了给 AI 使用的操作规范与 `.arch.md` 语法。

1. 将 `skill/` 目录复制到你的 Agent 技能目录（命名为 `arch-canvas`），例如：
   ```bash
   mkdir -p ~/.agents/skills/arch-canvas
   cp skill/SKILL.md ~/.agents/skills/arch-canvas/SKILL.md
   ```
   （也可以按你使用的 Agent 实际加载路径放置，如 `~/.claude/skills/arch-canvas/`。）
2. 打开你复制后的 `SKILL.md`，把顶部「工作目录与服务」里的 `<arch-canvas 仓库目录>` 替换为你本机的实际克隆路径（例如 `~/arch-canvas`）。
3. 重启或刷新 Agent 后，直接描述需求即可触发，例如：“用 arch-canvas 画一下这个系统的流程图”。

## `.arch.md` 极简语法速览

```markdown
# 论文研究路线
> 从界定问题到两路取证、交叉印证与终稿交付

## 节点
- [n1] 界定研究问题 | 明确核心论点与范围 #起点 #颜色:雾蓝
  - 确定研究对象与时间跨度
- [n2] 文献综述 | 梳理中外核心期刊路径 #并行
- [n3] 田野访谈 | 采集深度访谈一手材料 #并行
- [n4] 交叉印证 | 合并两路证据 #汇合 #形态:任务
- [n5] 成稿定稿 | 按论纲写作并校对 #终点

## 连线
n1 -> n2, n3
n2, n3 -> n4 : 证据汇合
n4 -> n5 : 定稿推进
```

卡片有两条以上纵排细节时，可在「更多 → 细节排版」选自动、单栏、双栏或三栏。自动按实际高度分栏，先从上到下、再从左到右阅读，整条细节不拆开。手动选择会在节点行尾保存为 `#细节分栏:单栏`、`#细节分栏:双栏` 或 `#细节分栏:三栏`，切回自动即移除。对照卡和横排短列表沿用各自的排版。

更完整的语法、卡片形态、颜色标记、HTTP API 与 SSE 事件协议见 [server/README.md](server/README.md)。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `server/` | 零依赖 Node.js HTTP/SSE 后端与核心测试（`server/test-core.mjs`） |
| `server/presets/` | 内置示例方案母本（启动时不自动播种） |
| `shared/dsl.mjs` | `.arch.md` 双向解析与序列化器（前后端共享） |
| `web/` | Vite + React + `@xyflow/react` + `dagre` 前端 |
| `scripts/launch-arch-canvas.sh` | 一键启动脚本（探测复用/端口回退/锁保护/常用 node 路径查找） |
| `scripts/install-macos-app.sh` | macOS 一键生成双击启动器 `架构画板.app`，并默认安装 AI 技能到 Agent 技能目录 |
| `scripts/uninstall-macos-app.sh` | macOS 卸载启动器与绑定本仓库的 AI 技能，并停止服务（不删画板数据） |
| `skill/SKILL.md` | 给 AI Agent 使用的 `arch-canvas` 技能说明 |
| `boards/` | 运行时本地画板数据（已被 `.gitignore` 忽略） |
| `.backup/` | 删除方案时的自动备份（已被 `.gitignore` 忽略） |

## 常用命令

```bash
npm start      # 启动服务（默认 http://127.0.0.1:4173）
npm run dev:web # 前端 Vite 开发模式（端口 5173）
npm run build:web # 构建前端产物到 web/dist/
npm test       # 运行核心与卡片形态自动化测试
```

## License

MIT（见 [LICENSE](LICENSE)）
