import React, { useEffect, useRef } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { useBoardStore } from './hooks/useBoardStore.js';
import { useHotkeys } from './hooks/useHotkeys.js';
import Canvas from './components/Canvas.jsx';
import TopBar from './components/TopBar.jsx';
import BottomDock from './components/BottomDock.jsx';
import MultiSelectionBar from './components/MultiSelectionBar.jsx';
import InspectorDrawer from './components/InspectorDrawer.jsx';
import FocusBar from './components/FocusBar.jsx';
import Toast from './components/Toast.jsx';
import {
  clearLocalFocus,
  clearSearchHighlight,
  getLocalFocus,
  setHoveredNodeId,
} from './utils/navView.js';
import { clearAllInkPulses } from './utils/inkPulse.js';
import Dialog from './components/Dialog.jsx';
import ShutdownScreen from './components/ShutdownScreen.jsx';

/** 应用外壳：把状态中心（useBoardStore）分发给画布、顶部标签栏、底部工具条与右侧抽屉 */
export default function App() {
  const store = useBoardStore();
  useHotkeys(store);

  const storeRef = useRef(store);
  storeRef.current = store;

  // 切换画板：清空全部纯视图导航态（局部聚焦、搜索高亮、悬停态与脉冲）
  useEffect(() => {
    clearAllInkPulses();
    setHoveredNodeId(null);
    clearSearchHighlight();
    clearLocalFocus();
  }, [store.doc.id]);

  // 聚焦中心被删除（含外部同步/撤销）时自动退出聚焦
  useEffect(() => {
    const focus = getLocalFocus();
    if (!focus) return;
    if (!(store.doc.nodes || []).some((n) => n.id === focus.centerId)) clearLocalFocus();
  }, [store.doc.nodes]);

  useEffect(() => () => clearAllInkPulses(), []);

  // 输入框失焦或窗口重新获得焦点后，如果之前挂起了外部更新且现在空闲，就自动应用
  useEffect(() => {
    const trigger = () => {
      setTimeout(() => {
        try {
          storeRef.current.maybeApplyPendingExternal();
        } catch {
          /* 忽略 */
        }
      }, 30);
    };
    document.addEventListener('focusout', trigger);
    window.addEventListener('focus', trigger);
    return () => {
      document.removeEventListener('focusout', trigger);
      window.removeEventListener('focus', trigger);
    };
  }, []);

  return (
    <ReactFlowProvider>
      <div className="app-shell" data-loading={store.loadingBoard ? 'true' : 'false'}>
        <Canvas store={store} />
        <TopBar store={store} />
        <InspectorDrawer store={store} />
        <FocusBar store={store} />
        <MultiSelectionBar store={store} />
        <BottomDock store={store} />
        <Toast toasts={store.toasts} onDismiss={store.dismissToast} />
        <Dialog
          dialog={store.dialog}
          onClose={store.closeDialog}
          shutdownBusy={store.shutdownState === 'saving' || store.shutdownState === 'stopping'}
          onConfirmNew={(title) => {
            store.closeDialog();
            store.createBoard(title);
          }}
          onConfirmRename={(title) => {
            store.closeDialog();
            store.renameCurrentBoard(title);
          }}
          onConfirmDelete={() => {
            const current = store.dialog;
            store.closeDialog();
            if (current?.type === 'deleteNode') store.deleteNodeById(current.nodeId);
            else if (current?.type === 'deleteNodes') store.deleteNodesByIds(current.ids);
            else store.deleteCurrentBoard();
          }}
          onConfirmShutdown={() => {
            store.confirmShutdown();
          }}
        />
        {store.shutdownState === 'closed' && <ShutdownScreen />}
      </div>
    </ReactFlowProvider>
  );
}
