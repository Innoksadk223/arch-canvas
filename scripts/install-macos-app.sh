#!/bin/bash
# 在 macOS 上为当前 arch-canvas 仓库生成轻量的双击启动器 .app，并默认将 arch-canvas AI 技能安装到 Agent 技能目录。
# 不打包 Electron/Tauri，不写开机自启项，不往 ~/Library 写用户数据；卸载请运行 scripts/uninstall-macos-app.sh。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LAUNCHER_SCRIPT="$PROJECT_DIR/scripts/launch-arch-canvas.sh"
ICON_SVG="$PROJECT_DIR/scripts/arch-canvas-icon.svg"
SKILL_SRC="$PROJECT_DIR/skill/SKILL.md"
SKILL_META_NAME=".arch-canvas.json"

APP_NAME="架构画板"
APP_DIR=""
SKILL_DIR=""
SKILL_DIR_EXPLICIT=0
SKIP_SKILL=0
SKIP_BUILD_CHECK=0

usage() {
  cat <<'EOF'
用法：bash scripts/install-macos-app.sh [选项]

选项：
  --app-dir <目录>      指定生成的 .app 存放目录（默认优先 /Applications，无写权限时用 ~/Applications）
  --name <名称>         指定应用名称，不含 .app 后缀（默认：架构画板）
  --skill-dir <目录>    指定 AI 技能本体安装目录（默认：~/.agents/skills/arch-canvas；显式指定时不自动建立其他 Agent 软链）
  --skip-skill          跳过自动安装 arch-canvas AI 技能
  --skip-build-check    跳过 web/dist/index.html 存在性检查
  -h, --help            显示此帮助信息
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --app-dir)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "错误：--app-dir 需要指定目录路径。" >&2
        exit 1
      fi
      APP_DIR="$2"
      shift 2
      ;;
    --name)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "错误：--name 需要指定应用名称。" >&2
        exit 1
      fi
      APP_NAME="$2"
      shift 2
      ;;
    --skill-dir)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "错误：--skill-dir 需要指定目录路径。" >&2
        exit 1
      fi
      SKILL_DIR="$2"
      SKILL_DIR_EXPLICIT=1
      shift 2
      ;;
    --skip-skill)
      SKIP_SKILL=1
      shift
      ;;
    --skip-build-check)
      SKIP_BUILD_CHECK=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "错误：未知参数 $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

case "$APP_NAME" in
  */*)
    echo "错误：--name 不能包含路径分隔符 /。" >&2
    exit 1
    ;;
  *.app)
    APP_NAME="${APP_NAME%.app}"
    ;;
esac

if [ -z "$APP_NAME" ]; then
  echo "错误：--name 剥离 .app 后不能为空。" >&2
  exit 1
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "错误：此脚本仅支持 macOS。" >&2
  exit 1
fi

for tool in osacompile sips iconutil python3 codesign; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "错误：缺少 macOS 系统工具 ${tool}。" >&2
    exit 1
  fi
done

if [ ! -f "$LAUNCHER_SCRIPT" ]; then
  echo "错误：找不到启动脚本 ${LAUNCHER_SCRIPT}。" >&2
  exit 1
fi
if [ ! -x "$LAUNCHER_SCRIPT" ]; then
  chmod +x "$LAUNCHER_SCRIPT" || {
    echo "错误：启动脚本 ${LAUNCHER_SCRIPT} 没有执行权限，且无法修改权限。" >&2
    exit 1
  }
fi

if [ "$SKIP_BUILD_CHECK" -ne 1 ] && [ ! -f "$PROJECT_DIR/web/dist/index.html" ]; then
  echo "错误：尚未构建前端页面（缺少 ${PROJECT_DIR}/web/dist/index.html）。" >&2
  echo "请先运行：" >&2
  echo "  npm --prefix web install" >&2
  echo "  npm run build:web" >&2
  exit 1
fi

if [ -n "$SKILL_DIR" ]; then
  is_inside_repo="$(python3 - "$PROJECT_DIR" "$SKILL_DIR" <<'PY'
import os, sys
repo = os.path.realpath(sys.argv[1])
target = os.path.realpath(os.path.abspath(sys.argv[2]))
try:
    common = os.path.commonpath([repo, target])
    print("yes" if common == repo else "no", end="")
except Exception:
    print("no", end="")
PY
)"
  if [ "$is_inside_repo" = "yes" ]; then
    echo "错误：--skill-dir 不能指向仓库内部目录（${SKILL_DIR}），避免覆盖仓库模板或卸载时误删仓库文件。" >&2
    exit 1
  fi
fi

if [ -z "$APP_DIR" ]; then
  if [ -d "/Applications" ] && [ -w "/Applications" ]; then
    APP_DIR="/Applications"
  else
    APP_DIR="$HOME/Applications"
  fi
fi
mkdir -p "$APP_DIR"
APP_DIR="$(cd "$APP_DIR" && pwd)"
APP_PATH="$APP_DIR/$APP_NAME.app"

APP_REBIND_NOTICE=""
if [ -e "$APP_PATH" ] || [ -L "$APP_PATH" ]; then
  EXISTING_OWNER=""
  IS_ARCH_CANVAS_APP=0
  if [ -f "$APP_PATH/Contents/Info.plist" ]; then
    EXISTING_OWNER="$(python3 - "$APP_PATH/Contents/Info.plist" <<'PY'
import plistlib, sys
try:
    with open(sys.argv[1], "rb") as f:
        data = plistlib.load(f)
    print(data.get("ArchCanvasProjectDir") or "", end="")
except Exception:
    pass
PY
)"
    if [ -n "$EXISTING_OWNER" ]; then
      IS_ARCH_CANVAS_APP=1
    fi
  fi
  if [ "$IS_ARCH_CANVAS_APP" -ne 1 ] && [ -f "$APP_PATH/Contents/Resources/Scripts/main.scpt" ]; then
    EXISTING_SRC="$(osadecompile "$APP_PATH/Contents/Resources/Scripts/main.scpt" 2>/dev/null || true)"
    if printf '%s' "$EXISTING_SRC" | grep -Fq "scripts/launch-arch-canvas.sh"; then
      IS_ARCH_CANVAS_APP=1
      EXISTING_OWNER="__legacy_arch_canvas__"
    fi
  fi

  if [ "$IS_ARCH_CANVAS_APP" -ne 1 ]; then
    echo "错误：${APP_PATH} 已存在，且不是 arch-canvas 生成的启动器，已放弃覆盖。" >&2
    echo "如需安装，请先移走该应用，或通过 --name 指定其他名称。" >&2
    exit 1
  elif [ "$EXISTING_OWNER" = "__legacy_arch_canvas__" ]; then
    APP_REBIND_NOTICE="已升级旧版 arch-canvas 启动器并绑定到：${PROJECT_DIR}"
  elif [ "$EXISTING_OWNER" != "$PROJECT_DIR" ]; then
    APP_REBIND_NOTICE="已将启动器绑定从旧路径 ${EXISTING_OWNER} 更新到：${PROJECT_DIR}"
  fi
fi

is_node_v18_plus() {
  local bin="$1"
  [ -n "$bin" ] && [ -x "$bin" ] || return 1
  local major=""
  major="$("$bin" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  case "$major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$major" -ge 18 ]
}

OLD_NODE_FOUND=""
find_node_bin() {
  local fallback_old=""
  local candidate=""
  check_candidate() {
    local bin="$1"
    [ -n "$bin" ] && [ -x "$bin" ] || return 1
    if is_node_v18_plus "$bin"; then
      echo "$bin"
      return 0
    fi
    if [ -z "$fallback_old" ]; then
      fallback_old="$bin"
    fi
    return 1
  }

  if [ -n "${ARCH_CANVAS_NODE_BIN:-}" ]; then
    if check_candidate "${ARCH_CANVAS_NODE_BIN}"; then
      return 0
    fi
  fi

  local found=""
  found="$(command -v node 2>/dev/null || true)"
  if check_candidate "$found"; then
    return 0
  fi

  for candidate in \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$HOME/.local/bin/node" \
    "$HOME/.volta/bin/node" \
    "$HOME/.asdf/shims/node" \
    "$HOME/.nodenv/shims/node"
  do
    if check_candidate "$candidate"; then
      return 0
    fi
  done

  if [ -d "$HOME/.nvm/versions/node" ]; then
    while IFS= read -r candidate; do
      if check_candidate "$candidate"; then
        return 0
      fi
    done < <(/bin/ls -1d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | /usr/bin/sort -Vr || true)
  fi

  if [ -n "$fallback_old" ]; then
    echo "OLD:$fallback_old"
  fi
  return 1
}

NODE_SCAN="$(find_node_bin || true)"
case "$NODE_SCAN" in
  OLD:*)
    NODE_BIN=""
    OLD_NODE_FOUND="${NODE_SCAN#OLD:}"
    ;;
  *)
    NODE_BIN="$NODE_SCAN"
    ;;
esac
if [ -z "$NODE_BIN" ]; then
  if [ -n "$OLD_NODE_FOUND" ]; then
    OLD_VER="$("$OLD_NODE_FOUND" -v 2>/dev/null || echo '未知版本')"
    echo "提示：找到的 Node.js 版本过低（${OLD_NODE_FOUND}，${OLD_VER}），需要 Node.js >= 18。请升级后重新运行本脚本，或启动时通过 ARCH_CANVAS_NODE_BIN 指定新版 node。" >&2
  else
    echo "提示：当前未能自动找到 Node.js >= 18，生成的启动器在运行时仍会尝试常用路径；请先安装 Node.js >= 18。" >&2
  fi
fi

VERSION="$(python3 - "$PROJECT_DIR/package.json" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        print(json.load(f).get("version") or "1.0.0")
except Exception:
    print("1.0.0")
PY
)"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/arch-canvas-install.XXXXXX")"
KEEP_WORK_DIR=0
cleanup() {
  if [ "$KEEP_WORK_DIR" -eq 0 ]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

AS_SCRIPT="$WORK_DIR/launcher.applescript"
python3 - "$LAUNCHER_SCRIPT" "$PROJECT_DIR" "$NODE_BIN" "$APP_NAME" >"$AS_SCRIPT" <<'PY'
import sys

launcher, project_dir, node_bin, app_name = sys.argv[1:5]

def as_str(s: str) -> str:
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"') + '"'

lines = [
    "on run",
    f"\tset launcherPath to {as_str(launcher)}",
    f"\tset projectDir to {as_str(project_dir)}",
    f"\tset nodeBin to {as_str(node_bin)}",
    '\tset cmd to "ARCH_CANVAS_PROJECT_DIR=" & quoted form of projectDir',
    '\tif nodeBin is not "" then set cmd to cmd & " ARCH_CANVAS_NODE_BIN=" & quoted form of nodeBin',
    '\tset cmd to cmd & " /bin/bash " & quoted form of launcherPath',
    "\ttry",
    "\t\tdo shell script cmd",
    "\ton error errMsg number errNum",
    f'\t\tdisplay dialog {as_str(app_name + "启动失败：")} & errMsg buttons {{"好"}} default button 1 with title {as_str(app_name)} with icon stop',
    "\tend try",
    "end run",
    "",
]
sys.stdout.write("\n".join(lines))
PY

BUILD_APP="$WORK_DIR/$APP_NAME.app"
OSACOMPILE_ERR="$WORK_DIR/osacompile.err"
if ! osacompile -o "$BUILD_APP" "$AS_SCRIPT" 2>"$OSACOMPILE_ERR"; then
  cat "$OSACOMPILE_ERR" >&2
  exit 1
fi

ICON_PNG="$WORK_DIR/icon-1024.png"
ICON_RENDERED=0
if [ -f "$ICON_SVG" ]; then
  if command -v swift >/dev/null 2>&1; then
    if swift - "$ICON_SVG" "$ICON_PNG" >/dev/null 2>&1 <<'SWIFT'
import AppKit
import Foundation

let args = CommandLine.arguments
let svgURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])
guard let img = NSImage(contentsOf: svgURL) else { exit(1) }

let size = 1024
guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else { exit(2) }

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor.clear.set()
NSRect(x: 0, y: 0, width: size, height: size).fill()

let shadow = NSShadow()
shadow.shadowOffset = NSSize(width: 0, height: -20)
shadow.shadowBlurRadius = 26
shadow.shadowColor = NSColor(srgbRed: 0.12, green: 0.11, blue: 0.10, alpha: 0.20)
shadow.set()

img.draw(
    in: NSRect(x: 0, y: 0, width: size, height: size),
    from: .zero,
    operation: .sourceOver,
    fraction: 1.0
)
NSGraphicsContext.restoreGraphicsState()

guard let data = rep.representation(using: .png, properties: [:]) else { exit(3) }
try data.write(to: outURL)
SWIFT
    then
      ICON_RENDERED=1
    fi
  fi

  if [ "$ICON_RENDERED" -ne 1 ] && command -v qlmanage >/dev/null 2>&1; then
    QL_DIR="$WORK_DIR/ql"
    mkdir -p "$QL_DIR"
    if qlmanage -t -s 1024 -o "$QL_DIR" "$ICON_SVG" >/dev/null 2>&1; then
      QL_PNG="$QL_DIR/$(basename "$ICON_SVG").png"
      if [ -f "$QL_PNG" ]; then
        cp "$QL_PNG" "$ICON_PNG"
        ICON_RENDERED=1
      fi
    fi
  fi
fi

if [ "$ICON_RENDERED" -eq 1 ]; then
  ICONSET="$WORK_DIR/AppIcon.iconset"
  mkdir -p "$ICONSET"
  ICON_BUILD_OK=1
  for sz in 16 32 128 256 512; do
    sz2=$((sz * 2))
    if ! sips -z "$sz" "$sz" "$ICON_PNG" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 \
      || ! sips -z "$sz2" "$sz2" "$ICON_PNG" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1; then
      ICON_BUILD_OK=0
      break
    fi
  done
  if [ "$ICON_BUILD_OK" -eq 1 ] && iconutil -c icns "$ICONSET" -o "$BUILD_APP/Contents/Resources/AppIcon.icns" >/dev/null 2>&1; then
    cp "$BUILD_APP/Contents/Resources/AppIcon.icns" "$BUILD_APP/Contents/Resources/applet.icns"
  else
    echo "提示：图标生成失败，将继续使用默认脚本图标完成安装。" >&2
  fi
fi

PLIST="$BUILD_APP/Contents/Info.plist"
python3 - "$PLIST" "$APP_NAME" "$VERSION" "$PROJECT_DIR" "$LAUNCHER_SCRIPT" <<'PY'
import plistlib, sys

plist_path, app_name, version, project_dir, launcher_script = sys.argv[1:6]
with open(plist_path, "rb") as f:
    data = plistlib.load(f)

data["CFBundleIdentifier"] = "io.archcanvas.launcher"
data["CFBundleName"] = app_name
data["CFBundleDisplayName"] = app_name
data["CFBundleShortVersionString"] = version
data["CFBundleVersion"] = version
data["CFBundleIconFile"] = "AppIcon"
data["CFBundleIconName"] = "AppIcon"
data["OSAAppletShowStartupScreen"] = False
data["ArchCanvasProjectDir"] = project_dir
data["ArchCanvasLauncherScript"] = launcher_script

for unused_key in (
    "NSAppleMusicUsageDescription",
    "NSCalendarsUsageDescription",
    "NSCameraUsageDescription",
    "NSContactsUsageDescription",
    "NSHomeKitUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSPhotoLibraryUsageDescription",
    "NSRemindersUsageDescription",
    "NSSiriUsageDescription",
    "NSSystemAdministrationUsageDescription",
):
    data.pop(unused_key, None)

with open(plist_path, "wb") as f:
    plistlib.dump(data, f)
PY

codesign --force --deep --sign - "$BUILD_APP" >/dev/null 2>&1 || true

# 原子替换目标路径（若原已存在则先备份到临时目录；回滚也失败时保留备份目录以免丢失旧应用）
if [ -e "$APP_PATH" ] || [ -L "$APP_PATH" ]; then
  BACKUP_OLD="$WORK_DIR/old-app.app"
  mv "$APP_PATH" "$BACKUP_OLD"
  if ! mv "$BUILD_APP" "$APP_PATH"; then
    if mv "$BACKUP_OLD" "$APP_PATH"; then
      echo "错误：替换 ${APP_PATH} 失败，已恢复原文件。" >&2
    else
      KEEP_WORK_DIR=1
      echo "错误：替换 ${APP_PATH} 失败，且自动回滚未成功；旧应用备份已保留在：${BACKUP_OLD}" >&2
    fi
    exit 1
  fi
else
  mv "$BUILD_APP" "$APP_PATH"
fi

touch "$APP_PATH"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREGISTER" ]; then
  "$LSREGISTER" -f "$APP_PATH" >/dev/null 2>&1 || true
fi

# 默认安装 arch-canvas AI 技能到 Agent 技能目录
SKILL_STATUS_LINES=""
append_skill_status() {
  if [ -z "$SKILL_STATUS_LINES" ]; then
    SKILL_STATUS_LINES="$1"
  else
    SKILL_STATUS_LINES="${SKILL_STATUS_LINES}"$'\n'"$1"
  fi
}

install_ai_skill() {
  if [ "$SKIP_SKILL" -eq 1 ]; then
    append_skill_status "AI 技能：已按 --skip-skill 跳过安装。"
    return 0
  fi
  if [ ! -f "$SKILL_SRC" ]; then
    append_skill_status "AI 技能：未找到 ${SKILL_SRC}，已跳过。"
    return 0
  fi

  local target_dir="$SKILL_DIR"
  if [ -z "$target_dir" ]; then
    target_dir="$HOME/.agents/skills/arch-canvas"
  fi
  local target_md="$target_dir/SKILL.md"
  local target_meta="$target_dir/$SKILL_META_NAME"
  local should_write=1
  local can_link=0
  local skill_rebind_note=""

  if [ -e "$target_md" ] || [ -L "$target_md" ] || [ -f "$target_meta" ]; then
    local detect_result=""
    detect_result="$(python3 - "$target_meta" "$target_md" <<'PY'
import json, re, sys

meta_path, md_path = sys.argv[1:3]
try:
    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    if meta.get("managed_by") == "arch-canvas" and meta.get("project_dir"):
        print("managed\t" + str(meta["project_dir"]), end="")
        raise SystemExit(0)
except SystemExit:
    raise
except Exception:
    pass

try:
    with open(md_path, "r", encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"^- 工作目录[:：]\s*\x60(.+)\x60", text, re.M)
    is_arch = (
        bool(re.search(r"^name:\s*arch-canvas\s*$", text, re.M))
        and ("# arch-canvas 执行指令" in text or "boards/<id>.arch.md" in text)
    )
    if is_arch and m:
        print("managed\t" + m.group(1).strip(), end="")
    elif is_arch:
        print("managed\t", end="")
    else:
        print("foreign\t", end="")
except Exception:
    print("foreign\t", end="")
PY
)"
    local detect_kind="${detect_result%%$'\t'*}"
    local existing_project=""
    if [ "$detect_result" != "$detect_kind" ]; then
      existing_project="${detect_result#*$'\t'}"
    fi

    if [ "$detect_kind" = "managed" ]; then
      should_write=1
      if [ -n "$existing_project" ] && [ "$existing_project" != "$PROJECT_DIR" ]; then
        skill_rebind_note="（已从旧路径 ${existing_project} 更新绑定）"
      fi
    else
      should_write=0
      append_skill_status "AI 技能：跳过覆盖 ${target_md}（已存在非本脚本管理的自定义内容；如需重新安装请先移走该目录后重试）。"
    fi
  fi

  if [ "$should_write" -eq 1 ]; then
    mkdir -p "$target_dir"
    local abs_target_dir
    abs_target_dir="$(cd "$target_dir" && pwd)"
    target_dir="$abs_target_dir"
    target_md="$target_dir/SKILL.md"
    target_meta="$target_dir/$SKILL_META_NAME"

    python3 - "$SKILL_SRC" "$target_md" "$target_meta" "$PROJECT_DIR" <<'PY'
import json, sys

src, dst_md, dst_meta, project_dir = sys.argv[1:5]
with open(src, "r", encoding="utf-8") as f:
    lines = f.read().splitlines(True)

out = []
replaced = False
for line in lines:
    if line.startswith("- 工作目录：`<arch-canvas 仓库目录>`"):
        out.append(f"- 工作目录：`{project_dir}`（下文路径与命令均相对此目录），默认地址 `http://127.0.0.1:4173`。\n")
        replaced = True
    elif line.startswith("- 安装时请把本行替换为你的实际仓库绝对路径"):
        continue
    else:
        out.append(line)

if not replaced:
    raise SystemExit("未在 skill/SKILL.md 中找到工作目录占位符")

with open(dst_md, "w", encoding="utf-8") as f:
    f.writelines(out)

with open(dst_meta, "w", encoding="utf-8") as f:
    json.dump(
        {"managed_by": "arch-canvas", "name": "arch-canvas", "project_dir": project_dir},
        f,
        ensure_ascii=False,
        indent=2,
    )
    f.write("\n")
PY
    append_skill_status "AI 技能本体：${target_md}（已自动写入仓库路径）${skill_rebind_note}"
    can_link=1
  fi

  # 若未显式指定 --skill-dir，为本机已存在的常见 Agent 技能目录建立软链（指向本体）
  if [ "$SKILL_DIR_EXPLICIT" -eq 0 ] && [ "$can_link" -eq 1 ]; then
    local agent_parent=""
    local linked=()
    local skipped=()
    for agent_parent in \
      "$HOME/.claude/skills" \
      "$HOME/.codex/skills" \
      "$HOME/.config/alma/skills" \
      "$HOME/.pi/agent/skills"
    do
      if [ ! -d "$agent_parent" ]; then
        continue
      fi
      local link_path="$agent_parent/arch-canvas"
      if [ -L "$link_path" ]; then
        local current_target=""
        current_target="$(readlink "$link_path" 2>/dev/null || true)"
        if [ "$current_target" = "$target_dir" ]; then
          linked+=("$link_path")
        else
          skipped+=("$link_path")
        fi
      elif [ -e "$link_path" ]; then
        skipped+=("$link_path")
      else
        ln -s "$target_dir" "$link_path"
        linked+=("$link_path")
      fi
    done

    if [ "${#linked[@]}" -gt 0 ]; then
      append_skill_status "已同步链接到 Agent 目录：${linked[*]}"
    fi
    if [ "${#skipped[@]}" -gt 0 ]; then
      append_skill_status "跳过已有条目（未覆盖）：${skipped[*]}"
    fi
  fi
}

install_ai_skill

cat <<EOF
已生成启动器：$APP_PATH
绑定仓库目录：$PROJECT_DIR
${APP_REBIND_NOTICE:+${APP_REBIND_NOTICE}
}${SKILL_STATUS_LINES}

推荐下一步（固定到程序坞）：
  把「${APP_NAME}.app」拖到程序坞上固定下来——以后不用开终端、不用找文件夹，也不用等 AI，点一下图标就能直接开画。
  （想立刻找到它，可运行：open -R "$APP_PATH"）

日常使用：
  1. 双击「${APP_NAME}」（或点程序坞图标）即可启动本地服务并打开浏览器画板。
  2. 用完可在画板右上角点「关闭服务」退出后台。
  3. 以后移动/重命名仓库，或升级 Node.js（如 nvm）后，重新运行一次本脚本即可刷新绑定。

不想用了怎么删干净：
  运行 bash scripts/uninstall-macos-app.sh（会停掉启动器记录的本仓库服务、把启动器和绑定本仓库的 AI 技能移入废纸篓，不会动你的画板数据）。
  之后如果想彻底移除，把仓库文件夹 $PROJECT_DIR 拖进废纸篓即可。
EOF
