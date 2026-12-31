import React, { useEffect, useState } from 'react';
import { useEdges, useReactFlow } from '@xyflow/react';
import { isImeComposing } from '../utils/dom.js';
import { PlusIcon } from './Icons.jsx';

// 已连接的出口只读写对应连线。未连接的出口在选择下游时一次性创建。
export default function DecisionBranches({ id, data }) {
  const { getNodes } = useReactFlow();
  const outgoing = useEdges().filter(edge => edge.source === id);
  const [editor, setEditor] = useState(null);
  const locked = data.isPanMode || data.isMultiSelected;
  const active = editor !== null && !locked;
  useEffect(() => {
    if (!active) return;
    data.onStartEdit();
    return data.onEndEdit;
  }, [active, data.onStartEdit, data.onEndEdit]);
  useEffect(() => { if (locked) setEditor(null); }, [locked]);

  function submit() {
    const label = editor.label.trim();
    if (editor.edgeId) data.onRenameBranch(editor.edgeId, label);
    else if (editor.target) data.onConnectBranch(id, editor.target, label);
    else data.onQuickSerial(id, label);
    setEditor(null);
  }
  const available = active && !editor.edgeId ? getNodes().filter(node =>
    node.id !== id && !outgoing.some(edge => edge.target === node.id)) : [];
  const count = Math.max(2, outgoing.length + 1);
  return (
    <div className={`branches ${locked ? '' : 'nodrag nopan'}`} onClick={e => { if (!locked) e.stopPropagation(); }}>
      {Array.from({ length: count }, (_, i) => {
        const edge = outgoing[i];
        const label = edge ? edge.data.label : outgoing.length === 0 ? ['是', '否'][i] : '';
        return (
          <button type="button" className="card-action branch" disabled={locked} key={edge?.id ?? i}
            aria-label={edge ? `修改条件 ${label || '未命名'}，下游 ${edge.target}` : `连接出口 ${label || i + 1}`}
            onClick={() => setEditor({ edgeId: edge?.id, label, target: '' })}>
            {!edge && <PlusIcon size={12} />}
            <span className={edge ? 'card-meta' : ''}>{edge ? `${label || '未命名'} → ${edge.target}` : label || '添加出口'}</span>
          </button>
        );
      })}
      {active && (
        <div className="branch-editor" onKeyDown={e => {
          e.stopPropagation();
          if (isImeComposing(e)) return;
          if (e.key === 'Escape') setEditor(null);
          if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); submit(); }
        }}>
          <input autoFocus aria-label="出口条件" placeholder="输入条件" value={editor.label}
            onChange={e => setEditor({ ...editor, label: e.target.value })} />
          {!editor.edgeId && (
            <select aria-label="选择下游卡片" value={editor.target} onChange={e => setEditor({ ...editor, target: e.target.value })}>
              <option value="">新建下游卡片</option>
              {available.map(node => <option key={node.id} value={node.id}>{node.id} · {node.data.title}</option>)}
            </select>
          )}
          <div className="card-actions">
            <button type="button" className="card-action" onClick={() => setEditor(null)}>取消</button>
            <button type="button" className="card-action" onClick={submit}>{editor.edgeId ? '保存' : '连接'}</button>
          </div>
        </div>
      )}
    </div>
  );
}
