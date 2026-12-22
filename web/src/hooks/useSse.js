import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 订阅后端的 /api/events（SSE）。
 *
 * 为什么不是每个标签各连一条 SSE：
 *  - 浏览器对同一来源（协议 + 主机 + 端口）的 HTTP/1.1 并发连接上限是 6 条；
 *  - SSE 是长连接，每开一个页面标签就永久占 1 条；
 *  - 重复启动/刷新留下的旧标签占满连接池后，新标签连 /api/boards 都排不上队，
 *    顶栏就会一直卡在「连接中断，重连中…」。
 * 因此在同一浏览器的多个标签之间只保留 1 条 SSE 连接：
 *  - 用 BroadcastChannel 选主，主标签持有 EventSource，把连接状态与事件转发给其他标签；
 *  - 主标签关闭/失联后，其他标签自动接管；所有标签共享同一份「已连接」状态；
 *  - 主标签带连接看门狗：断线时探测 /api/health，服务恢复后主动重建 EventSource
 *    （重置浏览器 EventSource 自己的重连退避），重连后后端会下发 hello，业务层据此补齐同步。
 *  - 不支持 BroadcastChannel 的旧浏览器退化为单标签直连 + 看门狗。
 */

const CHANNEL_NAME = 'arch-canvas:sse-hub-v1';
const LEADER_PROBE_MS = 170;
const HEARTBEAT_MS = 2000;
const LEADER_STALE_MS = 6500;
const CHECK_TICK_MS = 1000;
const HEALTH_TIMEOUT_MS = 3500;
const RECOVERY_MIN_MS = 800;
const RECOVERY_MAX_MS = 5000;

function makeTabId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    /* 忽略并走降级 */
  }
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function probeHealth(timeoutMs = HEALTH_TIMEOUT_MS) {
  if (typeof fetch !== 'function') return false;
  let controller = null;
  try {
    if (typeof AbortController !== 'undefined') controller = new AbortController();
  } catch {
    controller = null;
  }
  const timer = setTimeout(() => {
    try {
      controller?.abort();
    } catch {
      /* 忽略 */
    }
  }, timeoutMs);
  try {
    const res = await fetch('/api/health', {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok === true && data.service === 'arch-canvas');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function useSse(onEvent) {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  const [connected, setConnected] = useState(false);
  const controlRef = useRef(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (typeof EventSource === 'undefined') return undefined;

    let disposed = false;
    let halted = false;
    const tabId = makeTabId();
    const hasChannel = typeof BroadcastChannel !== 'undefined';
    let channel = null;

    /** @type {'candidate' | 'leader' | 'follower' | 'idle'} */
    let role = 'idle';
    let epoch = 0;
    let leaderId = null;
    let leaderEpoch = 0;
    let leaderConnected = false;
    let lastLeaderSeen = 0;
    let connectedNow = false;

    let es = null;
    let esGen = 0;
    let probeTimer = null;
    let promoteTimer = null;
    let heartbeatTimer = null;
    let checkTimer = null;
    let recoveryTimer = null;
    let recoveryDelay = RECOVERY_MIN_MS;
    let healthTimer = null;
    let healthInFlight = false;
    let forceInFlight = false;
    let wasHidden = false;
    let hiddenAt = Date.now();

    function setConn(next) {
      const value = Boolean(next);
      if (disposed || connectedNow === value) return;
      connectedNow = value;
      setConnected(value);
    }

    function post(msg) {
      if (!channel) return;
      try {
        channel.postMessage({ ...msg, from: tabId });
      } catch {
        /* 通道已关闭 */
      }
    }

    function clearTimer(id) {
      if (id) clearTimeout(id);
      return null;
    }

    function closeSse() {
      esGen += 1;
      if (es) {
        try {
          es.onopen = null;
          es.onmessage = null;
          es.onerror = null;
          es.close();
        } catch {
          /* 忽略关闭异常 */
        }
        es = null;
      }
    }

    function stopLeaderTimers() {
      heartbeatTimer = clearTimer(heartbeatTimer);
      healthTimer = clearInterval(healthTimer);
      healthTimer = null;
      recoveryTimer = clearTimer(recoveryTimer);
    }

    function scheduleRecovery() {
      if (disposed || halted || role !== 'leader' || recoveryTimer) return;
      const wait = recoveryDelay;
      recoveryDelay = Math.min(RECOVERY_MAX_MS, Math.round(recoveryDelay * 1.7));
      recoveryTimer = setTimeout(async () => {
        recoveryTimer = null;
        if (disposed || halted || role !== 'leader' || connectedNow) return;
        const ok = await probeHealth();
        if (disposed || role !== 'leader') return;
        if (ok) {
          openSse();
        } else {
          scheduleRecovery();
        }
      }, wait);
    }

    function openSse() {
      if (disposed || halted || role !== 'leader') return;
      closeSse();
      recoveryTimer = clearTimer(recoveryTimer);
      recoveryDelay = RECOVERY_MIN_MS;
      const gen = (esGen += 1);
      let source;
      try {
        source = new EventSource('/api/events');
      } catch {
        setConn(false);
        scheduleRecovery();
        return;
      }
      es = source;
      source.onopen = () => {
        if (disposed || gen !== esGen || role !== 'leader') return;
        recoveryDelay = RECOVERY_MIN_MS;
        setConn(true);
        post({ type: 'state', epoch, connected: true });
      };
      source.onmessage = (event) => {
        if (disposed || gen !== esGen || role !== 'leader') return;
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!data || typeof data !== 'object') return;
        post({ type: 'event', epoch, data });
        try {
          handlerRef.current?.(data);
        } catch {
          /* 业务回调异常不影响连接本身 */
        }
      };
      source.onerror = () => {
        if (disposed || gen !== esGen || role !== 'leader') return;
        if (connectedNow) {
          setConn(false);
          post({ type: 'state', epoch, connected: false });
        }
        scheduleRecovery();
      };
    }

    async function leaderHealthWatch() {
      if (disposed || halted || role !== 'leader') return;
      if (healthInFlight) return;
      healthInFlight = true;
      try {
        const ok = await probeHealth();
        if (disposed || role !== 'leader') return;
        if (!ok) {
          if (connectedNow) {
            setConn(false);
            post({ type: 'state', epoch, connected: false });
          }
          scheduleRecovery();
        } else if (!connectedNow) {
          openSse();
        }
      } finally {
        healthInFlight = false;
      }
    }

    function startLeaderTimers() {
      heartbeatTimer = clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (disposed || role !== 'leader') return;
        post({ type: 'hello', epoch, connected: connectedNow });
      }, HEARTBEAT_MS);
      healthTimer = clearInterval(healthTimer);
      healthTimer = setInterval(() => {
        void leaderHealthWatch();
      }, 8000);
    }

    function becomeLeader() {
      if (disposed || halted) return;
      promoteTimer = clearTimer(promoteTimer);
      probeTimer = clearTimer(probeTimer);
      role = 'leader';
      epoch = Math.max(Date.now(), epoch + 1, leaderEpoch + 1);
      leaderId = tabId;
      leaderEpoch = epoch;
      leaderConnected = connectedNow;
      lastLeaderSeen = Date.now();
      post({ type: 'hello', epoch, connected: connectedNow });
      startLeaderTimers();
      openSse();
    }

    function adoptLeader(msg) {
      const wasLeader = role === 'leader';
      if (wasLeader) {
        closeSse();
        stopLeaderTimers();
      }
      promoteTimer = clearTimer(promoteTimer);
      probeTimer = clearTimer(probeTimer);
      role = 'follower';
      leaderId = msg.from;
      leaderEpoch = Number(msg.epoch) || 0;
      leaderConnected = Boolean(msg.connected);
      lastLeaderSeen = Date.now();
      setConn(leaderConnected);
    }

    function beginElection() {
      if (disposed || halted || role === 'leader') return;
      role = 'candidate';
      promoteTimer = clearTimer(promoteTimer);
      post({ type: 'probe' });
      promoteTimer = setTimeout(() => {
        if (disposed || role !== 'candidate') return;
        becomeLeader();
      }, LEADER_PROBE_MS);
    }

    function handleChannelMessage(event) {
      const msg = event && event.data;
      if (!msg || typeof msg !== 'object' || msg.from === tabId) return;
      const type = msg.type;
      if (type === 'probe') {
        if (role === 'leader') {
          post({ type: 'hello', epoch, connected: connectedNow });
        }
        return;
      }
      if (type === 'bye') {
        if (role !== 'leader' && msg.from === leaderId) {
          lastLeaderSeen = 0;
          leaderConnected = false;
          setConn(false);
          // 稍等极短时间错开多个标签的接管，避免同时抢占
          const jitter = (tabId.charCodeAt(0) % 7) * 12;
          probeTimer = clearTimer(probeTimer);
          probeTimer = setTimeout(() => {
            if (disposed) return;
            beginElection();
          }, 60 + jitter);
        }
        return;
      }
      if (type === 'hello' || type === 'state') {
        const msgEpoch = Number(msg.epoch) || 0;
        if (role === 'leader') {
          const otherWins = msgEpoch > epoch || (msgEpoch === epoch && String(msg.from) > tabId);
          if (otherWins) adoptLeader(msg);
          return;
        }
        // 只接受不早于当前已知主标签 epoch 的状态，避免已经失联的旧主标签回魂抢回
        if (leaderId && msgEpoch < leaderEpoch) return;
        adoptLeader(msg);
        return;
      }
      if (type === 'event') {
        if (role === 'leader') return;
        if (leaderId && msg.from !== leaderId) return;
        if ((Number(msg.epoch) || 0) < leaderEpoch) return;
        lastLeaderSeen = Date.now();
        leaderConnected = true;
        setConn(true);
        try {
          handlerRef.current?.(msg.data);
        } catch {
          /* 业务回调异常不影响连接本身 */
        }
        return;
      }
      if (type === 'reconnect') {
        if (role === 'leader') {
          void forceReconnect();
        }
      }
    }

    async function forceReconnect() {
      if (disposed || halted || forceInFlight) return;
      forceInFlight = true;
      try {
        if (role === 'leader') {
          const ok = await probeHealth();
          if (disposed || role !== 'leader') return;
          if (ok) {
            openSse();
          } else {
            if (connectedNow) {
              setConn(false);
              post({ type: 'state', epoch, connected: false });
            }
            scheduleRecovery();
          }
          return;
        }
        if (role === 'follower') {
          const stale = Date.now() - lastLeaderSeen > LEADER_STALE_MS;
          if (stale || !leaderConnected) {
            if (stale) beginElection();
            else post({ type: 'reconnect' });
          } else {
            post({ type: 'probe' });
          }
          return;
        }
        beginElection();
      } finally {
        forceInFlight = false;
      }
    }

    function startCheckTimer() {
      checkTimer = clearInterval(checkTimer);
      checkTimer = setInterval(() => {
        if (disposed) return;
        if (role === 'follower') {
          if (Date.now() - lastLeaderSeen > LEADER_STALE_MS) {
            beginElection();
          }
        }
      }, CHECK_TICK_MS);
    }

    function onVisibilityOrFocus() {
      if (disposed || halted) return;
      const now = Date.now();
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        if (!wasHidden) {
          wasHidden = true;
          hiddenAt = now;
        }
        return;
      }
      const hiddenFor = wasHidden ? now - hiddenAt : 0;
      wasHidden = false;
      hiddenAt = now;
      if (role === 'leader') {
        // 长时间休眠或切回标签后主动核对服务，并重建 SSE 以拿到最新 hello 同步
        if (!connectedNow || hiddenFor > 4000) {
          void forceReconnect();
        }
      } else if (role === 'follower') {
        const stale = now - lastLeaderSeen > LEADER_STALE_MS;
        if (stale) {
          beginElection();
        } else if (!leaderConnected) {
          post({ type: 'reconnect' });
        } else {
          post({ type: 'probe' });
        }
      }
    }

    function onOnline() {
      if (disposed || halted) return;
      if (role === 'leader') void forceReconnect();
      else if (role === 'follower') post({ type: 'reconnect' });
      else beginElection();
    }

    function onPageHide() {
      if (role === 'leader') {
        post({ type: 'bye', epoch });
        closeSse();
      }
      stopLeaderTimers();
      clearTimer(promoteTimer);
      clearTimer(probeTimer);
      promoteTimer = null;
      probeTimer = null;
      role = 'idle';
    }

    function onPageShow(event) {
      if (!event || !event.persisted || disposed || role !== 'idle') return;
      boot();
    }

    function boot() {
      if (disposed || halted) return;
      stopLeaderTimers();
      checkTimer = clearInterval(checkTimer);
      checkTimer = null;
      closeSse();
      if (hasChannel) {
        if (!channel) {
          try {
            channel = new BroadcastChannel(CHANNEL_NAME);
            channel.onmessage = handleChannelMessage;
          } catch {
            channel = null;
          }
        }
        if (channel) {
          role = 'candidate';
          beginElection();
          if (!checkTimer) startCheckTimer();
          return;
        }
      }
      // 没有 BroadcastChannel：单标签直连 + 看门狗
      role = 'leader';
      epoch = Date.now();
      leaderId = tabId;
      leaderEpoch = epoch;
      lastLeaderSeen = Date.now();
      startLeaderTimers();
      openSse();
      if (!checkTimer) startCheckTimer();
    }

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    boot();

    /** 永久停止 SSE：关闭长连接、清理所有重连/探活定时器并停止跨标签转播（本地服务已退出时调用） */
    function halt() {
      if (halted) return;
      halted = true;
      if (role === 'leader') post({ type: 'bye', epoch });
      stopLeaderTimers();
      promoteTimer = clearTimer(promoteTimer);
      probeTimer = clearTimer(probeTimer);
      checkTimer = clearInterval(checkTimer);
      checkTimer = null;
      closeSse();
      setConn(false);
      role = 'idle';
      if (channel) {
        try {
          channel.onmessage = null;
          channel.close();
        } catch {
          /* 忽略关闭异常 */
        }
        channel = null;
      }
    }

    controlRef.current = {
      reconnect: () => {
        void forceReconnect();
      },
      halt,
    };

    return () => {
      disposed = true;
      controlRef.current = null;
      if (role === 'leader') {
        post({ type: 'bye', epoch });
      }
      stopLeaderTimers();
      clearTimer(promoteTimer);
      clearTimer(probeTimer);
      checkTimer = clearInterval(checkTimer);
      promoteTimer = null;
      probeTimer = null;
      checkTimer = null;
      closeSse();
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      if (channel) {
        try {
          channel.onmessage = null;
          channel.close();
        } catch {
          /* 忽略关闭异常 */
        }
        channel = null;
      }
      role = 'idle';
      // 让组件卸载时不留悬挂状态
      connectedNow = false;
    };
  }, []);

  const reconnect = useCallback(() => {
    controlRef.current?.reconnect?.();
  }, []);

  const halt = useCallback(() => {
    controlRef.current?.halt?.();
  }, []);

  return { connected, reconnect, halt };
}
