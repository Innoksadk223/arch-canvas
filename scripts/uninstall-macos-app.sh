#!/bin/bash
# 卸载由 scripts/install-macos-app.sh 生成的 macOS 启动器与绑定的 AI 技能（移入废纸篓），并可选停止由启动器记录的本仓库服务。
# 绝不会删除用户的 boards/、.backup/ 或整个项目目录，也不会误删非本脚本生成的同名 .app 或自定义技能。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_DIR="${ARCH_CANVAS_LOG_DIR:-$PROJECT_DIR/.tmp}"
PID_FILE="$LOG_DIR/server.pid"
SKILL_META_NAME=".arch-canvas.json"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

APP_NAME="架构画板"
APP_DIR=""
SKILL_DIR=""
SKILL_DIR_EXPLICIT=0
TRASH_DIR=""
KEEP_SERVER=0
KEEP_SKILL=0
FORCE=0
DRY_RUN=0

usage() {
  cat <<'EOF'
用法：bash scripts/uninstall-macos-app.sh [选项]

选项：
  --app-dir <目录>   仅在该目录查找要卸载的启动器（默认同时检查 /Applications 与 ~/Applications）
  --name <名称>      指定要卸载的应用名称，不含 .app 后缀（默认：架构画板）
  --skill-dir <目录> 指定要卸载的 AI 技能本体目录（默认：~/.agents/skills/arch-canvas；显式指定时不自动清理其他 Agent 软链）
  --keep-skill       保留已安装的 arch-canvas AI 技能
  --keep-server      不停止由启动器记录的本仓库后台服务
  --force            强制卸载绑定了其他仍存在仓库的 arch-canvas 启动器/技能（仍不删除第三方同名应用与画板数据）
  --trash-dir <目录> 将移出的 .app 与技能放到指定目录（默认移入 macOS 废纸篓，主要用于测试隔离）
  --dry-run          仅打印将要执行的操作，不实际停止服务、移除软链或移动文件
  -h, --help         显示此帮助信息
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
    --trash-dir)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "错误：--trash-dir 需要指定目录路径。" >&2
        exit 1
      fi
      TRASH_DIR="$2"
      shift 2
      ;;
    --keep-skill)
      KEEP_SKILL=1
      shift
      ;;
    --keep-server)
      KEEP_SERVER=1
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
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

if [ -n "$SKILL_DIR" ]; then
  is_inside_repo="$(/usr/bin/python3 - "$PROJECT_DIR" "$SKILL_DIR" <<'PY'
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
    echo "错误：--skill-dir 不能指向仓库内部目录（${SKILL_DIR}），已拒绝操作以免误删仓库文件。" >&2
    exit 1
  fi
fi

REMOVED_APP_COUNT=0
REMOVED_SKILL_COUNT=0
REMOVED_LINK_COUNT=0
SKIPPED_APP_COUNT=0
SKIPPED_SKILL_COUNT=0

stop_project_server() {
  if [ "$KEEP_SERVER" -eq 1 ]; then
    return 0
  fi
  if [ ! -f "$PID_FILE" ]; then
    return 0
  fi
  local pid=""
  pid="$(/bin/cat "$PID_FILE" 2>/dev/null || true)"
  if [ -z "$pid" ]; then
    return 0
  fi
  if ! /bin/kill -0 "$pid" 2>/dev/null; then
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "[演练] 发现过期 PID 文件，将清理：$PID_FILE"
    else
      /bin/rm -f "$PID_FILE"
    fi
    return 0
  fi

  local cmd=""
  cmd="$(/bin/ps -o command= -p "$pid" 2>/dev/null || true)"
  local cwd=""
  cwd="$(/usr/sbin/lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | /usr/bin/sed -n 's/^n//p' | /usr/bin/head -n 1 || true)"

  local is_ours=0
  if /usr/bin/printf '%s' "$cmd" | /usr/bin/grep -Fq "server/index.mjs"; then
    if [ "$cwd" = "$PROJECT_DIR" ] || /usr/bin/printf '%s' "$cmd" | /usr/bin/grep -Fq "$PROJECT_DIR/server/index.mjs"; then
      is_ours=1
    fi
  fi

  if [ "$is_ours" -ne 1 ]; then
    echo "跳过停止 PID ${pid}（无法确认为当前仓库的 arch-canvas 服务）。"
    return 0
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[演练] 将停止由启动器记录的本仓库服务（PID ${pid}）并清理 PID 文件。"
    return 0
  fi

  /bin/kill "$pid" 2>/dev/null || true
  local j=0
  while /bin/kill -0 "$pid" 2>/dev/null && [ "$j" -lt 30 ]; do
    /bin/sleep 0.1
    j=$((j + 1))
  done
  if /bin/kill -0 "$pid" 2>/dev/null; then
    /bin/kill -9 "$pid" 2>/dev/null || true
  fi
  /bin/rm -f "$PID_FILE"
  echo "已停止当前仓库的 arch-canvas 后台服务（PID ${pid}）。"
}

# 输出格式：<kind>\t<owner_project_dir>
# kind: current | orphan | other | legacy | foreign
classify_app() {
  local app_path="$1"
  local plist="$app_path/Contents/Info.plist"
  if [ ! -d "$app_path" ] && [ ! -L "$app_path" ]; then
    echo "foreign"$'\t'""
    return 0
  fi
  if [ ! -f "$plist" ]; then
    echo "foreign"$'\t'""
    return 0
  fi
  local owner=""
  owner="$(/usr/bin/python3 - "$plist" <<'PY'
import plistlib, sys
try:
    with open(sys.argv[1], "rb") as f:
        data = plistlib.load(f)
    print(data.get("ArchCanvasProjectDir") or "", end="")
except Exception:
    pass
PY
)"
  if [ -n "$owner" ]; then
    if [ "$owner" = "$PROJECT_DIR" ]; then
      echo "current"$'\t'"$owner"
    elif [ ! -d "$owner" ]; then
      echo "orphan"$'\t'"$owner"
    else
      echo "other"$'\t'"$owner"
    fi
    return 0
  fi
  if [ -f "$app_path/Contents/Resources/Scripts/main.scpt" ]; then
    local src=""
    src="$(/usr/bin/osadecompile "$app_path/Contents/Resources/Scripts/main.scpt" 2>/dev/null || true)"
    if /usr/bin/printf '%s' "$src" | /usr/bin/grep -Fq "scripts/launch-arch-canvas.sh"; then
      echo "legacy"$'\t'""
      return 0
    fi
  fi
  echo "foreign"$'\t'""
}

move_to_trash() {
  local target="$1"
  local base
  base="$(/usr/bin/basename "$target")"
  local dest_name="$base"

  # 软链本身绝不交给 Finder `as alias`（会解析并误删真实目标目录）
  if [ -L "$target" ]; then
    if [ -n "$TRASH_DIR" ]; then
      /bin/mkdir -p "$TRASH_DIR"
      local dest="$TRASH_DIR/$dest_name"
      if [ -e "$dest" ] || [ -L "$dest" ]; then
        local stamp
        stamp="$(/bin/date +%Y%m%d-%H%M%S)"
        dest="$TRASH_DIR/${base}-${stamp}"
      fi
      /bin/mv "$target" "$dest"
      echo "已移除软链并移至：${dest}"
    else
      /bin/rm -f "$target"
      echo "已移除软链：${target}"
    fi
    return 0
  fi

  if [ -n "$TRASH_DIR" ]; then
    /bin/mkdir -p "$TRASH_DIR"
    local dest="$TRASH_DIR/$dest_name"
    if [ -e "$dest" ] || [ -L "$dest" ]; then
      local stamp
      stamp="$(/bin/date +%Y%m%d-%H%M%S)"
      case "$base" in
        *.app) dest="$TRASH_DIR/${base%.app}-${stamp}.app" ;;
        *) dest="$TRASH_DIR/${base}-${stamp}" ;;
      esac
    fi
    /bin/mv "$target" "$dest"
    echo "已移至：${dest}"
    return 0
  fi

  if /usr/bin/osascript - "$target" >/dev/null 2>&1 <<'OSA'
on run argv
  set targetItem to POSIX file (item 1 of argv) as alias
  tell application "Finder" to delete targetItem
end run
OSA
  then
    echo "已移入废纸篓：${target}"
    return 0
  fi

  local fallback_trash="$HOME/.Trash"
  /bin/mkdir -p "$fallback_trash"
  local dest="$fallback_trash/$dest_name"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    local stamp
    stamp="$(/bin/date +%Y%m%d-%H%M%S)"
    case "$base" in
      *.app) dest="$fallback_trash/${base%.app}-${stamp}.app" ;;
      *) dest="$fallback_trash/${base}-${stamp}" ;;
    esac
  fi
  /bin/mv "$target" "$dest"
  echo "已移入废纸篓：${dest}"
}

clean_agent_symlinks() {
  local expected_target="$1"
  local only_dangling="$2"
  if [ "$SKILL_DIR_EXPLICIT" -ne 0 ]; then
    return 0
  fi
  local agent_parent=""
  for agent_parent in \
    "$HOME/.claude/skills" \
    "$HOME/.codex/skills" \
    "$HOME/.config/alma/skills" \
    "$HOME/.pi/agent/skills"
  do
    local link_path="$agent_parent/arch-canvas"
    if [ -L "$link_path" ]; then
      local current_target=""
      current_target="$(/usr/bin/readlink "$link_path" 2>/dev/null || true)"
      if [ "$current_target" = "$expected_target" ]; then
        if [ "$only_dangling" -eq 1 ] && [ -e "$link_path" ]; then
          continue
        fi
        if [ "$DRY_RUN" -eq 1 ]; then
          echo "[演练] 将移除 Agent 技能软链：${link_path}"
        else
          /bin/rm -f "$link_path"
          echo "已移除 Agent 技能软链：${link_path}"
        fi
        REMOVED_LINK_COUNT=$((REMOVED_LINK_COUNT + 1))
      fi
    fi
  done
}

# 输出格式：<kind>\t<owner_project_dir>
# kind: current | orphan | other | managed_unknown | foreign
classify_skill() {
  local target_dir="$1"
  local meta_path="$target_dir/$SKILL_META_NAME"
  local md_path="$target_dir/SKILL.md"

  /usr/bin/python3 - "$meta_path" "$md_path" "$PROJECT_DIR" <<'PY'
import json, os, re, sys

meta_path, md_path, cur_repo = sys.argv[1:4]
owner = None
is_managed = False

try:
    with open(meta_path, "r", encoding="utf-8") as f:
        meta = json.load(f)
    if meta.get("managed_by") == "arch-canvas":
        is_managed = True
        owner = str(meta.get("project_dir") or "")
except Exception:
    pass

if not is_managed and os.path.isfile(md_path):
    try:
        with open(md_path, "r", encoding="utf-8") as f:
            text = f.read()
        is_arch = (
            bool(re.search(r"^name:\s*arch-canvas\s*$", text, re.M))
            and ("# arch-canvas 执行指令" in text or "boards/<id>.arch.md" in text)
        )
        if is_arch:
            is_managed = True
            m = re.search(r"^- 工作目录[:：]\s*\x60(.+)\x60", text, re.M)
            owner = m.group(1).strip() if m else ""
    except Exception:
        pass

if not is_managed:
    print("foreign\t", end="")
elif not owner:
    print("managed_unknown\t", end="")
elif owner == cur_repo:
    print("current\t" + owner, end="")
elif not os.path.isdir(owner):
    print("orphan\t" + owner, end="")
else:
    print("other\t" + owner, end="")
PY
}

remove_ai_skill() {
  if [ "$KEEP_SKILL" -eq 1 ]; then
    return 0
  fi

  local target_dir="$SKILL_DIR"
  if [ -z "$target_dir" ]; then
    target_dir="$HOME/.agents/skills/arch-canvas"
  fi

  # 若本体目录本身不存在，仍顺手清理指向该默认路径的悬空软链
  if [ ! -e "$target_dir" ] && [ ! -L "$target_dir" ]; then
    clean_agent_symlinks "$target_dir" 1
    return 0
  fi

  # 若技能本体路径本身是软链，只移除软链自身，绝不误删它背后的真实目录
  if [ -L "$target_dir" ]; then
    clean_agent_symlinks "$target_dir" 0
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "[演练] 发现技能路径为软链，将仅移除软链本身（不删除其指向的真实目录）：${target_dir}"
    else
      move_to_trash "$target_dir"
    fi
    REMOVED_SKILL_COUNT=$((REMOVED_SKILL_COUNT + 1))
    return 0
  fi

  local abs_target_dir
  abs_target_dir="$(cd "$target_dir" && pwd)"

  local result=""
  result="$(classify_skill "$abs_target_dir")"
  local kind="${result%%$'\t'*}"
  local owner=""
  if [ "$result" != "$kind" ]; then
    owner="${result#*$'\t'}"
  fi

  case "$kind" in
    current)
      clean_agent_symlinks "$abs_target_dir" 0
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[演练] 将把 AI 技能目录移入废纸篓：${abs_target_dir}"
      else
        move_to_trash "$abs_target_dir"
      fi
      REMOVED_SKILL_COUNT=$((REMOVED_SKILL_COUNT + 1))
      ;;
    orphan)
      clean_agent_symlinks "$abs_target_dir" 0
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[演练] 将把指向已不存在仓库（${owner}）的 AI 技能目录移入废纸篓：${abs_target_dir}"
      else
        echo "检测到旧仓库目录已不存在（${owner}），正在清理遗留 AI 技能。"
        move_to_trash "$abs_target_dir"
      fi
      REMOVED_SKILL_COUNT=$((REMOVED_SKILL_COUNT + 1))
      ;;
    managed_unknown)
      if [ "$FORCE" -eq 1 ]; then
        clean_agent_symlinks "$abs_target_dir" 0
        if [ "$DRY_RUN" -eq 1 ]; then
          echo "[演练] 将按 --force 移入废纸篓：${abs_target_dir}"
        else
          move_to_trash "$abs_target_dir"
        fi
        REMOVED_SKILL_COUNT=$((REMOVED_SKILL_COUNT + 1))
      else
        echo "跳过未记录绑定路径的 arch-canvas 技能目录：${abs_target_dir}（如需卸载请加 --force）"
        SKIPPED_SKILL_COUNT=$((SKIPPED_SKILL_COUNT + 1))
      fi
      ;;
    other)
      if [ "$FORCE" -eq 1 ]; then
        clean_agent_symlinks "$abs_target_dir" 0
        if [ "$DRY_RUN" -eq 1 ]; then
          echo "[演练] 将按 --force 把绑定其他仓库（${owner}）的 AI 技能移入废纸篓：${abs_target_dir}"
        else
          move_to_trash "$abs_target_dir"
        fi
        REMOVED_SKILL_COUNT=$((REMOVED_SKILL_COUNT + 1))
      else
        echo "跳过绑定其他仍存在仓库的 AI 技能：${abs_target_dir}（当前绑定：${owner}；如需强制卸载请加 --force）"
        SKIPPED_SKILL_COUNT=$((SKIPPED_SKILL_COUNT + 1))
      fi
      ;;
    *)
      echo "跳过自定义 AI 技能目录（非 arch-canvas 管理）：${abs_target_dir}"
      SKIPPED_SKILL_COUNT=$((SKIPPED_SKILL_COUNT + 1))
      ;;
  esac
}

stop_project_server

SEARCH_DIRS=()
if [ -n "$APP_DIR" ]; then
  if [ -d "$APP_DIR" ]; then
    SEARCH_DIRS+=("$(cd "$APP_DIR" && pwd)")
  else
    SEARCH_DIRS+=("$APP_DIR")
  fi
else
  SEARCH_DIRS+=("/Applications" "$HOME/Applications")
fi

for dir in "${SEARCH_DIRS[@]}"; do
  candidate="$dir/$APP_NAME.app"
  if [ ! -e "$candidate" ] && [ ! -L "$candidate" ]; then
    continue
  fi
  app_info="$(classify_app "$candidate")"
  app_kind="${app_info%%$'\t'*}"
  app_owner=""
  if [ "$app_info" != "$app_kind" ]; then
    app_owner="${app_info#*$'\t'}"
  fi

  case "$app_kind" in
    current)
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[演练] 将把启动器移入废纸篓：${candidate}"
      else
        if [ -x "$LSREGISTER" ]; then
          "$LSREGISTER" -u "$candidate" >/dev/null 2>&1 || true
        fi
        move_to_trash "$candidate"
      fi
      REMOVED_APP_COUNT=$((REMOVED_APP_COUNT + 1))
      ;;
    orphan)
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[演练] 将把指向已不存在仓库（${app_owner}）的启动器移入废纸篓：${candidate}"
      else
        echo "检测到旧仓库目录已不存在（${app_owner}），正在清理遗留启动器。"
        if [ -x "$LSREGISTER" ]; then
          "$LSREGISTER" -u "$candidate" >/dev/null 2>&1 || true
        fi
        move_to_trash "$candidate"
      fi
      REMOVED_APP_COUNT=$((REMOVED_APP_COUNT + 1))
      ;;
    legacy)
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[演练] 将把旧版 arch-canvas 启动器移入废纸篓：${candidate}"
      else
        if [ -x "$LSREGISTER" ]; then
          "$LSREGISTER" -u "$candidate" >/dev/null 2>&1 || true
        fi
        move_to_trash "$candidate"
      fi
      REMOVED_APP_COUNT=$((REMOVED_APP_COUNT + 1))
      ;;
    other)
      if [ "$FORCE" -eq 1 ]; then
        if [ "$DRY_RUN" -eq 1 ]; then
          echo "[演练] 将按 --force 把绑定其他仓库（${app_owner}）的启动器移入废纸篓：${candidate}"
        else
          if [ -x "$LSREGISTER" ]; then
            "$LSREGISTER" -u "$candidate" >/dev/null 2>&1 || true
          fi
          move_to_trash "$candidate"
        fi
        REMOVED_APP_COUNT=$((REMOVED_APP_COUNT + 1))
      else
        echo "跳过绑定其他仍存在仓库的启动器：${candidate}（当前绑定：${app_owner}；如需强制卸载请加 --force）"
        SKIPPED_APP_COUNT=$((SKIPPED_APP_COUNT + 1))
      fi
      ;;
    *)
      echo "跳过非本脚本生成的同名应用：${candidate}"
      SKIPPED_APP_COUNT=$((SKIPPED_APP_COUNT + 1))
      ;;
  esac
done

remove_ai_skill

REMOVED_TOTAL=$((REMOVED_APP_COUNT + REMOVED_SKILL_COUNT + REMOVED_LINK_COUNT))
SKIPPED_TOTAL=$((SKIPPED_APP_COUNT + SKIPPED_SKILL_COUNT))

if [ "$REMOVED_APP_COUNT" -eq 0 ] && [ "$SKIPPED_APP_COUNT" -eq 0 ]; then
  echo "未在目标目录找到「${APP_NAME}.app」（已检查：${SEARCH_DIRS[*]}）。"
fi

if [ "$REMOVED_TOTAL" -eq 0 ] && [ "$SKIPPED_TOTAL" -gt 0 ]; then
  echo ""
  echo "未卸载任何条目（已跳过 ${SKIPPED_TOTAL} 项）。请按上方提示确认归属；若确定要清理绑定其他仓库的 arch-canvas 启动器或技能，可加 --force 重试。" >&2
  exit 2
fi

cat <<EOF

收尾说明：
  - 你的画板数据（${PROJECT_DIR}/boards/）和备份（.backup/）完好保留，未被删除。
  - 若曾通过 npm start 手动启动服务（未经启动器记录 PID），请在原终端按 Ctrl+C 或在画板右上角点「关闭服务」。
  - 如果之前把图标拖进过程序坞，右键点击该图标 →「选项」→「从程序坞中移除」即可。
  - 如果彻底不用了，直接把整个仓库文件夹 ${PROJECT_DIR} 拖进废纸篓即可。
EOF
