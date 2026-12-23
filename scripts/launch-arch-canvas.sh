#!/bin/bash
# 架构画板一键启动：已有服务直接打开浏览器；否则后台启动本地服务，等健康检查通过后打开浏览器。
# 启动过程用目录锁串行化，防止快速重复启动双起或覆盖 PID；健康检查超时会停止刚启动的子进程并清理 PID 文件。
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEFAULT_PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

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

OLD_NODE_FOUND=""
PROJECT_DIR="${ARCH_CANVAS_PROJECT_DIR:-$DEFAULT_PROJECT_DIR}"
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
PORT_PRIMARY="${ARCH_CANVAS_PORT_PRIMARY:-4173}"
PORT_FALLBACK="${ARCH_CANVAS_PORT_FALLBACK:-4178}"
LOG_DIR="${ARCH_CANVAS_LOG_DIR:-$PROJECT_DIR/.tmp}"
LOG_FILE="$LOG_DIR/server.log"
PID_FILE="$LOG_DIR/server.pid"
LOCK_DIR="$LOG_DIR/launch.lock"
OPEN_BROWSER="${ARCH_CANVAS_OPEN_BROWSER:-1}"
HEALTH_ATTEMPTS="${ARCH_CANVAS_HEALTH_ATTEMPTS:-40}"
HEALTH_INTERVAL="${ARCH_CANVAS_HEALTH_INTERVAL:-0.3}"
LOCK_WAIT_ATTEMPTS="${ARCH_CANVAS_LOCK_WAIT_ATTEMPTS:-150}"

mkdir -p "$LOG_DIR"

LOCK_HELD=0
release_lock() {
  if [ "$LOCK_HELD" -eq 1 ]; then
    /bin/rm -rf "$LOCK_DIR" 2>/dev/null || true
    LOCK_HELD=0
  fi
}
trap release_lock EXIT
trap 'release_lock; exit 130' INT
trap 'release_lock; exit 143' TERM

acquire_lock() {
  local waited=0
  local lock_pid=""
  while ! /bin/mkdir "$LOCK_DIR" 2>/dev/null; do
    if [ -f "$LOCK_DIR/pid" ]; then
      lock_pid="$(/bin/cat "$LOCK_DIR/pid" 2>/dev/null || true)"
      if [ -n "$lock_pid" ] && ! /bin/kill -0 "$lock_pid" 2>/dev/null; then
        # 持锁的启动脚本已异常退出：清理陈旧锁后重试
        /bin/rm -rf "$LOCK_DIR" 2>/dev/null || true
        continue
      fi
    elif [ "$waited" -ge 25 ]; then
      # 锁目录长时间没有写入 PID，视为陈旧锁
      /bin/rm -rf "$LOCK_DIR" 2>/dev/null || true
      continue
    fi
    waited=$((waited + 1))
    if [ "$waited" -ge "$LOCK_WAIT_ATTEMPTS" ]; then
      echo "另一个架构画板启动流程尚未结束，请稍后重试。" >&2
      exit 1
    fi
    /bin/sleep 0.2
  done
  echo "$$" > "$LOCK_DIR/pid" 2>/dev/null || true
  LOCK_HELD=1
}

is_healthy() {
  /usr/bin/curl -fsS --max-time 1 "http://127.0.0.1:$1/api/health" 2>/dev/null | /usr/bin/grep -q '"service":"arch-canvas"'
}

port_in_use() {
  /usr/sbin/lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

open_board() {
  if [ "$OPEN_BROWSER" != "0" ]; then
    /usr/bin/open "http://127.0.0.1:$1/"
  fi
}

stop_started_server() {
  local pid="$1"
  if [ -z "$pid" ]; then
    return
  fi
  /bin/kill "$pid" 2>/dev/null || true
  local j=0
  local stat=""
  while /bin/kill -0 "$pid" 2>/dev/null && [ "$j" -lt 30 ]; do
    stat="$(/bin/ps -o stat= -p "$pid" 2>/dev/null || true)"
    case "$stat" in
      Z*) break ;;
    esac
    /bin/sleep 0.1
    j=$((j + 1))
  done
  stat="$(/bin/ps -o stat= -p "$pid" 2>/dev/null || true)"
  if [ -n "$stat" ]; then
    case "$stat" in
      Z*) : ;;
      *)
        /bin/kill -9 "$pid" 2>/dev/null || true
        /bin/sleep 0.1
        ;;
    esac
  fi
  wait "$pid" 2>/dev/null || true
  if [ -f "$PID_FILE" ] && [ "$(/bin/cat "$PID_FILE" 2>/dev/null || true)" = "$pid" ]; then
    /bin/rm -f "$PID_FILE"
  fi
}

acquire_lock

TARGET_PORT=""
for p in "$PORT_PRIMARY" "$PORT_FALLBACK"; do
  if is_healthy "$p"; then
    TARGET_PORT="$p"
    break
  fi
done

if [ -z "$TARGET_PORT" ]; then
  for p in "$PORT_PRIMARY" "$PORT_FALLBACK"; do
    if ! port_in_use "$p"; then
      TARGET_PORT="$p"
      break
    fi
  done
fi

if [ -z "$TARGET_PORT" ]; then
  echo "端口 $PORT_PRIMARY 和 $PORT_FALLBACK 都被其他程序占用了，架构画板暂时无法启动。" >&2
  exit 1
fi

if ! is_healthy "$TARGET_PORT"; then
  if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
    if [ -n "$OLD_NODE_FOUND" ]; then
      OLD_VER="$("$OLD_NODE_FOUND" -v 2>/dev/null || echo '未知版本')"
      echo "找到的 Node.js 版本过低（${OLD_NODE_FOUND}，${OLD_VER}），需要 Node.js >= 18。请升级 Node.js 或通过环境变量 ARCH_CANVAS_NODE_BIN 指定新版 node。" >&2
    else
      echo "找不到 Node.js >= 18，请先安装 Node.js >= 18，或通过环境变量 ARCH_CANVAS_NODE_BIN 指定 node 路径。" >&2
    fi
    exit 1
  fi
  if [ ! -f "$PROJECT_DIR/web/dist/index.html" ]; then
    echo "找不到画布页面构建产物：$PROJECT_DIR/web/dist/index.html，请先运行 npm run build:web。" >&2
    exit 1
  fi
  cd "$PROJECT_DIR" || exit 1
  PORT="$TARGET_PORT" /usr/bin/nohup "$NODE_BIN" server/index.mjs >>"$LOG_FILE" 2>&1 </dev/null &
  SERVER_PID=$!
  echo "$SERVER_PID" >"$PID_FILE"

  READY=0
  i=0
  while [ "$i" -lt "$HEALTH_ATTEMPTS" ]; do
    if is_healthy "$TARGET_PORT"; then
      READY=1
      break
    fi
    if ! /bin/kill -0 "$SERVER_PID" 2>/dev/null; then
      break
    fi
    /bin/sleep "$HEALTH_INTERVAL"
    i=$((i + 1))
  done

  if [ "$READY" -ne 1 ]; then
    stop_started_server "$SERVER_PID"
    echo "架构画板服务没有按时启动，已停止刚启动的进程并清理 PID，请查看日志：$LOG_FILE" >&2
    exit 1
  fi
fi

open_board "$TARGET_PORT"
